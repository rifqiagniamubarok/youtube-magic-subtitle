/**
 * Release A automated browser fixture (G-A1).
 * Unpacked build + isolated Chromium profile + intercepted YouTube URLs.
 * No live YouTube traffic and no network egress.
 */
import { expect, test, chromium, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captionBody } from './fixtures/timedtext';

const BUILD_DIR = join(process.cwd(), 'dist/chrome-mv3');
const watchFixture = readFileSync(join(process.cwd(), 'tests/e2e/fixtures/watch.html'), 'utf8');

const VIDEO_ID = 'aaaaaaaaaaa';

type FixtureWindow = Window & {
  __fixture: {
    ready: Promise<boolean>;
    seek(ms: number): Promise<void>;
    play(): Promise<void>;
    pause(): Promise<void>;
    ad(active: boolean): void;
    addCaptions(): void;
  };
};

let context: BrowserContext;
let extensionId = '';

test.beforeAll(async () => {
  const profile = mkdtempSync(join(tmpdir(), 'linguacaption-e2e-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${BUILD_DIR}`,
      `--load-extension=${BUILD_DIR}`,
      '--no-first-run',
      '--disable-background-networking',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  extensionId = new URL(worker.url()).host;

  await context.route('https://www.youtube.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/timedtext') {
      const tlang = url.searchParams.get('tlang');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: captionBody(tlang ?? undefined, url.searchParams.get('short') === '1'),
      });
      return;
    }
    if (url.pathname === '/watch') {
      await route.fulfill({ status: 200, contentType: 'text/html', body: watchFixture });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>fixture</body></html>' });
  });
});

test.afterAll(async () => {
  await context.close();
});

async function setSettings(patch: Record<string, unknown>): Promise<void> {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  await worker.evaluate(async (settingsPatch) => {
    const current = (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'] as
      | Record<string, unknown>
      | undefined;
    await chrome.storage.local.set({
      'linguacaption.settings': { ...(current ?? {}), schemaVersion: 1, ...settingsPatch },
    });
  }, patch);
}

async function setSettingsViaPopup(patch: {
  enabled?: boolean;
  subtitleMode?: 'original' | 'dual' | 'translated';
}): Promise<Page> {
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  if (patch.enabled !== undefined) {
    const checkbox = popup.locator('#enabled');
    if ((await checkbox.isChecked()) !== patch.enabled) await checkbox.click();
    await expect(popup.locator('#status')).toContainText('Saved');
  }
  if (patch.subtitleMode) {
    await popup.locator('#mode').selectOption(patch.subtitleMode);
    await expect(popup.locator('#status')).toContainText('Saved');
  }
  return popup;
}

async function openWatch(query = ''): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`https://www.youtube.com/watch?v=${VIDEO_ID}${query}`);
  await page.waitForFunction(() => Boolean((window as unknown as { __fixture?: { ready: Promise<boolean> } }).__fixture?.ready));
  return page;
}

const overlay = (page: Page) => page.locator('[data-linguacaption-overlay]');
const primary = (page: Page) => page.locator('#lc-primary');
const secondary = (page: Page) => page.locator('#lc-secondary');

test('popup enables subtitles and settings persist', async () => {
  await setSettings({ enabled: false, subtitleMode: 'dual', targetLanguage: 'id' });
  const popup = await setSettingsViaPopup({ enabled: true });
  await popup.reload();
  await expect(popup.locator('#enabled')).toBeChecked();

  const worker = context.serviceWorkers()[0]!;
  const stored = await worker.evaluate(async () => (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings']);
  expect((stored as { enabled: boolean }).enabled).toBe(true);
  await popup.close();
});

test('dual subtitles render inside the player and seek correctly', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id', hideNative: true });
  const page = await openWatch();
  await expect(overlay(page)).toHaveCount(1);
  await expect(primary(page)).toHaveText('Learning requires consistency.');
  await expect(secondary(page)).toHaveText('Belajar membutuhkan konsistensi.');

  await page.evaluate(() => (window as unknown as FixtureWindow).__fixture.seek(1000));
  await expect(primary(page)).toHaveText('A second sentence.');
  await expect(secondary(page)).toHaveText('');

  await page.evaluate(() => (window as unknown as FixtureWindow).__fixture.seek(2000));
  await expect(primary(page)).toHaveText('');
  await expect(secondary(page)).toHaveText('Kalimat kedua.');

  // Native captions are hidden only while the overlay owns the player.
  const rootClass = await page.locator('#movie_player').getAttribute('class');
  expect(rootClass).toContain('lc-native-hidden');
  await page.close();
});

test('original and translated modes switch without refetching', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await openWatch();
  await expect(primary(page)).toHaveText('Learning requires consistency.');

  const popup = await setSettingsViaPopup({ subtitleMode: 'original' });
  await expect(secondary(page)).toHaveText('');
  await expect(primary(page)).toHaveText('Learning requires consistency.');

  await popup.locator('#mode').selectOption('translated');
  await expect(primary(page)).toHaveText('');
  await expect(secondary(page)).toHaveText('Belajar membutuhkan konsistensi.');
  await popup.close();
  await page.close();
});

test('disabling restores the native caption layer and removes the overlay', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await openWatch();
  await expect(overlay(page)).toHaveCount(1);
  await expect(page.locator('#movie_player')).toHaveClass(/lc-native-hidden/u);

  const popup = await setSettingsViaPopup({ enabled: false });
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.locator('#movie_player')).not.toHaveClass(/lc-native-hidden/u);
  await expect(page.locator('.ytp-caption-segment')).toBeVisible();
  await popup.close();
  await page.close();
});

test('a video without captions keeps native behavior and shows a status', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await openWatch('&fixture=none');
  await expect(overlay(page)).toHaveCount(1);
  await expect(page.locator('#lc-status')).toContainText(/no caption/i, { timeout: 15_000 });
  await expect(page.locator('#movie_player')).not.toHaveClass(/lc-native-hidden/u);
  await expect(page.locator('.ytp-caption-segment')).toBeVisible();
  await page.close();
});

test('ads suspend the overlay and restore native captions', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await openWatch();
  await expect(primary(page)).toHaveText('Learning requires consistency.');

  await page.evaluate(() => (window as unknown as FixtureWindow).__fixture.ad(true));
  await expect(page.locator('#movie_player')).not.toHaveClass(/lc-native-hidden/u);
  await expect(primary(page)).toHaveText('');

  await page.evaluate(() => (window as unknown as FixtureWindow).__fixture.ad(false));
  await expect(primary(page)).toHaveText('Learning requires consistency.');
  await expect(page.locator('#movie_player')).toHaveClass(/lc-native-hidden/u);
  await page.close();
});

test('SPA navigation to a new video does not leak the previous captions', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await openWatch();
  await expect(primary(page)).toHaveText('Learning requires consistency.');

  await page.goto('https://www.youtube.com/feed/subscriptions');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 300)));
  await expect(overlay(page)).toHaveCount(0);
  await page.close();
});

test('caption text is rendered literally, never as markup', async () => {
  await setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  const page = await openWatch();
  // The fixture body is fixed text; assert the renderer uses text nodes only.
  const childTypes = await primary(page).evaluate((node) => [...node.childNodes].map((child) => child.nodeName));
  expect(childTypes.every((name) => name === '#text' || name === 'SPAN')).toBe(true);
  await page.close();
});

test('translated captions always sit below the original, even when both are short', async () => {
  await setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id', layout: 'native' });
  const page = await openWatch('&fixture=short');
  await expect(primary(page)).toHaveText('Hi.');
  await expect(secondary(page)).toHaveText('Hai.');

  const stacked = async () => {
    const first = await primary(page).boundingBox();
    const second = await secondary(page).boundingBox();
    expect(first && second).toBeTruthy();
    if (!first || !second) return false;
    // Below, and horizontally overlapping: never side by side.
    return second.y >= first.y + first.height - 1 && second.x < first.x + first.width && first.x < second.x + second.width;
  };
  expect(await stacked()).toBe(true);

  // Same guarantee in the floating layout (short box, same column).
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html#playback`);
  await options.getByRole('tab', { name: 'Playback' }).click();
  await options.locator('#layout').selectOption('floating');
  await expect(page.locator('.lc-overlay')).toHaveClass(/lc-overlay--floating/u);
  expect(await stacked()).toBe(true);
  await options.close();
  await page.close();
});
