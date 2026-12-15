// node scripts/smoke_gameplay.mjs [--block-sw] [--prism | --metallic] [--fallback] [--screenshots]
// A real browser session against the local dev shell with no backend or external requests.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const metallic = process.argv.includes('--metallic');
const prism = process.argv.includes('--prism');
const fallback = process.argv.includes('--fallback');
const capture = process.argv.includes('--screenshots');
const blocked = process.argv.includes('--block-sw');
const server = await createServer({
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 41841, strictPort: false, open: false, hmr: false }
});
let browser;
try {
  await server.listen();
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-webgl'] });
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    serviceWorkers: blocked ? 'block' : 'allow'
  });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    }
    return route.continue();
  });
  const catalog = await (await fetch(origin + '/songs.json')).json();
  assert.ok(catalog.length > 0);
  const again = await (await fetch(origin + '/songs.json')).json();
  assert.deepEqual(again, catalog);
  if (fallback) await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
      return kind === 'webgl2' ? null : getContext.call(this, kind, ...args);
    };
  });
  const shots = async name => {
    if (capture) await page.screenshot({ path: '.cache/' + name + '.png' });
  };
  await page.goto(origin);
  await page.locator('#boot-loading').waitFor({ state: 'hidden' });
  const webgl = await page.locator('#game-canvas-container canvas').getAttribute('data-renderer');
  assert.equal(webgl, 'MeowCan WebGL');
  if (metallic) {
    await page.locator('#btn-settings').click();
    await page.locator('#btn-skin').selectOption('metallic');
    await page.waitForFunction(() => document.body.dataset.skin === 'metallic');
    await page.locator('#btn-close-settings').click();
  }
  if (prism) {
    const stage = page.locator('canvas.prism-stage');
    const ready = () => page.waitForFunction(expected =>
      document.querySelector('canvas.prism-stage')?.dataset.ready === expected, fallback ? 'fallback' : 'true');
    assert.equal(await stage.count(), 0);
    await page.locator('#btn-settings').click();
    for (const skin of ['metallic', 'prism', 'classic', 'prism']) {
      await page.locator('#btn-skin').selectOption(skin);
      await page.waitForFunction(id => document.body.dataset.skin === id, skin);
      if (skin === 'prism') await ready();
      assert.equal(await stage.count(), skin === 'prism' ? 1 : 0);
    }
    await shots('settings');
    await page.locator('#btn-close-settings').click();
    await page.reload();
    await page.locator('#boot-loading').waitFor({ state: 'hidden' });
    await ready();
    assert.equal(await page.locator('body').getAttribute('data-skin'), 'prism');
    await shots('prism');
  }
  await page.locator('#btn-song-select').click();
  const row = page.locator('#song-table-body tr[data-id]').first();
  const songId = await row.getAttribute('data-id');
  await row.dblclick();
  await page.waitForFunction(() => !document.querySelector('#btn-arcade-start').disabled);
  await page.locator('#btn-auto').click();
  await page.locator('#btn-arcade-start').click();
  await page.waitForFunction(() => window.__canMusicGame?.isRunning);
  await page.waitForFunction(() => window.__canMusicGame.renderer.usedHeads > 0);
  if (prism) {
    await page.waitForFunction(() => window.__canMusicGame.renderer.displayedCombo > 0);
    assert.ok(await page.locator('#btn-skin').isDisabled());
    await shots('playing');
    await page.setViewportSize({ width:390, height:844 });
    await page.waitForTimeout(250);
    await shots('portrait');
    await page.setViewportSize({ width:1366, height:900 });
    await page.waitForTimeout(250);
  }
  const result = await page.evaluate(() => {
    const game = window.__canMusicGame;
    return { playing: game.isRunning, autoplay: game.isAutoPlay,
      total: game.currentSong.playableNotes.length, heads: game.renderer.usedHeads };
  });
  assert.ok(result.playing && result.autoplay && result.total > 0);
  await page.locator('#btn-arcade-abort').click();
  await page.waitForFunction(() => !window.__canMusicGame.isRunning);
  if (prism) {
    await shots('result');
    await page.locator('#btn-restart').click();
    await page.waitForFunction(() => window.__canMusicGame.isRunning);
    await page.locator('#btn-arcade-abort').click();
    await page.waitForFunction(() => !window.__canMusicGame.isRunning);
  }
  assert.deepEqual(errors, []);
  console.log({ blocked, metallic, prism, fallback, songs: catalog.length, songId, webgl, ...result, aborted: true });
} finally {
  await browser?.close();
  await server.close();
}
