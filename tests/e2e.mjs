// End-to-end checks of the extension in Chromium against a mocked GitHub API.
// Run: CHROME_PATH=/path/to/chromium make e2e   (needs `npm install` first)
// Branded Google Chrome no longer loads unpacked extensions from the command
// line; use Chromium or Chrome for Testing.
import puppeteer from 'puppeteer-core';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXT = fileURLToPath(new URL('../extension', import.meta.url));
const CHROME_PATH = process.env.CHROME_PATH ?? '/Applications/Chromium.app/Contents/MacOS/Chromium';
const profile = mkdtempSync(join(tmpdir(), 'release-finder-e2e-'));
let browser, sw, URL_;
async function launch() {
  browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true, userDataDir: profile,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  sw = await browser.waitForTarget((t) => t.type() === 'service_worker', { timeout: 10000 });
  URL_ = `chrome-extension://${new URL(sw.url()).host}/index.html`;
}
await launch();

let failures = 0;
const check = (ok, label, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : ` — ${detail}`}`); if (!ok) failures++; };

// ---- mock GitHub API ----
const exts = ['ipa', 'apk', 'dmg', 'zip', 'exe'];
const mkRelease = (i, repo) => ({
  id: i, name: `v1.${i}.0`, tag_name: `v1.${i}.0`, prerelease: i % 7 === 0, draft: false,
  html_url: i === 3 ? 'javascript:alert(1)' : `https://github.com/${repo}/releases/tag/v1.${i}.0`,
  published_at: new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString(),
  assets: exts.map((e, k) => ({ name: `app-1.${i}.0${k === 1 ? '-debug' : ''}.${e}`, size: (i + 1) * (k + 1) * 1048576, download_count: i * k,
    browser_download_url: `https://github.com/${repo}/releases/download/v1.${i}.0/app.${e}` })),
});
const repos = { 'demo/app': 250, 'demo/big': 1500, 'demo/private': 3 };
let apiCalls = 0, failMode = null, delayMs = 0;
const pageUrl = (repo, n) => `https://api.github.com/repos/${repo}/releases?per_page=100&page=${n}`;

async function handle(req) {
  const url = req.url();
  if (!url.startsWith('https://api.github.com/')) return req.continue();
  if (req.method() === 'OPTIONS') {
    return req.respond({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'Authorization, Accept', 'access-control-allow-methods': 'GET' } });
  }
  apiCalls++;
  if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
  const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Link, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset' };
  if (failMode) return req.respond({ status: failMode, headers: cors, contentType: 'application/json', body: '{"message":"boom"}' });
  const m = url.match(/repos\/([^/]+\/[^/]+)\/releases\?per_page=100(?:&page=(\d+))?/);
  const repo = m?.[1]; const n = Number(m?.[2] ?? 1);
  if (!repo || !(repo in repos)) return req.respond({ status: 404, headers: cors, contentType: 'application/json', body: '{"message":"Not Found"}' });
  if (repo === 'demo/private' && !req.headers().authorization) return req.respond({ status: 404, headers: cors, contentType: 'application/json', body: '{}' });
  const total = Math.ceil(repos[repo] / 100);
  const body = []; for (let i = (n - 1) * 100; i < Math.min(n * 100, repos[repo]); i++) body.push(mkRelease(repos[repo] - i, repo));
  const link = [n < total && `<${pageUrl(repo, n + 1)}>; rel="next"`, `<${pageUrl(repo, total)}>; rel="last"`].filter(Boolean).join(', ');
  return req.respond({ status: 200, headers: { ...cors, link, 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '42', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 3000) }, contentType: 'application/json', body: JSON.stringify(body) });
}

async function openPage() {
  const page = await browser.newPage();
  const errors = [];
  // "Failed to load resource" is Chrome logging the deliberate 4xx/5xx responses above.
  page.on('console', (m) => { if ((m.type() === 'error' && !/Failed to load resource/.test(m.text())) || /Content Security Policy/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', (req) => { handle(req).catch((e) => console.error(e)); });
  await page.setViewport({ width: 1400, height: 900 });
  await page.goto(URL_);
  await page.waitForFunction(() => document.querySelector('#tokenStatus').textContent !== '');
  return { page, errors };
}
const text = (page, sel) => page.$eval(sel, (e) => e.textContent);
const val = (page, sel) => page.$eval(sel, (e) => e.value);
const setVal = async (page, sel, v) => {
  await page.$eval(sel, (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
  if (v) await page.type(sel, v);
};
// Loads start after an async cache lookup, so give them a moment to begin.
const waitIdle = async (page) => {
  await new Promise((r) => setTimeout(r, 150));
  await page.waitForFunction(() => document.querySelector('#stopBtn').hidden && !/^Loading/.test(document.querySelector('#status').textContent), { timeout: 30000 });
};

let { page, errors } = await openPage();
check(await page.$eval('#stopBtn', (e) => e.hidden && getComputedStyle(e).display === 'none'), 'Stop button hidden when idle');
check((await val(page, '#repo')) === '' && (await val(page, '#query')) === '', 'first run starts empty');

// ---- scan ----
await setVal(page, '#repo', 'https://github.com/demo/app/releases');
await setVal(page, '#query', 'ext:ipa');
await page.keyboard.press('Enter');
await waitIdle(page);
check(apiCalls === 3, 'three pages, one request each', `${apiCalls}`);
check((await text(page, '#status')) === 'Found 250 matching assets in 250 releases.', 'status after scan', await text(page, '#status'));
check((await text(page, '#resultsMeta')).includes('demo/app · 250 releases scanned'), 'meta', await text(page, '#resultsMeta'));
check(await page.$$eval('a[aria-label^="Release notes for v1.3.0"]', (a) => a.length === 0), 'javascript: release link is not rendered');
check(await page.$$eval('.asset-row a', (as) => as.every((a) => a.href.startsWith('https://github.com/') && a.rel.includes('noopener'))), 'all links are github.com https with noopener');

// ---- Advanced fields ----
await page.click('#advanced summary');
await setVal(page, '#query', '');
await page.type('#fRegex', '/apk/');
check((await val(page, '#query')) === '/apk/', 'typing /apk/ in the regex field gives exactly /apk/', await val(page, '#query'));
await setVal(page, '#fRegex', 'a/b');
check((await val(page, '#query')) === '/a\\/b/i', 'bare pattern with a slash is escaped', await val(page, '#query'));
await setVal(page, '#fRegex', '');
await page.type('#fContains', 'ipa, apk');
check((await val(page, '#query')) === 'ipa,apk', 'contains field: comma-space means any of', await val(page, '#query'));
await setVal(page, '#fContains', '-debug ext:ipa');
check((await val(page, '#query')) === '"-debug" "ext:ipa"', 'contains field is literal text', await val(page, '#query'));
await setVal(page, '#fContains', '');
await page.type('#fMinSize', '>50MB');
check((await val(page, '#query')) === 'size:>50MB', 'min size strips a typed comparator', await val(page, '#query'));
await setVal(page, '#fMinSize', '');
await setVal(page, '#query', 'after:2025-07');
check((await val(page, '#fAfter')) === '2025-07', 'partial date shows in the field');
await setVal(page, '#query', 'ext:ipa latest:2');
check(await page.$eval('#extChips input[value="ipa"]', (e) => e.checked), 'chip reflects ext:');
check((await val(page, '#fLatest')) === '2', 'latest field reflects latest:');

// ---- view toggle ----
await page.click('.view-toggle [data-view="grouped"]');
check(await page.$eval('[data-view="grouped"]', (b) => b.getAttribute('aria-pressed') === 'true'), 'aria-pressed on the active view');
check((await page.$$('.release-group')).length === 2, 'grouped view shows 2 releases');
await page.click('.view-toggle [data-view="list"]');

// ---- focus survives the timer ----
await page.focus('.asset-row a.btn:not(.secondary)');
await page.evaluate(() => window.dispatchEvent(new Event('focus')));
await new Promise((r) => setTimeout(r, 200));
check(await page.evaluate(() => document.activeElement?.textContent === 'Download'), 'focus is kept on a Download link');

// ---- cache: reload uses IndexedDB, no API calls ----
apiCalls = 0;
({ page, errors } = await (async () => { await page.close(); return openPage(); })());
await page.waitForFunction(() => document.querySelector('#resultsMeta').textContent.includes('loaded'));
check(apiCalls === 0, 'reopening shows cached results without API calls', `${apiCalls}`);
check((await val(page, '#repo')) === 'demo/app' && (await val(page, '#query')) === 'ext:ipa latest:2', 'repo and query restored');

// ---- refresh failure keeps data ----
failMode = 502;
await page.click('#refreshBtn');
await waitIdle(page);
failMode = null;
check(/^Refresh failed: GitHub API error \(502\): boom Showing results loaded/.test(await text(page, '#status')), 'failed refresh keeps the previous results', await text(page, '#status'));
check((await page.$$('.asset-row')).length === 2, 'previous rows still shown');

// ---- stop ----
delayMs = 400;
await setVal(page, '#repo', 'demo/big');
await page.keyboard.press('Enter');
await page.waitForFunction(() => !document.querySelector('#stopBtn').hidden);
await page.waitForFunction(() => /page 2 of/.test(document.querySelector('#status').textContent), { timeout: 10000 });
await page.click('#stopBtn');
await waitIdle(page);
delayMs = 0;
check(/^Stopped after loading \d+ releases\.$/.test(await text(page, '#status')), 'stop keeps partial results', await text(page, '#status'));

// ---- 1,000-release limit without a token ----
apiCalls = 0;
await page.click('#refreshBtn');
await waitIdle(page);
check(apiCalls === 10, 'stops after 10 pages without a token', `${apiCalls}`);
check((await text(page, '#resultsMeta')).includes('the 1,000 most recent'), 'explains the limit', await text(page, '#resultsMeta'));

// ---- token: session, remembered (encrypted), removal purges token data ----
await page.click('#settings summary');
await page.type('#token', 'github_pat_SECRET_TEST_VALUE');
await page.click('#saveToken');
await page.waitForFunction(() => /until you quit/.test(document.querySelector('#tokenStatus').textContent));
check(true, 'session token saved');
await setVal(page, '#repo', 'demo/private');
await page.keyboard.press('Enter');
await waitIdle(page);
check((await text(page, '#status')).startsWith('Found'), 'private repo loads with the token', await text(page, '#status'));
await page.click('#rememberToken');
await page.click('#saveToken');
await page.waitForFunction(() => /encrypted/.test(document.querySelector('#tokenStatus').textContent));
const stored = await page.evaluate(() => chrome.storage.local.get(null));
check(stored.tokenCipher && !JSON.stringify(stored).includes('SECRET_TEST_VALUE'), 'remembered token is stored encrypted', JSON.stringify(Object.keys(stored)));
check((await page.$$('.asset-row')).length > 0, 'remembering the same token keeps its results');
await page.type('#token', 'github_pat_OTHER_TEST_VALUE');
await page.click('#saveToken');
await page.waitForFunction(() => /previous token were cleared/.test(document.querySelector('#settingsNote').textContent));
check((await page.$$('.asset-row')).length === 0, 'a different token clears results loaded with the old one');
await page.type('#token', 'github_pat_SECRET_TEST_VALUE');
await page.click('#saveToken');
await page.waitForFunction(() => document.querySelector('#settingsNote').textContent === 'Token saved.');
// reload: remembered token decrypts
({ page, errors } = await (async () => { await page.close(); return openPage(); })());
check(/encrypted/.test(await text(page, '#tokenStatus')), 'remembered token survives reopening');
await setVal(page, '#repo', 'demo/private');
await page.keyboard.press('Enter');
await waitIdle(page);
await page.click('#settings summary');
await page.click('#clearToken');
await page.waitForFunction(() => /No token/.test(document.querySelector('#tokenStatus').textContent));
const after = await page.evaluate(async () => ({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null) }));
check(!after.local.tokenCipher && !after.session.token, 'removing the token deletes it everywhere');
check((await page.$$('.asset-row')).length === 0, 'removing the token clears private results');
await setVal(page, '#repo', 'demo/private');
apiCalls = 0;
await page.keyboard.press('Enter');
await waitIdle(page);
check(apiCalls === 1 && /not found/i.test(await text(page, '#status')), 'private repo is not served from cache after token removal', `${apiCalls} ${await text(page, '#status')}`);

// ---- toolbar button: open finder pages report their tab ----
const worker = await sw.worker();
const located = await worker.evaluate(() => chrome.runtime.sendMessage({ type: 'finder:locate' }));
const pageTab = await page.evaluate(() => chrome.tabs.getCurrent());
check(located?.tabId === pageTab.id && located.windowId === pageTab.windowId, 'finder page reports its tab to the background worker', JSON.stringify(located));
const focused = await worker.evaluate(async (tabId, windowId) => {
  await chrome.tabs.update(tabId, { active: true });
  await chrome.windows.update(windowId, { focused: true });
  return (await chrome.tabs.get(tabId)).active;
}, located.tabId, located.windowId);
check(focused, 'background worker can focus that tab without the tabs permission');

// ---- regex guard: a regex that hung the page is dropped on the next open ----
await setVal(page, '#query', '/(a+)+$/ ext:ipa');
// Simulate the page having hung mid-filter: the guard flag is still set.
await page.evaluate(() => localStorage.setItem('regexFilterRunning', '1'));
const errorsBefore = errors;
({ page, errors } = await (async () => { await page.close(); return openPage(); })());
errors.push(...errorsBefore);
check((await val(page, '#query')) === 'ext:ipa', 'regex that hung the page is removed on reopen', await val(page, '#query'));
check(/regex filter made the page stop responding/.test(await text(page, '#settingsNote')), 'and the user is told why');

// ---- a session token's results don't survive the browser quitting ----
await page.click('#settings summary');
await page.click('#clearToken');
await page.waitForFunction(() => /No token/.test(document.querySelector('#tokenStatus').textContent));
await page.type('#token', 'github_pat_SECRET_TEST_VALUE');
await page.click('#saveToken'); // session only: removing the token unticked "Remember"
await page.waitForFunction(() => /until you quit/.test(document.querySelector('#tokenStatus').textContent));
await setVal(page, '#repo', 'demo/private');
await page.keyboard.press('Enter');
await waitIdle(page);
check((await page.$$('.asset-row')).length > 0, 'private repo loads with a session token');
const errorsBeforeQuit = errors;
await page.close();
await browser.close();
await launch();
({ page, errors } = await openPage());
errors.push(...errorsBeforeQuit);
check(/No token/.test(await text(page, '#tokenStatus')), 'session token is gone after the browser quits');
check((await page.$$('.asset-row')).length === 0, 'its private results are not shown after relaunch');
const authedLeft = await page.evaluate(() => new Promise((resolve) => {
  const open = indexedDB.open('release-finder');
  open.onsuccess = () => {
    const all = open.result.transaction('cacheMeta').objectStore('cacheMeta').getAll();
    all.onsuccess = () => resolve(all.result.filter((e) => e.authed).length);
  };
}));
check(authedLeft === 0, 'and they are deleted from the cache', `${authedLeft} left`);

// ---- Delete all data ----
await setVal(page, '#repo', 'demo/app');
await page.keyboard.press('Enter');
await waitIdle(page);
await page.click('#settings summary');
await page.click('#deleteAll');
await page.waitForFunction(() => /All data deleted/.test(document.querySelector('#settingsNote').textContent));
const leftovers = await page.evaluate(() => new Promise((resolve) => {
  const open = indexedDB.open('release-finder');
  open.onsuccess = async () => {
    const db = open.result;
    const count = (name) => new Promise((r) => { const q = db.transaction(name).objectStore(name).count(); q.onsuccess = () => r(q.result); });
    resolve({ local: await chrome.storage.local.get(null), session: await chrome.storage.session.get(null), cache: await count('cacheMeta'), keys: await count('keys') });
  };
}));
check(Object.keys(leftovers.local).length === 0 && Object.keys(leftovers.session).length === 0 && leftovers.cache === 0 && leftovers.keys === 0,
  'Delete all data leaves nothing stored', JSON.stringify(leftovers));
check((await val(page, '#repo')) === '' && (await page.$$('.asset-row')).length === 0, 'and resets the page');

// ---- plaintext token never reaches disk ----
await page.close();
await browser.close();
const files = [];
const walk = (dir) => { for (const f of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, f.name); if (f.isDirectory()) walk(p); else files.push(p); } };
walk(profile);
const leaked = files.filter((f) => { try { return readFileSync(f).includes('SECRET_TEST_VALUE'); } catch { return false; } });
check(leaked.length === 0, 'token text is not written anywhere in the browser profile', leaked.join(', '));

check(errors.length === 0, 'no console errors or CSP violations', errors.join(' | '));
rmSync(profile, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : '\nall browser checks passed');
process.exit(failures ? 1 : 0);
