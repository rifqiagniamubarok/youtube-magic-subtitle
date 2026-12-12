/**
 * Release C automation: floating layout, layout switching, transcript panel.
 * Live fullscreen behaviour stays a manual case (M09).
 */
import { expect, test } from '@playwright/test';
import { launchHarness, overlay, primary, type Harness } from './harness';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let harness: Harness;

test.beforeAll(async () => {
  harness = await launchHarness();
});

test.afterAll(async () => {
  await harness.close();
});

test('floating layout shows a grip and persists a dragged position', async () => {
  await harness.setSettings({
    enabled: true,
    subtitleMode: 'dual',
    targetLanguage: 'id',
    layout: 'floating',
    position: { x: 0.5, y: 1 },
  });
  const page = await harness.openWatch();
  await expect(primary(page)).toHaveText('Learning requires consistency.');
  await expect(page.locator('.lc-overlay')).toHaveClass(/lc-overlay--floating/u);

  const grip = page.locator('#lc-grip');
  await expect(grip).toBeVisible();
  const box = await grip.boundingBox();
  expect(box).toBeTruthy();
  if (!box) return;

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 220, box.y + box.height / 2 - 160, { steps: 10 });
  await page.mouse.up();

  const worker = harness.context.serviceWorkers()[0]!;
  await expect
    .poll(async () => {
      return worker.evaluate(async () => {
        const stored = (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'] as {
          position: { x: number; y: number };
        };
        return stored.position;
      });
    })
    .not.toEqual({ x: 0.5, y: 1 });
  await page.close();
});

test('switching layouts keeps one overlay and one engine', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id', layout: 'native' });
  const page = await harness.openWatch();
  await expect(overlay(page)).toHaveCount(1);

  const popup = await harness.openPopup();
  await popup.locator('#mode').selectOption('dual');
  await popup.close();

  const options = await harness.openExtension('options');
  await options.getByRole('tab', { name: 'Playback' }).click();
  await expect(options.locator('#panel-playback')).toBeVisible();
  await options.locator('#layout').selectOption('floating');
  await expect(options.locator('#settings-status')).toContainText('Saved');
  await expect(page.locator('.lc-overlay')).toHaveClass(/lc-overlay--floating/u);
  await expect(overlay(page)).toHaveCount(1);

  await options.locator('#layout').selectOption('transcript');
  await expect(options.locator('#settings-status')).toContainText('Saved');
  await expect(page.locator('.lc-transcript-panel')).toBeVisible();
  await expect(overlay(page)).toHaveCount(1);

  await options.locator('#layout').selectOption('native');
  await expect(page.locator('.lc-transcript-panel')).toHaveCount(0);
  await expect(overlay(page)).toHaveCount(1);
  await options.close();
  await page.close();
});

test('transcript rows seek, search and stay bounded', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id', layout: 'transcript' });
  const page = await harness.openWatch();
  const panel = page.locator('.lc-transcript-panel');
  await expect(panel).toBeVisible();

  const rows = panel.locator('.lc-transcript-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Learning requires consistency.');
  await expect(rows.first()).toContainText('Belajar membutuhkan konsistensi.');

  await rows.first().locator('.lc-transcript-time').click();
  const time = await page.evaluate(() => document.querySelector('video')?.currentTime ?? -1);
  expect(time).toBe(0);

  await panel.locator('input[type="search"]').fill('second');
  await expect(panel.locator('.lc-transcript-row')).toHaveCount(1);
  await expect(panel.locator('.lc-transcript-row').first()).toContainText('A second sentence.');

  await panel.locator('input[type="search"]').fill('nothing matches');
  await expect(panel.locator('.lc-transcript-row')).toHaveCount(0);
  await page.close();
});

test('transcript original text is interactive and opens the local popover', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id', layout: 'transcript' });
  const page = await harness.openWatch();
  const panel = page.locator('.lc-transcript-panel');
  await expect(panel).toBeVisible();
  await panel.locator('.lc-word', { hasText: 'consistency' }).first().click();
  await expect(page.locator('.lc-popover')).toBeVisible();
  await expect(page.locator('.lc-popover h3')).toHaveText('consistency');
  await page.close();
});

test('vocabulary export produces versioned JSON and import merges records', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  const page = await harness.openWatch();
  await page.locator('.lc-word', { hasText: 'consistency' }).first().click();
  await page.locator('#lc-popover-meaning').fill('konsistensi');
  await page.locator('.lc-popover button[data-tone="primary"]').click();
  await page.locator('.lc-popover-status').filter({ hasText: 'Saved to vocabulary' }).waitFor();
  await page.close();

  const library = await harness.openExtension('vocabulary');
  const downloadPromise = library.waitForEvent('download');
  await library.locator('#export').click();
  const download = await downloadPromise;
  const path = await download.path();
  expect(path).toBeTruthy();
  const content = JSON.parse(readFileSync(path as string, 'utf8')) as {
    schemaVersion: number;
    entries: { text: string; definition?: { translation?: string } }[];
  };
  expect(content.schemaVersion).toBe(1);
  expect(content.entries[0]?.text).toBe('consistency');
  expect(JSON.stringify(content)).not.toContain('apiKey');
  expect(JSON.stringify(content)).not.toContain('lookupCache');

  const importPath = join(mkdtempSync(join(tmpdir(), 'lc-import-')), 'import.json');
  writeFileSync(
    importPath,
    JSON.stringify({
      schemaVersion: 1,
      entries: [
        {
          text: 'learning',
          kind: 'word',
          sourceLanguage: 'en',
          targetLanguage: 'id',
          definition: { translation: 'pembelajaran' },
          occurrences: [
            {
              videoId: 'aaaaaaaaaaa',
              timestampMs: 0,
              originalContext: 'Learning requires consistency.',
              surfaceForm: 'Learning',
            },
          ],
        },
        { text: 'broken entry' },
      ],
    }),
  );
  await library.setInputFiles('#import-file', importPath);
  await expect(library.locator('#panel-vocabulary #status')).toContainText('Imported 1 entry, skipped 1');
  await library.locator('#search').fill('learning');
  await expect(library.locator('.entry h3').first()).toHaveText('learning');
  await library.close();
});

test('saved-word highlighting is opt-in and updates after a save', async () => {
  await harness.setSettings({
    enabled: true,
    subtitleMode: 'original',
    targetLanguage: 'id',
    layout: 'native',
    highlightSaved: true,
  });
  const page = await harness.openWatch();
  const word = page.locator('.lc-word', { hasText: 'requires' }).first();
  await expect(word).not.toHaveClass(/lc-word--saved/u);

  await word.click();
  await page.locator('.lc-popover button[data-tone="primary"]').click();
  await expect(page.locator('.lc-popover-status')).toHaveText(/Saved to vocabulary|Already saved/u);
  await expect(page.locator('.lc-word', { hasText: 'requires' }).first()).toHaveClass(/lc-word--saved/u);
  await page.close();

  // Opt out again: no highlight.
  await harness.setSettings({ highlightSaved: false });
  const second = await harness.openWatch();
  await expect(second.locator('.lc-word', { hasText: 'requires' }).first()).not.toHaveClass(/lc-word--saved/u);
  await second.close();
});

test('settings use a sidebar with one panel at a time, keyboard nav and deep links', async () => {
  const options = await harness.openExtension('options');
  await expect(options).toHaveTitle('YouTube Magic Subtitle settings');
  await expect(options.locator('#panel-languages')).toBeVisible();
  await expect(options.locator('#panel-playback')).toBeHidden();

  await options.getByRole('tab', { name: 'Appearance' }).click();
  await expect(options.locator('#panel-appearance')).toBeVisible();
  await expect(options.locator('#panel-languages')).toBeHidden();
  await expect(options.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true');

  // Roving focus inside the tablist: arrow keys move and activate.
  await options.getByRole('tab', { name: 'Appearance' }).press('ArrowDown');
  await expect(options.locator('#panel-provider')).toBeVisible();
  await options.getByRole('tab', { name: 'AI Provider' }).press('Home');
  await expect(options.locator('#panel-languages')).toBeVisible();

  // The selected panel is deep-linkable and survives a reload.
  await options.getByRole('tab', { name: 'Playback' }).click();
  await expect(options).toHaveURL(/#playback$/u);
  await options.reload();
  await expect(options.locator('#panel-playback')).toBeVisible();
  await options.close();
});

test('the product name is YouTube Magic Subtitle in the UI', async () => {
  const popup = await harness.openPopup();
  await expect(popup.locator('h1')).toHaveText('YouTube Magic Subtitle');
  await expect(popup).toHaveTitle('YouTube Magic Subtitle');
  await popup.close();

  const worker = harness.context.serviceWorkers()[0]!;
  const manifestName = await worker.evaluate(() => chrome.runtime.getManifest().name);
  expect(manifestName).toBe('YouTube Magic Subtitle');
});

test('a saved provider key stays visible as a mask and never enters the page', async () => {
  const worker = harness.context.serviceWorkers()[0]!;
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      'linguacaption.provider': {
        baseUrl: 'https://api.openai.com/v1',
        endpoint: 'https://api.openai.com/v1/chat/completions',
        origin: 'https://api.openai.com',
        apiKey: 'sk-e2e-secret-value',
        model: 'gpt-4o-mini',
        enabled: true,
        consent: true,
      },
    });
  });

  const options = await harness.openExtension('options');
  await options.getByRole('tab', { name: 'AI Provider' }).click();
  await expect(options.locator('#provider-key')).toHaveValue('********');
  await expect(options.locator('#provider-model')).toHaveValue('gpt-4o-mini');
  await expect(options.locator('#provider-status')).toHaveText('Configured');

  const html = await options.content();
  expect(html).not.toContain('sk-e2e-secret-value');
  expect(await options.evaluate(() => document.documentElement.outerHTML.includes('sk-e2e-secret-value'))).toBe(false);

  // Clearing the provider empties the masked field again.
  await options.close();
  await worker.evaluate(async () => chrome.storage.local.remove('linguacaption.provider'));
  const again = await harness.openExtension('options');
  await again.getByRole('tab', { name: 'AI Provider' }).click();
  await expect(again.locator('#provider-key')).toHaveValue('');
  await expect(again.locator('#provider-status')).toHaveText('Not configured');
  await again.close();
});

test('language pickers are searchable selects with Auto first', async () => {
  await harness.setSettings({ enabled: true, sourceLanguage: 'auto', targetLanguage: 'id' });
  const popup = await harness.openPopup();

  const source = popup.locator('#source');
  await expect(source).toHaveAttribute('role', 'combobox');
  await expect(source).toContainText('Auto (from the video)');

  await source.click();
  const options = popup.locator('.search-select__option');
  await expect(options.first()).toContainText('Auto');
  await popup.locator('#source-slot .search-select__search').fill('japan');
  await expect(popup.locator('#source-slot .search-select__option').first()).toContainText('Japanese');
  await popup.locator('#source-slot .search-select__option').first().click();
  await expect(source).toContainText('Japanese');

  const readSettings = () =>
    harness.context.serviceWorkers()[0]!.evaluate(async () => {
      const stored = (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'] as {
        sourceLanguage: string;
        targetLanguage: string;
      };
      return stored;
    });
  expect((await readSettings()).sourceLanguage).toBe('ja');

  const target = popup.locator('#target');
  await target.click();
  await popup.locator('#target-slot .search-select__search').fill('indones');
  await popup.locator('#target-slot .search-select__option').first().click();
  await expect(target).toContainText('Indonesian');
  expect((await readSettings()).targetLanguage).toBe('id');

  // Escape closes without changing the value.
  await target.click();
  await popup.keyboard.press('Escape');
  await expect(popup.locator('#target-slot .search-select__panel')).toBeHidden();
  await popup.close();

  const optionsPage = await harness.openExtension('options');
  await optionsPage.getByRole('tab', { name: 'Languages' }).click();
  await expect(optionsPage.locator('#source')).toContainText('Japanese');
  await expect(optionsPage.locator('#target')).toContainText('Indonesian');
  await optionsPage.close();
});

test('test connection reports running, failure and success states explicitly', async () => {
  const worker = harness.context.serviceWorkers()[0]!;
  const configure = (enabled: boolean) =>
    worker.evaluate(async (isEnabled) => {
      await chrome.storage.local.set({
        'linguacaption.provider': {
          baseUrl: 'https://api.openai.com/v1',
          endpoint: 'https://api.openai.com/v1/chat/completions',
          origin: 'https://api.openai.com',
          apiKey: 'sk-e2e-secret-value',
          model: 'gpt-4o-mini',
          enabled: isEnabled,
          consent: true,
        },
      });
    }, enabled);
  await configure(true);

  const options = await harness.openExtension('options');
  await options.getByRole('tab', { name: 'AI Provider' }).click();
  const result = options.locator('#provider-test-result');
  await expect(result).toHaveText('');

  // The optional origin permission is not granted in automation, so the failure
  // path must be explicit instead of silent.
  await options.locator('#provider-test').click();
  await expect(result).toHaveText(/Connection failed: Provider origin permission missing/u);
  await expect(result).toHaveAttribute('data-tone', 'error');
  await expect(options.locator('#provider-test')).toBeEnabled();
  await expect(options.locator('#provider-test')).toHaveText('Test connection');

  // Disabled provider: still testable, and the reason is still explicit.
  await configure(false);
  await options.reload();
  await options.getByRole('tab', { name: 'AI Provider' }).click();
  await options.locator('#provider-test').click();
  await expect(options.locator('#provider-test-result')).toContainText(/permission missing/iu);

  // An empty form is saved-first, so the failure names the field that is wrong.
  await worker.evaluate(async () => chrome.storage.local.remove('linguacaption.provider'));
  await options.reload();
  await options.getByRole('tab', { name: 'AI Provider' }).click();
  await options.locator('#provider-test').click();
  await expect(options.locator('#provider-test-result')).toContainText(/base URL/iu);
  await options.close();
  await worker.evaluate(async () => chrome.storage.local.remove('linguacaption.provider'));
});

test('vocabulary is a settings menu, and generic item actions are icon buttons', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id', highlightSaved: false });
  const watch = await harness.openWatch();
  await watch.locator('.lc-word', { hasText: 'requires' }).first().click();
  await watch.locator('.lc-popover button[data-tone="primary"]').click();
  await expect(watch.locator('.lc-popover-status')).toHaveText(/Saved|Already saved/u);
  await watch.close();

  // Popup button deep-links into settings with the Vocabulary menu active.
  const popup = await harness.openPopup();
  const [library] = await Promise.all([harness.context.waitForEvent('page'), popup.locator('#open-vocabulary').click()]);
  await library.waitForLoadState();
  expect(library.url()).toContain('#vocabulary');
  await expect(library.locator('#panel-vocabulary')).toBeVisible();
  await expect(library.getByRole('tab', { name: 'Vocabulary' })).toHaveAttribute('aria-selected', 'true');
  await popup.close();

  const entry = library.locator('.entry', { hasText: 'requires' }).first();
  const save = entry.getByRole('button', { name: 'Save meaning for requires' });
  const remove = entry.getByRole('button', { name: 'Delete requires' });
  await expect(save).toBeVisible();
  await expect(remove).toBeVisible();
  // Icon-only: no visible text, one icon, accessible name carried by aria-label.
  expect((await save.textContent())?.trim()).toBe('');
  expect(await save.locator('svg').count()).toBe(1);
  expect((await remove.textContent())?.trim()).toBe('');

  await entry.locator('input').fill('butuh');
  await save.click();
  await expect(library.locator('#status')).toHaveText('Meaning saved');
  await expect(entry.locator('.badge', { hasText: 'butuh' })).toBeVisible();
  await library.close();
});

test('settings show the version and a changelog entry for it', async () => {
  const options = await harness.openExtension('options');
  await expect(options.locator('#version')).toHaveText(/^v\d+\.\d+\.\d+$/u);

  await options.getByRole('tab', { name: 'Changelog' }).click();
  await expect(options.locator('#panel-changelog')).toBeVisible();
  await expect(options.locator('#changelog .changelog-entry').first()).toContainText('0.1.0');
  await expect(options.locator('#changelog .changelog-entry').first().locator('.badge')).toHaveText('Current');

  const manifestVersion = await harness.context.serviceWorkers()[0]!.evaluate(
    () => chrome.runtime.getManifest().version,
  );
  expect(manifestVersion).toMatch(/^\d+\.\d+\.\d+$/u);
  await options.close();

  const popup = await harness.openPopup();
  await expect(popup.locator('#version')).toHaveText(`v${manifestVersion}`);
  await popup.close();
});
