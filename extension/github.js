const API = 'https://api.github.com';
const PER_PAGE = 100;
// Without a token GitHub returns only the first 1,000 releases: page 11 answers
// 422 even though the Link header still offers it.
const UNAUTHENTICATED_MAX_PAGES = 10;
// A safety stop for authenticated scans (10,000 releases).
const MAX_PAGES = 100;
const TIMEOUT_MS = 30000;
const RETRY_DELAY_MS = 1000;
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

export class GitHubError extends Error {}

// Accepts "owner/repo", github.com URLs (any sub-path), and git remotes.
export function parseRepo(input) {
    const s = input.trim()
        .replace(/^(ssh:\/\/)?git@github\.com[:/]/i, '')
        .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '');
    const m = s.match(/^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#].*)?$/);
    if (!m || m[2] === '.' || m[2] === '..') return null;
    return { owner: m[1], repo: m[2], key: `${m[1]}/${m[2]}` };
}

function readRate(headers) {
    const limit = headers.get('x-ratelimit-limit');
    if (limit === null) return null;
    return {
        limit: Number(limit),
        remaining: Number(headers.get('x-ratelimit-remaining')),
        reset: new Date(Number(headers.get('x-ratelimit-reset')) * 1000),
    };
}

function rateLimitError(rate, hasToken) {
    const minutes = Math.max(1, Math.ceil((rate.reset - Date.now()) / 60000));
    const time = rate.reset.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return new GitHubError(
        `GitHub rate limit reached (${rate.limit} requests/hour). Resets at ${time}, in ${minutes} min.` +
        (hasToken ? '' : ' Add an access token in Settings to raise the limit to 5,000/hour.'));
}

async function toError(res, rate, hasToken) {
    let message = '';
    try { message = (await res.json()).message || ''; } catch { /* non-JSON body */ }

    if (res.status === 401) {
        return new GitHubError('GitHub rejected the access token (401). Update or remove it in Settings.');
    }
    if (res.status === 404) {
        return new GitHubError(hasToken
            ? 'Repository not found, or your token cannot access it.'
            : 'Repository not found. If it is private, add an access token in Settings.');
    }
    if ((res.status === 403 || res.status === 429) && rate && rate.remaining === 0) {
        return rateLimitError(rate, hasToken);
    }
    const retryAfter = res.headers.get('retry-after');
    if ((res.status === 403 || res.status === 429) && retryAfter) {
        return new GitHubError(`GitHub is throttling requests. Try again in ${retryAfter} seconds.`);
    }
    return new GitHubError(`GitHub API error (${res.status})${message ? `: ${message}` : ''}`);
}

function normalizeRelease(r) {
    return {
        id: r.id,
        name: r.name || r.tag_name,
        tag: r.tag_name,
        url: r.html_url,
        prerelease: Boolean(r.prerelease),
        draft: Boolean(r.draft),
        published: r.published_at || r.created_at || null,
        assets: (r.assets || []).map((a) => ({
            name: a.name,
            size: a.size,
            downloads: a.download_count,
            url: a.browser_download_url,
        })),
    };
}

function parseLinks(header) {
    const links = {};
    for (const part of (header || '').split(',')) {
        const m = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
        if (m) links[m[2]] = m[1];
    }
    return links;
}

const abortError = () => new DOMException('The request was aborted.', 'AbortError');

function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(abortError()); };
        const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

// Fetches and parses one page, with a timeout and one retry for transient
// failures (network errors and 502/503/504).
async function getPage(url, { headers, signal, hasToken }) {
    for (let attempt = 1; ; attempt++) {
        // Stopped between pages: a listener added to an already-aborted signal never fires.
        if (signal?.aborted) throw abortError();
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener('abort', abort, { once: true });
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, TIMEOUT_MS);
        try {
            let res;
            try {
                res = await fetch(url, { headers, signal: controller.signal });
            } catch (e) {
                if (signal?.aborted) throw abortError();
                if (timedOut) throw new GitHubError(`GitHub did not respond within ${TIMEOUT_MS / 1000} seconds.`);
                if (attempt === 1) { await sleep(RETRY_DELAY_MS, signal); continue; }
                throw new GitHubError('Could not reach GitHub. Check your internet connection and try again.', { cause: e });
            }
            const rate = readRate(res.headers);
            if (res.ok) {
                let data;
                try {
                    data = await res.json();
                } catch {
                    if (signal?.aborted) throw abortError();
                    if (timedOut) throw new GitHubError(`GitHub did not respond within ${TIMEOUT_MS / 1000} seconds.`);
                    data = null;
                }
                if (!Array.isArray(data)) throw new GitHubError('GitHub returned an unexpected response. Try again later.');
                return { data, rate, links: parseLinks(res.headers.get('link')) };
            }
            if (res.status === 422) return { data: null, rate, links: {} };
            if (attempt === 1 && RETRYABLE_STATUSES.has(res.status)) { await sleep(RETRY_DELAY_MS, signal); continue; }
            throw await toError(res, rate, hasToken);
        } catch (e) {
            if (signal?.aborted && !(e instanceof GitHubError)) throw abortError();
            throw e;
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
        }
    }
}

// Fetches all releases (up to GitHub's 1,000-release limit without a token),
// one page at a time as GitHub's API guidelines ask, following the Link header.
// onProgress receives the releases loaded so far. Returns { releases, rate, truncated }.
export async function fetchReleases({ owner, repo }, { token, signal, onProgress, lastRate } = {}) {
    const hasToken = Boolean(token);
    if (!hasToken && lastRate && lastRate.remaining === 0 && lastRate.reset > Date.now()) {
        throw rateLimitError(lastRate, false);
    }
    // No X-GitHub-Api-Version header: GitHub already defaults to 2022-11-28, and
    // leaving it out keeps unauthenticated requests free of CORS preflights.
    const headers = { Accept: 'application/vnd.github+json' };
    if (token) headers.Authorization = `Bearer ${token}`;

    const releases = new Map(); // by id: a release published mid-scan can shift page boundaries
    let url = `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=${PER_PAGE}`;
    let rate = null;
    let page = 0;
    let totalPages = 1;
    let truncated = false;
    const maxPages = hasToken ? MAX_PAGES : UNAUTHENTICATED_MAX_PAGES;

    while (url) {
        if (page === maxPages) {
            truncated = true;
            break;
        }
        const result = await getPage(url, { headers, signal, hasToken });
        rate = result.rate ?? rate;
        if (!result.data) {
            // 422: past GitHub's 1,000-result window for unauthenticated requests.
            truncated = page > 0;
            if (page === 0) throw new GitHubError('GitHub could not list releases for this repository (422).');
            break;
        }
        page++;
        for (const r of result.data) releases.set(r.id, normalizeRelease(r));

        if (page === 1) {
            const last = Number(new URL(result.links.last ?? url).searchParams.get('page')) || 1;
            totalPages = Math.min(last, maxPages);
        }
        const next = result.links.next;
        url = next && next.startsWith(`${API}/`) ? next : null;
        onProgress?.({ releases: [...releases.values()], loadedPages: page, totalPages: Math.max(totalPages, page), rate });
    }

    return { releases: [...releases.values()], rate, truncated };
}
