// node scripts/smoke_gameplay.mjs [--block-sw] [--metallic | --mobile]
// Chrome regression against local Vite; no production backend or external requests.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const mobile = process.argv.includes('--mobile');
const selected = mobile ? 'mobile' : process.argv.includes('--metallic') ? 'metallic' : 'classic';
const blocked = process.argv.includes('--block-sw');
const skinKey = 'meowcan.skin';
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
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') {
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    }
    return route.continue();
  });
  const catalogResponse = await fetch(origin + '/songs.json');
  assert.ok(catalogResponse.ok);
  const catalog = await catalogResponse.json();
  assert.ok(catalog.length > 0);
  assert.deepEqual(await (await fetch(origin + '/songs.json')).json(), catalog);

  await page.addInitScript(({ key, value }) => {
    if (sessionStorage.getItem('skin-regression-seeded')) return;
    sessionStorage.setItem('skin-regression-seeded', 'yes');
    localStorage.setItem(key, value);
  }, { key: skinKey, value: selected === 'classic' ? 'prism' : selected });
  const waitForBoot = () => page.locator('#boot-loading').waitFor({ state: 'hidden' });
  const waitForSkin = id => page.waitForFunction(skin => document.body.dataset.skin === skin, id);
  // Old trial links are ignored: keep a valid saved skin, or use classic for a removed one.
  await page.goto(origin + '/?skin=prism');
  await waitForBoot();
  await waitForSkin(selected);
  const webgl = await page.locator('#game-canvas-container canvas').getAttribute('data-renderer');
  assert.equal(webgl, 'MeowCan WebGL');
  assert.equal(await page.locator('#game-canvas-container canvas').count(), 1);

  if (!mobile) {
    await page.locator('#btn-settings').click();
    const button = page.locator('#btn-skin');
    assert.equal(await button.evaluate(el => el.tagName), 'BUTTON');
    for (const id of [selected === 'classic' ? 'metallic' : 'classic', selected]) {
      await button.click();
      await waitForSkin(id);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), skinKey), id);
    }
    await page.locator('#btn-close-settings').click();
  }
  await page.reload();
  await waitForBoot();
  await waitForSkin(selected);

  await page.locator('#btn-song-select').click();
  const row = page.locator('#song-table-body tr[data-id]').first();
  const songId = await row.getAttribute('data-id');
  await row.dblclick();
  await page.waitForFunction(() => !document.querySelector('#btn-arcade-start').disabled);
  await page.locator('#btn-auto').click();
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  const start = mobile ? '#btn-portrait-start' : '#btn-arcade-start';
  const stop = mobile ? '#btn-portrait-abort' : '#btn-arcade-abort';
  await page.locator(start).click();
  await page.waitForFunction(() => window.__canMusicGame?.isRunning);
  await page.waitForFunction(() => window.__canMusicGame.judgment.score.maxCombo > 0);
  assert.ok(await page.locator('#btn-skin').isDisabled());
  const result = await page.evaluate(() => {
    const game = window.__canMusicGame;
    return { playing: game.isRunning, autoplay: game.isAutoPlay,
      total: game.currentSong.playableNotes.length, score: game.judgment.score.score,
      maxCombo: game.judgment.score.maxCombo };
  });
  assert.ok(result.playing && result.autoplay && result.total > 0 && result.score > 0);
  await page.locator(stop).click();
  await page.waitForFunction(isMobile => {
    const game = window.__canMusicGame;
    return !game.isRunning && (isMobile
      ? game.renderer.mobileStage.resultLayer.visible : game.renderer.getResultData() !== null);
  }, mobile);
  await page.locator('#btn-restart').click();
  await page.waitForFunction(() => window.__canMusicGame.isRunning);
  await page.locator(stop).click();
  await page.waitForFunction(() => !window.__canMusicGame.isRunning);
  assert.deepEqual(errors, []);
  console.log({ blocked, selected, songs: catalog.length, songId, webgl, ...result, resultAndRestart: true });
} finally {
  await browser?.close();
  await server.close();
}
