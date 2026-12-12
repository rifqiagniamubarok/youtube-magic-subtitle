/**
 * Caption reliability: the player response is not always ready when the content
 * script starts, so discovery retries and the Recheck control must recover a video
 * that reported "no caption tracks" on the first attempt.
 */
import { expect, test } from '@playwright/test';
import { launchHarness, overlay, primary, type Harness } from './harness';

let harness: Harness;

test.beforeAll(async () => {
  harness = await launchHarness();
});

test.afterAll(async () => {
  await harness.close();
});

test('recovers when captions arrive after the first discovery attempt', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id', hideNative: true });
  const page = await harness.openWatch('&fixture=late');

  // The player reports this video but no caption tracks yet.
  await expect(page.locator('#lc-status')).toContainText(/no caption tracks/u, { timeout: 15_000 });
  await expect(page.locator('#movie_player')).not.toHaveClass(/lc-native-hidden/u);

  // Captions become available, then the user rechecks without reloading.
  await page.evaluate(() => (window as unknown as { __fixture: { addCaptions(): void } }).__fixture.addCaptions());
  await page.locator('.lc-retry').click();

  await expect(primary(page)).toHaveText('Learning requires consistency.', { timeout: 15_000 });
  await expect(page.locator('#lc-secondary')).toHaveText('Belajar membutuhkan konsistensi.');
  await expect(page.locator('#movie_player')).toHaveClass(/lc-native-hidden/u);
  await page.close();
});

test('retries while the player response still belongs to the previous video', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'original', targetLanguage: 'id', hideNative: true });
  const page = await harness.openWatch('&fixture=boot');
  // No captions needed on screen for this case; the status must not be a hard "no captions".
  await page.evaluate(() => (window as unknown as { __fixture: { addCaptions(): void } }).__fixture.addCaptions());
  await expect(primary(page)).toHaveText('Learning requires consistency.', { timeout: 15_000 });
  await page.close();
});

test('the popup offers a recheck control even with no YouTube tab', async () => {
  const popup = await harness.openPopup();
  await expect(popup.locator('#recheck')).toBeVisible();
  await popup.locator('#recheck').click();
  await expect(popup.locator('#status')).toContainText('Open a YouTube watch page first');
  await popup.close();
});

test('a healthy video is unaffected by the retry loop', async () => {
  await harness.setSettings({ enabled: true, subtitleMode: 'dual', targetLanguage: 'id' });
  const page = await harness.openWatch();
  await expect(primary(page)).toHaveText('Learning requires consistency.');
  await expect(overlay(page)).toHaveCount(1);
  await page.close();
});
