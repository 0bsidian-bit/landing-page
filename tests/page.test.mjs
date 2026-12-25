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

test('the picture is named and credited, on a phone too', async () => {
  const { page, errors, close } = await open({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true });
  assert.equal(await page.locator('#captionCredit').isVisible(), true);
  assert.match(await page.locator('#wallNow').textContent(), /A test nebula.*A\. Person/);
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

  await page.getByRole('button', { name: 'Edit shortcuts' }).click();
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
  await page.click('#aboutLink');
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
