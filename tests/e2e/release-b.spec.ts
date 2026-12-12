/**
 * Release B automation: word click → popover → explicit save → library.
 * No AI provider configured: everything is local.
 */
import { expect, test } from '@playwright/test';
import { launchHarness, popover, primary, type Harness } from './harness';

let harness: Harness;

test.beforeAll(async () => {
  harness = await launchHarness();
});

test.afterAll(async () => {
  await harness.close();
});

async function word(page: import('@playwright/test').Page, text: string) {
  return page.locator(`.lc-word:has-text("${text}")`).first();
}

test('clicking a word opens a local popover with frozen context', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id', hideNative: true });
  const page = await harness.openWatch();
  await expect(primary(page)).toHaveText('Learning requires consistency.');

  await (await word(page, 'consistency')).click();
  await expect(popover(page)).toBeVisible();
  await expect(popover(page).locator('h3')).toHaveText('consistency');
  await expect(popover(page)).toContainText('Learning requires consistency.');
  await expect(popover(page)).toContainText('Belajar membutuhkan konsistensi.');
  await expect(popover(page)).toContainText('Type the meaning yourself.');
  await page.close();
});

test('saving a word persists it and the library shows the source timestamp', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await harness.openWatch();
  await (await word(page, 'consistency')).click();
  await popover(page).locator('#lc-popover-meaning').fill('konsistensi');
  await popover(page).locator('button[data-tone="primary"]').click();
  await expect(popover(page).locator('.lc-popover-status')).toHaveText('Saved to vocabulary');

  // Duplicate save is idempotent, not a second entry.
  await popover(page).getByRole('button', { name: 'Close' }).click();
  await (await word(page, 'consistency')).click();
  await popover(page).locator('button[data-tone="primary"]').click();
  await expect(popover(page).locator('.lc-popover-status')).toHaveText('Already saved');
  await page.close();

  const library = await harness.openExtension('vocabulary');
  await expect(library.locator('.entry h3').first()).toHaveText('consistency');
  await expect(library.locator('.entry').first()).toContainText('konsistensi');
  const link = library.locator('.entry a').first();
  await expect(link).toHaveAttribute('href', /^https:\/\/www\.youtube\.com\/watch\?v=aaaaaaaaaaa&t=\d+s$/u);
  await library.close();
});

test('saving without a meaning works offline', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  const page = await harness.openWatch();
  await (await word(page, 'Learning')).click();
  await popover(page).locator('button[data-tone="primary"]').click();
  await expect(popover(page).locator('.lc-popover-status')).toHaveText('Saved to vocabulary');
  await page.close();

  const library = await harness.openExtension('vocabulary');
  await library.locator('#search').fill('Learning');
  await expect(library.locator('.entry h3').first()).toHaveText('Learning');
  await library.close();
});

test('a phrase selection inside one cue opens the popover', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  const page = await harness.openWatch();
  const requires = await word(page, 'requires');
  const consistency = await word(page, 'consistency');
  const start = await requires.boundingBox();
  const end = await consistency.boundingBox();
  expect(start && end).toBeTruthy();
  if (!start || !end) return;

  await page.mouse.move(start.x + 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width - 2, end.y + end.height / 2, { steps: 8 });
  await page.mouse.up();

  await expect(popover(page)).toBeVisible();
  await expect(popover(page).locator('h3')).toHaveText('requires consistency');
  await page.close();
});

test('Escape closes the popover without saving', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  const page = await harness.openWatch();
  await (await word(page, 'requires')).click();
  await expect(popover(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popover(page)).toBeHidden();
  await page.close();
});

test('the word popup links to AI Provider setup when no provider is configured', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  const page = await harness.openWatch();
  await (await word(page, 'consistency')).click();

  const hint = popover(page).locator('.lc-popover-linkline');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('for automatic meaning');

  const [settings] = await Promise.all([
    harness.context.waitForEvent('page'),
    popover(page).getByRole('button', { name: 'Set up AI Provider' }).click(),
  ]);
  await settings.waitForLoadState();
  expect(settings.url()).toContain('#provider');
  await expect(settings.getByRole('tab', { name: 'AI Provider' })).toHaveAttribute('aria-selected', 'true');
  await settings.close();
  await page.close();
});

test('a word saved with an AI definition reopens pre-filled and skips the provider', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id' });
  // Seed the kind of definition an AI lookup stores (same shape the popover saves).
  // A service worker cannot message itself, so seeding runs from a settings page.
  const settings = await harness.openExtension('options');
  const seeded = await settings.evaluate(async () => {
    return chrome.runtime.sendMessage({
      type: 'vocab.save',
      requestId: 'seed-1',
      payload: {
        text: 'consistency',
        kind: 'word',
        sourceLanguage: 'en',
        targetLanguage: 'id',
        occurrence: {
          videoId: 'aaaaaaaaaaa',
          timestampMs: 0,
          originalContext: 'Learning requires consistency.',
          surfaceForm: 'consistency',
        },
        definition: {
          translation: 'konsistensi',
          provider: 'ai',
          explanation: 'Staying the same over time.',
          synonyms: ['steadiness'],
        },
      },
    });
  });
  expect((seeded as { ok: boolean }).ok).toBe(true);

  const page = await harness.openWatch();
  await (await word(page, 'consistency')).click();
  const input = popover(page).locator('#lc-popover-meaning');
  await expect(input).toHaveValue('konsistensi');
  await expect(popover(page).locator('.lc-popover-status')).toHaveText('Staying the same over time.');
  await expect(input).toHaveAttribute('readonly', '');

  // The stored explanation is what gets persisted again, no provider call needed.
  const stored = await settings.evaluate(async () => {
    return chrome.runtime.sendMessage({
      type: 'vocab.definition',
      requestId: 'read-1',
      payload: { text: 'consistency', kind: 'word', sourceLanguage: 'en', targetLanguage: 'id' },
    });
  });
  expect((stored as { data: { definition: { explanation: string } } }).data.definition.explanation).toBe(
    'Staying the same over time.',
  );
  await settings.close();
  await page.close();
});
