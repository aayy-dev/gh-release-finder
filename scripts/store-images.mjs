// Generates the store screenshots and promo tiles from the real extension UI.
//
//   CHROME_PATH=/path/to/chromium INTER_FONT=/path/to/InterVariable.ttf node scripts/store-images.mjs
//
// Release data for the screenshots comes from the public cli/cli repository
// (3 API requests; set GITHUB_TOKEN to use a token). INTER_FONT (SIL Open Font
// License, https://github.com/rsms/inter) is used for the promo tiles; they are
// skipped if it isn't set. Needs ImageMagick (`magick`) to drop alpha channels.
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const EXT = `${root}extension`;
const CHROME_PATH = process.env.CHROME_PATH ?? '/Applications/Chromium.app/Contents/MacOS/Chromium';
const REPO = 'cli/cli';
// Leave out PNG timestamp chunks so unchanged images stay byte-identical.
const NO_TIMESTAMPS = ['-define', 'png:exclude-chunks=date,time'];

// ---- release data, fetched once and replayed to the page ----
const pages = [];
for (let url = `https://api.github.com/repos/${REPO}/releases?per_page=100`; url;) {
    const headers = { Accept: 'application/vnd.github+json' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
    pages.push({ url, body: await res.text(), link: res.headers.get('link') ?? '' });
    url = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}

const browser = await puppeteer.launch({
    executablePath: CHROME_PATH, headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const worker = await browser.waitForTarget((t) => t.type() === 'service_worker');
const pageUrl = `chrome-extension://${new URL(worker.url()).host}/index.html`;

async function openFinder(scale) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: scale });
    await page.setRequestInterception(true);
    page.on('request', (req) => {
        const match = pages.find((p) => p.url === req.url());
        if (!match) return req.continue();
        req.respond({
            status: 200, contentType: 'application/json', body: match.body,
            headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Link', link: match.link },
        });
    });
    await page.goto(pageUrl);
    await page.waitForFunction(() => document.querySelector('#tokenStatus').textContent !== '');
    return page;
}

async function setQuery(page, query) {
    await page.$eval('#query', (e, q) => { e.value = q; e.dispatchEvent(new Event('input', { bubbles: true })); }, query);
}

// Each scene sets up the page; the first one loads the repository.
const scenes = [
    async (page) => {
        await page.$eval('#repo', (e, r) => { e.value = r; }, REPO);
        await setQuery(page, 'ext:pkg,msi latest:3');
        await page.click('#loadBtn');
        await page.waitForFunction(() => /^Found/.test(document.querySelector('#status').textContent));
    },
    async (page) => {
        await setQuery(page, 'ext:deb,rpm -arm latest:2 sort:largest');
        await page.click('.view-toggle [data-view="grouped"]');
    },
    async (page) => {
        await page.click('.view-toggle [data-view="list"]');
        await setQuery(page, 'ext:zip,msi latest:4 sort:downloads');
        await page.click('#advanced summary');
    },
    async (page) => {
        await page.click('#advanced summary');
        await page.click('#syntaxHelp summary');
        await setQuery(page, 'size:>15MB sort:largest latest:5');
        await page.$eval('.sidebar-panel', (e) => { e.scrollTop = 0; });
    },
    async (page) => {
        await page.click('#syntaxHelp summary');
        await setQuery(page, 'checksums latest:6');
        await page.click('#settings summary');
    },
];

const outputs = [{ dir: 'store/chrome', scale: 1 }, { dir: 'store/mac', scale: 2 }];
for (const { dir, scale } of outputs) {
    mkdirSync(`${root}${dir}`, { recursive: true });
    const page = await openFinder(scale);
    for (const [i, scene] of scenes.entries()) {
        await scene(page);
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(0, 0); // no hover highlight on the last clicked button
        await new Promise((r) => setTimeout(r, 300));
        const file = `${root}${dir}/screenshot-${i + 1}.png`;
        await page.screenshot({ path: file });
        // Both stores want opaque images (App Store screenshots can't have an alpha channel).
        execFileSync('magick', [file, ...NO_TIMESTAMPS, '-background', '#0f172a', '-alpha', 'remove', '-alpha', 'off', file]);
    }
    await page.close();
}

// ---- promo tiles ----
if (process.env.INTER_FONT) {
    const icon = `data:image/png;base64,${readFileSync(`${EXT}/images/icon-512.png`).toString('base64')}`;
    const shot = `data:image/png;base64,${readFileSync(`${root}store/chrome/screenshot-1.png`).toString('base64')}`;
    const font = `data:font/ttf;base64,${readFileSync(process.env.INTER_FONT).toString('base64')}`;
    const tile = (width, height, iconSize, title, tagline, screenshot) => `<!DOCTYPE html><html><head><style>
        @font-face { font-family: Inter; src: url(${font}); font-weight: 100 900; }
        body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; font-family: Inter, sans-serif;
               background: radial-gradient(circle at 20% 30%, #1e3a8a 0%, #0f172a 60%); color: #f8fafc;
               display: flex; align-items: center; gap: ${iconSize * 0.25}px; padding: 0 ${iconSize * 0.35}px; box-sizing: border-box; }
        img.icon { width: ${iconSize}px; height: ${iconSize}px; flex: none; }
        h1 { margin: 0; font-size: ${title}px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.1; white-space: nowrap; }
        p { margin: ${title * 0.3}px 0 0; font-size: ${tagline}px; color: #cbd5e1; line-height: 1.3; white-space: nowrap; }
        img.shot { margin-left: auto; width: ${width * 0.44}px; border-radius: 12px; box-shadow: 0 20px 60px rgba(0,0,0,.5); }
        </style></head><body><img class="icon" src="${icon}" alt=""><div><h1>Release Finder<br>for GitHub</h1>
        <p>Find and download any file<br>from any release.</p></div>${screenshot ? `<img class="shot" src="${shot}" alt="">` : ''}</body></html>`;
    const promos = [
        { file: 'store/chrome/promo-small-440x280.png', width: 440, height: 280, html: tile(440, 280, 96, 30, 15, false) },
        { file: 'store/chrome/promo-marquee-1400x560.png', width: 1400, height: 560, html: tile(1400, 560, 150, 52, 24, true) },
    ];
    const page = await browser.newPage();
    for (const { file, width, height, html } of promos) {
        await page.setViewport({ width, height, deviceScaleFactor: 1 });
        await page.setContent(html, { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `${root}${file}` });
        execFileSync('magick', [`${root}${file}`, ...NO_TIMESTAMPS, '-alpha', 'off', `${root}${file}`]);
    }
} else {
    console.log('INTER_FONT not set; skipped the promo tiles.');
}

await browser.close();
console.log('Store images written to store/chrome and store/mac.');
