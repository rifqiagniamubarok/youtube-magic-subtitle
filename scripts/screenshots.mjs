/**
 * Dev-only visual check: captures popup, options, vocabulary and the in-player
 * surfaces in light and dark so a human (or agent) can inspect the result.
 * Usage: node scripts/screenshots.mjs [outDir]
 */
import { chromium } from '@playwright/test';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const out = process.argv[2] ?? '/tmp/linguacaption-shots';
mkdirSync(out, { recursive: true });
const BUILD = join(process.cwd(), 'dist/chrome-mv3');
const watchHtml = readFileSync(join(process.cwd(), 'tests/e2e/fixtures/watch.html'), 'utf8');

const body = (tlang) =>
  JSON.stringify({
    wireMagic: 'pb3',
    events: [
      { tStartMs: 0, dDurationMs: 3000, segs: [{ utf8: tlang ? 'Belajar membutuhkan konsistensi.' : 'Learning requires consistency.' }] },
    ],
  });

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'lc-shots-')), {
  channel: 'chromium',
  headless: true,
  args: [
    `--disable-extensions-except=${BUILD}`,
    `--load-extension=${BUILD}`,
    '--no-first-run',
    '--autoplay-policy=no-user-gesture-required',
  ],
});

const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const extensionId = new URL(worker.url()).host;

await ctx.route('https://www.youtube.com/**', async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/timedtext') {
    return route.fulfill({ status: 200, contentType: 'application/json', body: body(url.searchParams.get('tlang')) });
  }
  if (url.pathname === '/watch') return route.fulfill({ status: 200, contentType: 'text/html', body: watchHtml });
  return route.fulfill({ status: 200, contentType: 'text/html', body: 'x' });
});

await worker.evaluate(async () => {
  await chrome.storage.local.set({
    'linguacaption.settings': {
      schemaVersion: 1,
      enabled: true,
      subtitleMode: 'dual',
      targetLanguage: 'id',
      hideNative: true,
      layout: 'native',
      highlightSaved: true,
      primaryFontPx: 24,
      secondaryFontPx: 18,
    },
  });
});

async function shoot(name, url, { width, height, dark }) {
  const page = await ctx.newPage();
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await page.setViewportSize({ width, height });
  await page.goto(url);
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  await page.close();
}

for (const dark of [false, true]) {
  const suffix = dark ? '-dark' : '-light';
  await shoot(`popup${suffix}`, `chrome-extension://${extensionId}/popup.html`, { width: 348, height: 400, dark });
  await shoot(`options${suffix}`, `chrome-extension://${extensionId}/options.html`, { width: 760, height: 1200, dark });
  await shoot(`vocabulary${suffix}`, `chrome-extension://${extensionId}/options.html#vocabulary`, { width: 860, height: 720, dark });
}

// In-player overlay + popover with a saved entry.
const page = await ctx.newPage();
await page.setViewportSize({ width: 1280, height: 800 });
await page.goto('https://www.youtube.com/watch?v=aaaaaaaaaaa');
await page.waitForFunction(() => Boolean(window.__fixture));
await page.waitForTimeout(800);
await page.locator('[data-linguacaption-overlay]').screenshot({ path: join(out, 'overlay-in-player.png') });
await page.locator('.lc-word', { hasText: 'consistency' }).first().click();
await page.waitForTimeout(300);
await page.screenshot({ path: join(out, 'overlay-popover.png') });

// Transcript layout.
await worker.evaluate(async () => {
  const current = (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'];
  await chrome.storage.local.set({ 'linguacaption.settings': { ...current, layout: 'transcript' } });
});
await page.waitForTimeout(800);
await page.screenshot({ path: join(out, 'transcript-layout.png') });

// Floating layout with grip visible.
await worker.evaluate(async () => {
  const current = (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'];
  await chrome.storage.local.set({ 'linguacaption.settings': { ...current, layout: 'floating' } });
});
await page.waitForTimeout(800);
await page.locator('[data-linguacaption-overlay]').screenshot({ path: join(out, 'floating-layout.png') });

console.log('screenshots in', out);
await ctx.close();
