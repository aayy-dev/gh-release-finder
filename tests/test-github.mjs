// Run: node tests/test-github.mjs  (uses a mocked fetch; no network)
import { fetchReleases } from '../extension/github.js';

let failures = 0;
let checks = 0;
const check = (ok, label, detail = '') => {
    checks++;
    if (!ok) { failures++; console.log(`FAIL ${label}\n     ${detail}`); }
};

const API = 'https://api.github.com';
const repo = { owner: 'o', repo: 'r' };
const release = (id) => ({
    id, name: `v${id}`, tag_name: `v${id}`, html_url: `https://github.com/o/r/releases/tag/v${id}`,
    prerelease: false, draft: false, published_at: '2025-01-01T00:00:00Z',
    assets: [{ name: `app-${id}.zip`, size: 1, download_count: 0, browser_download_url: `https://github.com/o/r/releases/download/v${id}/app-${id}.zip` }],
});
const pageUrl = (n) => `${API}/repositories/1/releases?per_page=100&page=${n}`;
const linkHeader = (n, last) => [n < last && `<${pageUrl(n + 1)}>; rel="next"`, `<${pageUrl(last)}>; rel="last"`]
    .filter(Boolean).join(', ');

// A paginated mock: `pages` releases per page, `total` pages. Records every request
// and the highest number of requests in flight at once.
function mockPages(total, { perPage = 2, onPage } = {}) {
    const log = { urls: [], headers: [], maxInFlight: 0 };
    let inFlight = 0;
    globalThis.fetch = async (url, init) => {
        if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
        log.urls.push(url);
        log.headers.push(init.headers);
        inFlight++;
        log.maxInFlight = Math.max(log.maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 1));
        inFlight--;
        const n = Number(new URL(url).searchParams.get('page') ?? 1);
        const custom = onPage?.(n);
        if (custom) return custom;
        const body = Array.from({ length: perPage }, (_, i) => release((n - 1) * perPage + i + 1));
        return new Response(JSON.stringify(body), { status: 200, headers: { link: linkHeader(n, total) } });
    };
    return log;
}

async function errorFor(opts) {
    try { await fetchReleases(repo, opts); return null; } catch (e) { return e.message; }
}

// Pagination: serial, follows Link rel="next", reports progress.
{
    const log = mockPages(3);
    const progress = [];
    const { releases, truncated } = await fetchReleases(repo, { onProgress: (p) => progress.push([p.loadedPages, p.totalPages, p.releases.length]) });
    check(releases.length === 6 && !truncated, 'loads every page', `${releases.length} ${truncated}`);
    check(log.maxInFlight === 1, 'requests pages one at a time', `max in flight ${log.maxInFlight}`);
    check(log.urls[1] === pageUrl(2) && log.urls[2] === pageUrl(3), 'follows rel="next"', log.urls.join(' '));
    check(JSON.stringify(progress) === '[[1,3,2],[2,3,4],[3,3,6]]', 'progress per page', JSON.stringify(progress));
    check(Object.keys(log.headers[0]).join() === 'Accept', 'only CORS-safelisted headers without a token (no preflight)', JSON.stringify(log.headers[0]));
}

// Without a token GitHub only serves 1,000 releases: stop after page 10.
{
    const log = mockPages(15);
    const { releases, truncated } = await fetchReleases(repo);
    check(log.urls.length === 10 && truncated && releases.length === 20, 'stops at page 10 without a token', `${log.urls.length} ${truncated}`);
}

// With a token there is no 1,000 limit.
{
    const log = mockPages(15);
    const { truncated } = await fetchReleases(repo, { token: 'abc' });
    check(log.urls.length === 15 && !truncated, 'continues past page 10 with a token', `${log.urls.length} ${truncated}`);
    check(log.headers[0].Authorization === 'Bearer abc', 'sends the token');
}

// A 422 past the result window ends the scan as truncated.
{
    mockPages(5, { onPage: (n) => n === 3 && new Response('{"message":"Only the first 1000 results are available."}', { status: 422 }) });
    const { releases, truncated } = await fetchReleases(repo, { token: 'abc' });
    check(releases.length === 4 && truncated, '422 ends the scan as truncated', `${releases.length} ${truncated}`);
}

// One retry for transient server errors.
{
    let attempts = 0;
    mockPages(1, { onPage: () => (++attempts === 1 ? new Response('', { status: 503 }) : null) });
    const { releases } = await fetchReleases(repo);
    check(attempts === 2 && releases.length === 2, 'retries a 503 once', `attempts ${attempts}`);
}
{
    mockPages(1, { onPage: () => new Response('{"message":"Bad gateway"}', { status: 502 }) });
    check((await errorFor()) === 'GitHub API error (502): Bad gateway', 'gives up after one retry');
}
{
    let attempts = 0;
    globalThis.fetch = async () => { attempts++; throw new TypeError('Failed to fetch'); };
    const msg = await errorFor();
    check(attempts === 2 && /Could not reach GitHub/.test(msg), 'network errors retry once, then explain', `${attempts} ${msg}`);
}

// Malformed responses.
{
    mockPages(1, { onPage: () => new Response('{"not":"an array"}', { status: 200 }) });
    check(/unexpected response/.test(await errorFor()), 'rejects a non-array body');
    mockPages(1, { onPage: () => new Response('<html>captive portal</html>', { status: 200 }) });
    check(/unexpected response/.test(await errorFor()), 'rejects a non-JSON body');
}

// Duplicates across pages (a release published mid-scan shifts boundaries).
{
    mockPages(2, { onPage: (n) => new Response(JSON.stringify([release(1), release(n + 1)]), { status: 200, headers: { link: linkHeader(n, 2) } }) });
    const { releases } = await fetchReleases(repo);
    check(releases.length === 3, 'dedupes releases by id', releases.map((r) => r.id).join(','));
}

// Never follows a Link off api.github.com.
{
    const log = mockPages(2, { onPage: (n) => n === 1 && new Response(JSON.stringify([release(1)]), { status: 200, headers: { link: '<https://evil.example/releases?page=2>; rel="next"' } }) });
    await fetchReleases(repo);
    check(log.urls.length === 1, 'ignores off-host next links', log.urls.join(' '));
}

// Abort.
{
    const controller = new AbortController();
    mockPages(3, { onPage: (n) => { if (n === 2) controller.abort(); return null; } });
    let name = null;
    try { await fetchReleases(repo, { signal: controller.signal }); } catch (e) { name = e.name; }
    check(name === 'AbortError', 'abort rejects with AbortError', String(name));
}
{
    // Aborted while the previous page was being processed: no further request.
    const controller = new AbortController();
    const log = mockPages(3);
    let name = null;
    try {
        await fetchReleases(repo, { signal: controller.signal, onProgress: () => controller.abort() });
    } catch (e) { name = e.name; }
    check(name === 'AbortError' && log.urls.length === 1, 'no request after stopping between pages', `${name} ${log.urls.length}`);
}

// Stopped while a page body is still downloading: reported as a stop, not a bad response.
{
    const controller = new AbortController();
    globalThis.fetch = async (url, init) => new Response(new ReadableStream({
        start(c) {
            c.enqueue(new TextEncoder().encode('['));
            init.signal.addEventListener('abort', () => c.error(new DOMException('The operation was aborted.', 'AbortError')));
        },
    }), { status: 200 });
    setTimeout(() => controller.abort(), 20);
    let name = null;
    try { await fetchReleases(repo, { signal: controller.signal }); } catch (e) { name = e.name; }
    check(name === 'AbortError', 'stopping mid-body is reported as a stop', String(name));
}

// Error messages.
const reset = String(Math.floor(Date.now() / 1000) + 25 * 60);
const respond = (status, headers, body = {}) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status, headers }); };

respond(403, { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset }, { message: 'API rate limit exceeded' });
let msg = await errorFor();
check(/rate limit reached \(60 requests\/hour\).*in 25 min.*Add an access token/.test(msg), 'primary rate limit', msg);

respond(429, { 'retry-after': '30', 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': reset });
msg = await errorFor({ token: 't' });
check(/throttling.*30 seconds/.test(msg), 'secondary rate limit', msg);

respond(403, {}, { message: 'Resource not accessible by personal access token' });
msg = await errorFor({ token: 't' });
check(msg === 'GitHub API error (403): Resource not accessible by personal access token', 'other 403', msg);

respond(401, {});
check(/rejected the access token/.test(await errorFor({ token: 'bad' })), '401');

respond(404, {});
check(/If it is private, add an access token/.test(await errorFor()), '404 without a token');
check(/your token cannot access it/.test(await errorFor({ token: 't' })), '404 with a token');

// A known-exhausted unauthenticated limit fails fast without a request.
{
    let called = false;
    globalThis.fetch = async () => { called = true; return new Response('[]'); };
    const lastRate = { limit: 60, remaining: 0, reset: new Date(Date.now() + 60000) };
    msg = await errorFor({ lastRate });
    check(!called && /rate limit reached/.test(msg), 'skips the request when the limit is known to be exhausted', msg);
    await fetchReleases(repo, { lastRate, token: 't' });
    check(called, 'a token bypasses that check');
}

// An empty repository.
respond(200, {}, []);
check((await fetchReleases(repo)).releases.length === 0, 'empty repository');

console.log(failures ? `${failures} of ${checks} checks failed` : `All ${checks} GitHub client checks passed`);
process.exit(failures ? 1 : 0);
