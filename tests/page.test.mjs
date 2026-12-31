// The built page in a real browser. The picture API, suggestions and icons are stand-ins.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64');
const image = '/api/wallpaper/image?source=apod&u=x';
const PICTURE = {
  id: 'apod:1', title: 'A test nebula', caption: 'Explanation: Gas and dust.', credit: 'Image: A. Person',
  link: 'https://apod.nasa.gov/', src: { thumb: image, sd: image, hd: image, portrait: image },
};

let server, browser, base;

before(async () => {
  server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x');
    const send = (status, type, body) => { res.writeHead(status, { 'content-type': type }); res.end(body); };
    if (pathname === '/api/wallpaper') return send(200, 'application/json', JSON.stringify({ images: [PICTURE] }));
    if (pathname === '/api/wallpaper/image') return send(200, 'image/png', PIXEL);
    if (pathname === '/api/suggest') return send(200, 'application/json', '{"suggestions":["asthma guideline"]}');
    try {
      const file = pathname === '/' ? 'index.html' : pathname.slice(1);
      send(200, TYPES[extname(file)] ?? 'application/octet-stream', await readFile(file));
    } catch {
      send(404, 'text/plain', 'Not found');
    }
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser.close();
  server.close();
});

async function open(options = {}) {
  const context = await browser.newContext({ serviceWorkers: 'block', ...options });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base);
  await page.waitForFunction(() => document.getElementById('captionTitle').textContent === 'A test nebula');
  return { page, errors, close: () => context.close() };
}
const focused = page => page.evaluate(() => document.activeElement.id || document.activeElement.textContent.trim());
const names = page => page.locator('#shortcutList .shortcut-name').allTextContents();

test('on a phone the Picture panel names and credits the picture', async () => {
  const { page, errors, close } = await open({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  assert.equal(await page.locator('#caption').isVisible(), false);
  await page.tap('#backgroundBtn');
  assert.match(await page.locator('#wallNow').innerText(), /A test nebula.*A\. Person/s);
  assert.equal(await page.locator('#wallNowLink').isVisible(), true);
  assert.equal(await page.locator('h1').count(), 1);
  assert.deepEqual(errors, []);
  await close();
});

test('suggestions appear and Enter searches', async () => {
  const { page, close } = await open();
  let asked = '';
  await page.route(/google\.com\/search/, r => { asked = r.request().url(); r.fulfill({ body: 'ok' }); });
  await page.locator('#searchInput').pressSequentially('asthma');
  await page.getByRole('option', { name: 'asthma guideline' }).waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForURL(/google\.com/);
  assert.equal(asked, 'https://www.google.com/search?q=asthma%20guideline');
  await close();
});

test('SearXNG is remembered and searches the NAS directly', async () => {
  const { page, close } = await open();
  const requests = [];
  page.on('request', request => requests.push(new URL(request.url())));
  await page.getByRole('combobox', { name: 'Search engine' }).selectOption({ label: 'SearXNG' });
  await page.reload();
  const input = page.getByRole('combobox', { name: 'Search SearXNG, or type an address' });
  assert.equal(await page.locator('#searchEngine').inputValue(), 'searxng');
  await page.clock.install();
  await input.fill('café & tea #1');
  await page.clock.runFor(100);
  await page.route('https://search.lokeshtewari.uk/search?*', route => route.fulfill({ body: 'ok' }));
  await input.press('Enter');
  await page.waitForURL('https://search.lokeshtewari.uk/search?*');
  const results = new URL(page.url());
  assert.equal(results.searchParams.get('q'), 'café & tea #1');
  assert.equal(requests.some(url => url.pathname === '/api/suggest'), false, 'no web suggestions for SearXNG queries');
  assert.equal(requests.some(url => url.pathname === '/api/icon' && url.searchParams.get('host') === results.hostname), false,
    'no favicon lookup for the NAS host');
  await close();
});

test('shortcuts can be added, renamed, moved and removed', async () => {
  const { page, close } = await open();
  await page.click('.shortcut-add');
  await page.fill('#shortcutUrl', 'hello');
  await page.click('#shortcutForm [type=submit]');
  assert.equal(await page.locator('#shortcutForm').isVisible(), true, '"hello" is not an address');
  await page.fill('#shortcutName', 'BNF');
  await page.fill('#shortcutUrl', 'bnf.nice.org.uk');
  await page.click('#shortcutForm [type=submit]');
  assert.equal((await names(page)).at(-2), 'BNF');

  await page.locator('.shortcut-edit').click();
  await page.locator('.shortcut a', { hasText: 'BNF' }).click();
  await page.fill('#shortcutName', 'Formulary');
  await page.click('#shortcutForm [type=submit]');
  await page.locator('.shortcut a', { hasText: 'Formulary' }).click();
  await page.click('#shortcutLeft');
  await page.click('#shortcutCancel');
  assert.equal((await names(page)).at(-3), 'Formulary');

  await page.getByRole('button', { name: 'Remove Formulary' }).click();
  assert.equal((await names(page)).includes('Formulary'), false);
  await close();
});

test('panels take focus and Escape gives it back', async () => {
  const { page, close } = await open();
  await page.click('#settingsBtn');
  assert.equal(await focused(page), 'Close');
  await page.keyboard.press('Escape');
  assert.equal(await focused(page), 'settingsBtn');
  await close();
});

test('Tab stays out of the page behind a popup', async () => {
  const { page, close } = await open();
  await page.click('#brandLink');
  await page.waitForTimeout(200);
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => !!document.activeElement.closest('.app, .sheet')), false);
  }
  await close();
});

test('a recent search is forgotten with Shift+Delete', async () => {
  const { page, errors, close } = await open();
  await page.evaluate(() => localStorage.setItem('0bsidian_recent_v1', '["old words"]'));
  await page.reload();
  await page.locator('#searchInput').click();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('[role=option] button').count(), 0);
  await page.keyboard.press('Shift+Delete');
  assert.equal(await page.evaluate(() => localStorage.getItem('0bsidian_recent_v1')), '[]');
  assert.deepEqual(errors, []);
  await close();
});

test('arrow keys on the engine list keep focus there', async () => {
  const { page, close } = await open();
  await page.focus('#searchEngine');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'searchEngine');
  await close();
});

test('a removed shortcut comes back with Ctrl+Z', async () => {
  const { page, close } = await open();
  await page.getByRole('button', { name: 'Remove YouTube' }).focus();
  await page.keyboard.press('Enter');
  assert.equal((await names(page)).includes('YouTube'), false);
  await page.keyboard.press('Control+z');
  assert.equal((await names(page))[0], 'YouTube');
  await close();
});

test('the controls leave the middle of the picture clear', async () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 834, height: 1194 }, { width: 393, height: 660 }]) {
    const { page, close } = await open({ viewport });
    const inTheWay = await page.evaluate(() => ['#clockView', '#homeView', '#caption'].filter(s => {
      const r = document.querySelector(s).getBoundingClientRect();
      return r.top < innerHeight * 0.5 && r.bottom > innerHeight * 0.4;
    }));
    assert.deepEqual(inTheWay, [], `${viewport.width}px wide`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true);
    await close();
  }
});

test('on phones the shortcuts sit over the search, and "Add" comes with editing', async () => {
  for (const viewport of [{ width: 393, height: 660 }, { width: 734, height: 343 }]) {
    const { page, close } = await open({ viewport, hasTouch: true, isMobile: true });
    await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished))); // they arrive from below
    const row = await page.locator('.shortcut').last().boundingBox();
    const bar = await page.locator('#searchForm').boundingBox();
    assert.ok(row.y + row.height <= bar.y, `${viewport.width}px wide`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'nothing to scroll');
    assert.equal(await page.locator('.shortcut-add, .shortcut-edit').filter({ visible: true }).count(), 0);
    await page.locator('#settingsBtn').tap();
    await page.locator('#shortcutsEditBtn').tap();
    const done = await page.getByRole('button', { name: 'Done' }).boundingBox();
    assert.ok(done.y >= bar.y && done.y + done.height <= bar.y + bar.height, 'Done takes the search bar\'s place');
    await page.locator('.shortcut-add').tap();
    assert.equal(await page.locator('#shortcutForm').isVisible(), true);
    await page.locator('#shortcutCancel').tap();
    await page.getByRole('button', { name: 'Done' }).tap();
    assert.equal(await page.locator('.shortcut-add').isVisible(), false);
    assert.equal(await page.locator('#searchForm').isVisible(), true);
    await close();
  }
});

test('suggestions stay on screen: below the search bar, above it on phones', async () => {
  for (const [viewport, above] of [[{ width: 1440, height: 900 }, false], [{ width: 393, height: 660 }, true]]) {
    const { page, close } = await open({ viewport });
    await page.locator('#searchInput').pressSequentially('asthma');
    await page.getByRole('option', { name: 'asthma guideline' }).waitFor();
    const list = await page.locator('#suggestList').boundingBox();
    const bar = await page.locator('#searchForm').boundingBox();
    assert.equal(list.y + list.height <= bar.y, above);
    assert.equal(list.y >= bar.y + bar.height, !above);
    assert.ok(list.y >= 0 && list.y + list.height <= viewport.height);
    await close();
  }
});

test('on phones the suggestions fit what the keyboard leaves in view', async () => {
  const { page, close } = await open({ viewport: { width: 393, height: 660 }, hasTouch: true, isMobile: true });
  // As iOS does it: the page keeps its size, and the part in view shrinks and moves down
  await page.evaluate(() => {
    for (const [name, value] of [['height', 330], ['offsetTop', 140]]) Object.defineProperty(visualViewport, name, { value });
  });
  await page.route('**/api/suggest', r => r.fulfill({ json: { suggestions: Array.from({ length: 8 }, (_, i) => `asthma ${i}`) } }));
  await page.locator('#searchInput').pressSequentially('asthma');
  await page.getByRole('option', { name: 'asthma 7' }).waitFor();
  const list = await page.locator('#suggestList').boundingBox();
  assert.ok(list.y >= 140, `starts at ${list.y}`);
  await close();
});

test('the old default dimming goes, a chosen amount stays', async () => {
  const { page, close } = await open();
  const dimAfter = async dim => {
    await page.evaluate(d => localStorage.setItem('0bsidian_wallpaper_v1', JSON.stringify({ source: 'apod', dim: d, rev: 2 })), dim);
    await page.reload();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('0bsidian_wallpaper_v1')).rev === 3);
    return page.locator('#wallDim').inputValue();
  };
  assert.equal(await dimAfter(20), '0');
  assert.equal(await dimAfter(45), '45');
  await close();
});

test('a picture too small for the screen gives way to the newest sharp one', async () => {
  const images = [['small', [1280, 925]], ['sharp', [3840, 2898]], ['older', [6000, 4000]]]
    .map(([title, size]) => ({ ...PICTURE, id: `apod:${title}`, title, size }));
  const shown = async (viewport, list) => {
    const context = await browser.newContext({ serviceWorkers: 'block', viewport, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.route('**/api/wallpaper?*', r => r.fulfill({ json: { images: list } }));
    await page.goto(base);
    await page.waitForFunction(() => document.querySelector('#captionTitle').textContent);
    const title = await page.locator('#captionTitle').textContent();
    await context.close();
    return title;
  };
  assert.equal(await shown({ width: 1440, height: 900 }, images), 'sharp');
  assert.equal(await shown({ width: 393, height: 852 }, images), 'sharp');
  assert.equal(await shown({ width: 640, height: 480 }, images), 'small', 'big enough for a small window');
  assert.equal(await shown({ width: 1440, height: 900 }, images.slice(0, 1)), 'small', 'nothing sharper to show');
});

test('nothing is named while the picture is still loading', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.route('**/api/wallpaper/image*', () => {}); // never answers
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#clockDate').textContent);
  assert.equal(await page.locator('#captionTitle').textContent(), '');
  await context.close();
});
