import {
    applyFilter, emptyFilter, formatIncludeGroups, parseQuery, parseTerms, serializeFilter, toRegexLiteral,
} from './filters.js';
import { fetchReleases, parseRepo } from './github.js';
import { clearCache, readCache, writeCache } from './db.js';
import { local, sessionOutlivesPage } from './storage.js';
import { forgetToken, loadToken, saveToken } from './token.js';

const PRESET_EXTS = ['ipa', 'apk', 'aab', 'dmg', 'pkg', 'exe', 'msi', 'AppImage', 'deb', 'rpm', 'zip', 'tar.gz'];
const MAX_RENDERED = 1000;
const MAX_RECENT = 10;
// Set while a regex filter runs. If it's still set when the page opens, the
// regex hung the page last time, so it is dropped from the restored query.
const REGEX_GUARD_KEY = 'regexFilterRunning';

const extensionApi = globalThis.browser ?? globalThis.chrome;

const $ = (id) => document.getElementById(id);
const els = {
    form: $('searchForm'), repo: $('repo'), recentRepos: $('recentRepos'),
    loadBtn: $('loadBtn'), refreshBtn: $('refreshBtn'), stopBtn: $('stopBtn'),
    query: $('query'), queryErrors: $('queryErrors'),
    extChips: $('extChips'), clearFilters: $('clearFilters'), status: $('status'),
    token: $('token'), tokenStatus: $('tokenStatus'), rememberToken: $('rememberToken'),
    saveToken: $('saveToken'), clearToken: $('clearToken'),
    clearCache: $('clearCache'), clearHistory: $('clearHistory'), deleteAll: $('deleteAll'),
    settingsNote: $('settingsNote'),
    resultsMeta: $('resultsMeta'), placeholder: $('placeholder'),
    resultsContainer: $('resultsContainer'), resultsList: $('resultsList'),
};

const state = {
    settings: { recent: [], lastRepo: '', lastQuery: '', view: 'list' },
    token: '',
    tokenRemembered: false,
    repo: null,          // "owner/repo" whose releases are shown
    releases: [],
    fetchedAt: null,     // set once a complete load finishes (or comes from the cache)
    authed: false,       // the releases were loaded with a token
    truncated: false,    // GitHub's 1,000-release limit was reached
    loading: false,
    progress: null,      // { loadedPages, totalPages }
    message: null,       // { text, kind } describing how the last load ended, if not plainly
    rate: null,
    controller: null,
    loadId: 0,           // invalidates loads superseded while awaiting the cache
};

// The toolbar button asks open finder pages for their tab so it can focus one
// instead of opening another (see background.js).
extensionApi?.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'finder:locate') return false;
    extensionApi.tabs.getCurrent().then(
        (tab) => sendResponse(tab ? { tabId: tab.id, windowId: tab.windowId } : {}),
        () => sendResponse({}),
    );
    return true;
});

// ---------- persistence ----------

async function loadSettings() {
    const { settings = {} } = await local.get('settings');
    const s = state.settings;
    if (Array.isArray(settings.recent)) s.recent = settings.recent.filter((r) => typeof r === 'string').slice(0, MAX_RECENT);
    if (typeof settings.lastRepo === 'string') s.lastRepo = settings.lastRepo;
    if (typeof settings.lastQuery === 'string') s.lastQuery = settings.lastQuery;
    if (settings.view === 'list' || settings.view === 'grouped') s.view = settings.view;
}

function saveSettings() {
    return local.set({ settings: state.settings });
}

const cacheKey = (repo) => repo.toLowerCase();

function rememberRepo(repo) {
    const recent = [repo, ...state.settings.recent.filter((r) => cacheKey(r) !== cacheKey(repo))];
    state.settings.recent = recent.slice(0, MAX_RECENT);
    state.settings.lastRepo = repo;
    renderRecent();
    saveSettings();
}

// ---------- loading ----------

function showData({ repo, releases, fetchedAt, authed, truncated }) {
    Object.assign(state, {
        repo, releases, fetchedAt, authed, truncated,
        loading: false, progress: null, message: null, controller: null,
    });
    setBusy(false);
    render();
}

async function loadRepo({ force = false } = {}) {
    const parsed = parseRepo(els.repo.value);
    if (!parsed) {
        setStatus('Enter a repository as owner/repo, or paste a GitHub URL.', 'error');
        return;
    }
    els.repo.value = parsed.key;
    const key = cacheKey(parsed.key);
    const sameRepo = Boolean(state.repo) && cacheKey(state.repo) === key;
    if (!force && sameRepo && (state.loading || state.fetchedAt)) {
        render();
        return;
    }

    const loadId = ++state.loadId;
    state.controller?.abort();
    state.controller = null;

    if (!force) {
        const cached = await readCache(key).catch(() => null);
        if (loadId !== state.loadId) return;
        // With a token, a result cut off at GitHub's 1,000-release limit can be completed.
        if (cached && !(state.token && cached.truncated && !cached.authed)) {
            showData({ repo: parsed.key, ...cached });
            rememberRepo(parsed.key);
            return;
        }
    }

    // A failed or stopped refresh falls back to what was already on screen.
    const previous = sameRepo && state.fetchedAt
        ? { repo: state.repo, releases: state.releases, fetchedAt: state.fetchedAt, authed: state.authed, truncated: state.truncated }
        : null;
    const controller = new AbortController();
    const authed = Boolean(state.token);
    Object.assign(state, {
        repo: parsed.key, releases: [], fetchedAt: null, authed, truncated: false,
        loading: true, progress: null, message: null, controller,
    });
    setBusy(true);
    render();

    try {
        const result = await fetchReleases(parsed, {
            token: state.token,
            signal: controller.signal,
            lastRate: authed ? null : state.rate,
            onProgress: ({ releases, loadedPages, totalPages, rate }) => {
                if (state.controller !== controller) return;
                Object.assign(state, { releases, rate, progress: { loadedPages, totalPages } });
                scheduleRender();
            },
        });
        if (state.controller !== controller) return;
        Object.assign(state, {
            releases: result.releases, rate: result.rate ?? state.rate,
            fetchedAt: Date.now(), truncated: result.truncated,
        });
        rememberRepo(parsed.key);
        writeCache({ key, fetchedAt: state.fetchedAt, authed, truncated: result.truncated }, result.releases)
            .catch((e) => console.warn('Could not cache releases:', e));
    } catch (e) {
        if (state.controller !== controller) return;
        const stopped = e.name === 'AbortError';
        if (previous) {
            Object.assign(state, previous);
            const what = stopped ? 'Refresh stopped.' : `Refresh failed: ${e.message}`;
            state.message = { text: `${what} Showing results loaded ${formatAge(previous.fetchedAt)}.`, kind: stopped ? 'warning' : 'error' };
        } else if (stopped) {
            state.message = { text: `Stopped after loading ${state.releases.length} releases.`, kind: 'warning' };
        } else {
            const partial = state.releases.length ? ` Showing the ${state.releases.length} releases loaded before the error.` : '';
            state.message = { text: e.message + partial, kind: 'error' };
        }
        if (state.releases.length) rememberRepo(parsed.key);
    } finally {
        if (state.controller === controller) {
            Object.assign(state, { loading: false, progress: null, controller: null });
            setBusy(false);
            render();
        }
    }
}

function stopLoading() {
    state.controller?.abort();
}

function setBusy(busy) {
    els.refreshBtn.hidden = busy;
    els.stopBtn.hidden = !busy;
}

// ---------- token ----------

function resetResults() {
    state.loadId++;
    state.controller?.abort();
    Object.assign(state, {
        repo: null, releases: [], fetchedAt: null, authed: false, truncated: false,
        loading: false, progress: null, message: null, controller: null,
    });
    setBusy(false);
}

// Returns true if results loaded with the previous token were cleared.
async function applyTokenChange(token, remember) {
    const changed = token !== state.token;
    // Results loaded with the previous token may include private repositories. Drop
    // them (and stop any scan using that token) before awaiting anything, so a scan
    // finishing meanwhile can't cache them again.
    const hadTokenData = changed && (state.authed || (state.loading && Boolean(state.token)));
    if (hadTokenData) resetResults();

    if (token) await saveToken(token, remember);
    else await forgetToken();
    Object.assign(state, { token, tokenRemembered: Boolean(token) && remember });
    if (changed) {
        state.rate = null;
        await clearCache((entry) => entry.authed).catch((e) => console.warn('Could not clear cache:', e));
    }
    renderTokenState();
    render();
    return hadTokenData;
}

// ---------- filter fields <-> query ----------

const splitComma = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);

// Each Advanced field reads from and writes to one part of the parsed filter,
// so editing a field never discards query parts the fields can't represent.
const FIELDS = {
    fContains: {
        show: (f) => formatIncludeGroups(f.include),
        apply: (f, v) => { f.include = parseTerms(v); },
    },
    fExclude: {
        show: (f) => f.exclude.join(', '),
        apply: (f, v) => { f.exclude = splitComma(v.toLowerCase()); },
    },
    fRegex: { show: (f) => f.regex, apply: (f, v) => { f.regex = toRegexLiteral(v); } },
    fTags: { show: (f) => f.tags.join(', '), apply: (f, v) => { f.tags = splitComma(v); } },
    fExcludeTags: { show: (f) => f.excludeTags.join(', '), apply: (f, v) => { f.excludeTags = splitComma(v); } },
    fMinSize: { show: (f) => f.minSize, apply: (f, v) => { f.minSize = v.replace(/\s/g, '').replace(/^[<>]=?/, ''); } },
    fMaxSize: { show: (f) => f.maxSize, apply: (f, v) => { f.maxSize = v.replace(/\s/g, '').replace(/^[<>]=?/, ''); } },
    fAfter: { show: (f) => f.after, apply: (f, v) => { f.after = v.replace(/\s/g, ''); } },
    fBefore: { show: (f) => f.before, apply: (f, v) => { f.before = v.replace(/\s/g, ''); } },
    fPrerelease: { show: (f) => f.prerelease, apply: (f, v) => { f.prerelease = v; } },
    fDraft: { show: (f) => f.draft, apply: (f, v) => { f.draft = v; } },
    fLatest: {
        show: (f) => (f.latest ? String(f.latest) : ''),
        apply: (f, v) => { const n = Number(v); f.latest = Number.isInteger(n) && n > 0 ? n : null; },
    },
    fSort: { show: (f) => f.sort, apply: (f, v) => { f.sort = v; } },
};

function buildChips() {
    for (const ext of PRESET_EXTS) {
        const input = el('input', { type: 'checkbox', value: ext.toLowerCase() });
        els.extChips.append(el('label', { className: 'chip' }, input, el('span', { text: `.${ext}` })));
        input.addEventListener('change', () => {
            updateQuery((f) => {
                f.exts = input.checked
                    ? [...new Set([...f.exts, input.value])]
                    : f.exts.filter((e) => e !== input.value);
            });
        });
    }
}

function syncFieldsFromQuery() {
    const { filter } = parseQuery(els.query.value);
    for (const [id, field] of Object.entries(FIELDS)) {
        const input = $(id);
        if (input !== document.activeElement) input.value = field.show(filter);
    }
    for (const chip of els.extChips.querySelectorAll('input')) {
        chip.checked = filter.exts.includes(chip.value);
    }
}

function updateQuery(mutate) {
    const { filter } = parseQuery(els.query.value);
    mutate(filter);
    els.query.value = serializeFilter(filter);
    onQueryChanged({ syncFields: false });
}

let saveQueryTimer;
function saveQuery() {
    clearTimeout(saveQueryTimer);
    state.settings.lastQuery = els.query.value;
    saveSettings();
}

function onQueryChanged({ syncFields = true } = {}) {
    if (syncFields) syncFieldsFromQuery();
    render();
    clearTimeout(saveQueryTimer);
    saveQueryTimer = setTimeout(saveQuery, 400);
}

// ---------- rendering ----------

let renderQueued = false;
function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
        renderQueued = false;
        render();
    });
}

// Only touching text that changed keeps focus, selection and screen-reader
// announcements stable.
function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
}

function setStatus(text, kind) {
    setText(els.status, text);
    if (els.status.className !== kind) els.status.className = kind;
}

function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (k === 'className') node.className = v;
        else if (k === 'text') node.textContent = v;
        else node.setAttribute(k, v);
    }
    node.append(...children.filter(Boolean));
    return node;
}

function formatSize(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let i = 0;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
    if (i === 0) return `${bytes} B`;
    let text = value.toFixed(value >= 100 ? 0 : 1);
    // 1,048,575 bytes would otherwise round up to "1024 KB".
    if (Number(text) >= 1024 && i < units.length - 1) { value /= 1024; i++; text = value.toFixed(1); }
    return `${text} ${units[i]}`;
}

// UTC, so displayed dates agree with the after:/before: filters.
const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
const formatDate = (iso) => (iso ? dateFormat.format(new Date(iso)) : '');

function formatAge(ms) {
    const minutes = Math.round((Date.now() - ms) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} h ago`;
    return `${Math.round(hours / 24)} days ago`;
}

// Links come from GitHub's API; only ever render github.com HTTPS links.
const safeUrl = (url) => (typeof url === 'string' && url.startsWith('https://github.com/') ? url : null);

function releaseBadges(release) {
    return el('div', { className: 'badges' },
        el('span', { className: 'version-badge', text: release.name }),
        release.tag !== release.name && el('span', { className: 'tag-badge', text: release.tag }),
        release.prerelease && el('span', { className: 'flag-badge prerelease', text: 'Pre-release' }),
        release.draft && el('span', { className: 'flag-badge draft', text: 'Draft' }),
    );
}

function linkButton(text, href, label, secondary) {
    const url = safeUrl(href);
    if (!url) return null;
    return el('a', {
        className: secondary ? 'btn secondary' : 'btn',
        href: url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': label, text,
    });
}

const notesLink = (release) => linkButton('Release Notes', release.url, `Release notes for ${release.name}`, true);

function assetRow({ release, asset }, { grouped }) {
    const meta = [formatSize(asset.size), grouped ? null : formatDate(release.published),
        `${asset.downloads.toLocaleString()} downloads`].filter(Boolean).join(' · ');
    return el('div', { className: 'asset-row' },
        el('div', { className: 'asset-info' },
            !grouped && releaseBadges(release),
            el('span', { className: 'filename', text: asset.name }),
            el('span', { className: 'meta', text: meta }),
        ),
        el('div', { className: 'actions' },
            !grouped && notesLink(release),
            linkButton('Download', asset.url, `Download ${asset.name}`),
        ),
    );
}

function renderList(shown) {
    const fragment = document.createDocumentFragment();
    for (const match of shown) fragment.append(assetRow(match, { grouped: false }));
    return fragment;
}

// Group sizes come from all matches, even when only some are rendered.
function renderGrouped(shown, matches) {
    const totals = new Map();
    for (const { release } of matches) totals.set(release.id, (totals.get(release.id) ?? 0) + 1);
    const groups = new Map();
    for (const match of shown) {
        if (!groups.has(match.release.id)) groups.set(match.release.id, []);
        groups.get(match.release.id).push(match);
    }
    const fragment = document.createDocumentFragment();
    for (const items of groups.values()) {
        const { release } = items[0];
        const count = totals.get(release.id);
        fragment.append(el('section', { className: 'release-group' },
            el('div', { className: 'release-group-header' },
                el('div', {},
                    releaseBadges(release),
                    el('span', { className: 'meta', text: `${formatDate(release.published)} · ${count} asset${count === 1 ? '' : 's'}` }),
                ),
                el('div', { className: 'actions' }, notesLink(release)),
            ),
            ...items.map((m) => assetRow(m, { grouped: true })),
        ));
    }
    return fragment;
}

function runFilter(filter) {
    if (!filter.regex) return applyFilter(state.releases, filter);
    localStorage.setItem(REGEX_GUARD_KEY, '1');
    try {
        return applyFilter(state.releases, filter);
    } finally {
        localStorage.removeItem(REGEX_GUARD_KEY);
    }
}

let rendered = { releases: null, query: null, view: null, matches: [] };

function render() {
    const query = els.query.value;
    const { filter, errors } = parseQuery(query);
    setText(els.queryErrors, errors.join(' '));

    // Rebuild the list only when its inputs change, so a status update doesn't
    // reset focus or scroll position.
    if (rendered.releases !== state.releases || rendered.query !== query || rendered.view !== state.settings.view) {
        const matches = runFilter(filter);
        rendered = { releases: state.releases, query, view: state.settings.view, matches };
        renderResults(matches);
    }
    renderStatus(rendered.matches);
    renderMeta();
    for (const button of document.querySelectorAll('.view-toggle .toggle')) {
        const active = button.dataset.view === state.settings.view;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    }
}

function renderResults(matches) {
    const shown = matches.slice(0, MAX_RENDERED);
    const content = state.settings.view === 'grouped' ? renderGrouped(shown, matches) : renderList(shown);
    if (matches.length > MAX_RENDERED) {
        content.append(el('div', {
            className: 'truncated-note',
            text: `Showing the first ${MAX_RENDERED} of ${matches.length} matches. Narrow the filter to see the rest.`,
        }));
    }
    els.resultsList.replaceChildren(content);
    els.placeholder.hidden = matches.length > 0;
    els.resultsContainer.hidden = matches.length === 0;
}

function renderStatus(matches) {
    const count = state.releases.length;
    let placeholder;
    if (!state.repo) placeholder = 'Enter a repository and filter keywords to discover build assets.';
    else if (state.loading && count === 0) placeholder = 'Scanning releases…';
    else if (count === 0 && state.message) placeholder = 'No releases loaded.';
    else if (count === 0) placeholder = 'This repository has no releases.';
    else placeholder = 'No assets match the current filter.';
    setText(els.placeholder, placeholder);

    if (state.loading) {
        const p = state.progress;
        const pages = p ? ` page ${p.loadedPages} of ${p.totalPages}` : '';
        setStatus(`Loading releases…${pages} · ${matches.length} match${matches.length === 1 ? '' : 'es'} so far`, 'info');
    } else if (state.message) {
        setStatus(state.message.text, state.message.kind);
    } else if (!state.repo) {
        setStatus('', '');
    } else if (count === 0) {
        setStatus('This repository has no releases.', 'warning');
    } else if (matches.length === 0) {
        setStatus(`No matching assets in ${count} releases.`, 'warning');
    } else {
        const releases = new Set(matches.map((m) => m.release.id)).size;
        setStatus(`Found ${matches.length} matching asset${matches.length === 1 ? '' : 's'} in ${releases} release${releases === 1 ? '' : 's'}.`, 'success');
    }
}

function renderMeta() {
    const meta = [];
    if (state.repo) meta.push(`${state.repo} · ${state.releases.length} releases scanned`);
    if (state.truncated) {
        meta.push(state.authed ? 'scan stopped at 10,000 releases' : 'the 1,000 most recent (GitHub’s limit without a token)');
    }
    if (state.fetchedAt) meta.push(`loaded ${formatAge(state.fetchedAt)}`);
    if (state.rate && state.rate.reset > Date.now()) meta.push(`API ${state.rate.remaining}/${state.rate.limit} left`);
    setText(els.resultsMeta, meta.join(' · '));
}

function renderRecent() {
    els.recentRepos.replaceChildren(...state.settings.recent.map((r) => el('option', { value: r })));
}

function renderTokenState() {
    els.token.value = '';
    els.rememberToken.checked = state.tokenRemembered;
    els.clearToken.disabled = !state.token;
    els.token.placeholder = state.token ? 'Paste a new token to replace it' : 'github_pat_…';
    setText(els.tokenStatus, !state.token ? 'No token saved.'
        : state.tokenRemembered ? 'A token is saved on this device (encrypted).'
            : sessionOutlivesPage ? 'A token is active until you quit the browser.' : 'A token is active until you close this tab.');
}

function note(text) {
    setText(els.settingsNote, text);
    clearTimeout(note.timer);
    note.timer = setTimeout(() => setText(els.settingsNote, ''), 6000);
}

// ---------- wiring ----------

function bindEvents() {
    els.form.addEventListener('submit', (e) => {
        e.preventDefault();
        loadRepo();
    });
    els.refreshBtn.addEventListener('click', () => loadRepo({ force: true }));
    els.stopBtn.addEventListener('click', stopLoading);

    els.query.addEventListener('input', () => onQueryChanged());

    for (const [id, field] of Object.entries(FIELDS)) {
        const input = $(id);
        input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', () => updateQuery((f) => field.apply(f, input.value)));
        // Normalise the field's text once the user moves on (e.g. regex gets its slashes).
        input.addEventListener('blur', () => syncFieldsFromQuery());
    }

    els.clearFilters.addEventListener('click', () => {
        els.query.value = serializeFilter(emptyFilter());
        onQueryChanged();
    });

    for (const example of document.querySelectorAll('.example')) {
        example.addEventListener('click', () => {
            els.query.value = example.dataset.query;
            onQueryChanged();
        });
    }

    for (const button of document.querySelectorAll('.view-toggle .toggle')) {
        button.addEventListener('click', () => {
            state.settings.view = button.dataset.view;
            saveSettings();
            render();
        });
    }

    els.saveToken.addEventListener('click', async () => {
        const token = els.token.value.trim() || state.token;
        if (!token) {
            note('Paste a token first.');
            return;
        }
        try {
            const cleared = await applyTokenChange(token, els.rememberToken.checked);
            note(cleared ? 'Token saved. Results loaded with the previous token were cleared; scan again.' : 'Token saved.');
        } catch (e) {
            note(`Couldn't save the token: ${e.message}`);
        }
    });

    els.clearToken.addEventListener('click', async () => {
        try {
            const cleared = await applyTokenChange('', false);
            note(`Token removed${cleared ? ', along with results loaded using it' : ''}. To revoke it completely, delete it on GitHub.`);
        } catch (e) {
            note(`Couldn't remove the token: ${e.message}`);
        }
    });

    els.clearCache.addEventListener('click', async () => {
        try {
            await clearCache();
            note('Cached releases cleared.');
        } catch (e) {
            note(`Couldn't clear the cache: ${e.message}`);
        }
    });

    els.clearHistory.addEventListener('click', () => {
        Object.assign(state.settings, { recent: [], lastRepo: '' });
        saveSettings();
        renderRecent();
        note('Search history cleared.');
    });

    els.deleteAll.addEventListener('click', async () => {
        try {
            await applyTokenChange('', false);
            await clearCache();
            resetResults();
            state.settings = { recent: [], lastRepo: '', lastQuery: '', view: 'list' };
            clearTimeout(saveQueryTimer);
            await local.remove('settings');
            localStorage.removeItem(REGEX_GUARD_KEY);
            els.repo.value = '';
            els.query.value = '';
            syncFieldsFromQuery();
            renderRecent();
            render();
            note('All data deleted: token, cached releases, search history and preferences.');
        } catch (e) {
            note(`Couldn't delete everything: ${e.message}`);
        }
    });

    // Don't lose a query typed just before the tab closes.
    window.addEventListener('pagehide', saveQuery);

    // Keep "loaded N min ago" current.
    setInterval(renderMeta, 60000);
}

async function init() {
    buildChips();
    await loadSettings();
    ({ token: state.token, remembered: state.tokenRemembered } = await loadToken()
        .catch(() => ({ token: '', remembered: false })));
    // A token that wasn't remembered is gone after the browser quits; so are the
    // results that were loaded with it.
    if (!state.token) await clearCache((entry) => entry.authed).catch(() => {});

    let query = state.settings.lastQuery;
    if (localStorage.getItem(REGEX_GUARD_KEY)) {
        localStorage.removeItem(REGEX_GUARD_KEY);
        const { filter } = parseQuery(query);
        filter.regex = '';
        query = serializeFilter(filter);
        note('The last regex filter made the page stop responding, so it was removed.');
    }
    els.repo.value = state.settings.lastRepo;
    els.query.value = query;
    renderRecent();
    renderTokenState();
    syncFieldsFromQuery();
    bindEvents();

    // Show cached results for the last repo straight away, without an API call.
    const cached = state.settings.lastRepo && await readCache(cacheKey(state.settings.lastRepo)).catch(() => null);
    if (cached && !state.repo) {
        showData({ repo: state.settings.lastRepo, ...cached });
    } else {
        render();
    }
}

init();
