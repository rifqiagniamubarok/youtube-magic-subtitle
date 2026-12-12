/**
 * Shared browser harness: unpacked build, isolated profile, intercepted YouTube.
 * All fixtures are local; no live YouTube or provider traffic.
 */
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captionBody } from './fixtures/timedtext';

export const VIDEO_ID = 'aaaaaaaaaaa';
export const BUILD_DIR = join(process.cwd(), 'dist/chrome-mv3');
const watchFixture = readFileSync(join(process.cwd(), 'tests/e2e/fixtures/watch.html'), 'utf8');

export interface Harness {
  context: BrowserContext;
  extensionId: string;
  close(): Promise<void>;
  setSettings(patch: Record<string, unknown>): Promise<void>;
  openWatch(query?: string): Promise<Page>;
  openPopup(): Promise<Page>;
  setViaPopup(patch: { enabled?: boolean; subtitleMode?: 'original' | 'dual' | 'translated' }): Promise<Page>;
  openExtension(path: 'popup' | 'options' | 'vocabulary'): Promise<Page>;
}

export async function launchHarness(): Promise<Harness> {
  const profile = mkdtempSync(join(tmpdir(), 'linguacaption-e2e-'));
  const context = await chromium.launchPersistentContext(profile, {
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
  const extensionId = new URL(worker.url()).host;

  await context.route('https://www.youtube.com/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/timedtext') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: captionBody(url.searchParams.get('tlang') ?? undefined, url.searchParams.get('short') === '1'),
      });
      return;
    }
    if (url.pathname === '/watch') {
      await route.fulfill({ status: 200, contentType: 'text/html', body: watchFixture });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>fixture</body></html>' });
  });

  const setSettings = async (patch: Record<string, unknown>) => {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await sw.evaluate(async (settingsPatch) => {
      const current = (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'] as
        | Record<string, unknown>
        | undefined;
      await chrome.storage.local.set({
        'linguacaption.settings': { ...(current ?? {}), schemaVersion: 1, ...settingsPatch },
      });
    }, patch);
  };

  const openWatch = async (query = '') => {
    const page = await context.newPage();
    await page.goto(`https://www.youtube.com/watch?v=${VIDEO_ID}${query}`);
    await page.waitForFunction(() => Boolean((window as unknown as { __fixture?: unknown }).__fixture));
    return page;
  };

  const openExtension = async (path: 'popup' | 'options' | 'vocabulary') => {
    const page = await context.newPage();
    const target =
      path === 'vocabulary' ? `options.html#vocabulary` : `${path}.html`;
    await page.goto(`chrome-extension://${extensionId}/${target}`);
    return page;
  };

  const setViaPopup: Harness['setViaPopup'] = async (patch) => {
    const popup = await openExtension('popup');
    if (patch.enabled !== undefined) {
      const checkbox = popup.locator('#enabled');
      if ((await checkbox.isChecked()) !== patch.enabled) await checkbox.click();
      await popup.locator('#status').filter({ hasText: 'Saved' }).waitFor();
    }
    if (patch.subtitleMode) {
      await popup.locator('#mode').selectOption(patch.subtitleMode);
      await popup.locator('#status').filter({ hasText: 'Saved' }).waitFor();
    }
    return popup;
  };

  return {
    context,
    extensionId,
    close: () => context.close(),
    setSettings,
    openWatch,
    openPopup: () => openExtension('popup'),
    setViaPopup,
    openExtension,
  };
}

export const overlay = (page: Page) => page.locator('[data-linguacaption-overlay]');
export const primary = (page: Page) => page.locator('#lc-primary');
export const secondary = (page: Page) => page.locator('#lc-secondary');
export const popover = (page: Page) => page.locator('.lc-popover');
