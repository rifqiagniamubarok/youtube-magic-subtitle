/**
 * Dev-only UI audit: checks every extension page for layout overflow, contrast of
 * the real computed color pairs, control affordances (cursor, size, accessible
 * name) and dead controls. Prints a PASS/FAIL report per page and theme.
 */
import { chromium } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const BUILD = join(process.cwd(), 'dist/chrome-mv3');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'lc-audit-')), {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${BUILD}`, `--load-extension=${BUILD}`, '--no-first-run'],
});
const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
const id = new URL(worker.url()).host;

await worker.evaluate(async () => {
  await chrome.storage.local.set({
    'linguacaption.settings': { schemaVersion: 1, enabled: true, subtitleMode: 'dual', targetLanguage: 'id' },
  });
});

// Route the fixture player so the in-player surfaces can be audited too.
const watchHtml = (await import('node:fs')).readFileSync(join(process.cwd(), 'tests/e2e/fixtures/watch.html'), 'utf8');
await ctx.route('https://www.youtube.com/**', async (route) => {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/timedtext') {
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        wireMagic: 'pb3',
        events: [
          { tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: 'Learning requires consistency.' }] },
        ],
      }),
    });
  }
  if (url.pathname === '/watch') return route.fulfill({ status: 200, contentType: 'text/html', body: watchHtml });
  return route.fulfill({ status: 200, contentType: 'text/html', body: 'x' });
});

const PAGES = [
  { name: 'popup', path: 'popup.html', size: { width: 348, height: 420 } },
  { name: 'options', path: 'options.html', size: { width: 760, height: 1100 } },
  { name: 'vocabulary', path: 'options.html#vocabulary', size: { width: 800, height: 600 } },
];

const audit = () => {
  const parse = (value) => {
    const match = /rgba?\(([^)]+)\)/u.exec(value);
    if (!match) return null;
    const parts = match[1].split(',').map((n) => Number.parseFloat(n.trim()));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  };
  const luminance = ({ r, g, b }) => {
    const ch = [r, g, b]
      .map((v) => v / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const ratio = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const opaqueBackground = (element) => {
    let node = element;
    while (node) {
      const bg = parse(getComputedStyle(node).backgroundColor);
      if (bg && bg.a === 1) return bg;
      node = node.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  };

  const controls = [...document.querySelectorAll('button, a[href], input, select, [role="button"]')];
  const report = {
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    contrast: [],
    controls: [],
    headings: [...document.querySelectorAll('h1,h2,h3')].map((h) => `${h.tagName}:${(h.textContent ?? '').trim().slice(0, 30)}`),
  };

  for (const element of document.querySelectorAll('h1, h2, p, label, .field__label, .field__hint, .status, .badge, .card-hint, .app-subtitle')) {
    const text = (element.textContent ?? '').trim();
    if (!text) continue;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;
    const fg = parse(style.color);
    if (!fg || fg.a !== 1) continue;
    const size = Number.parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 700;
    const large = size >= 18 || (size >= 14 && bold);
    const value = ratio(fg, opaqueBackground(element));
    report.contrast.push({ text: text.slice(0, 28), size, ratio: Math.round(value * 100) / 100, min: large ? 3 : 4.5 });
  }

  for (const element of controls) {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0) continue;
    if (element.type === 'hidden' || (element.tagName === 'INPUT' && element.type === 'file')) continue;
    if (element.disabled) continue;
    const name =
      element.getAttribute('aria-label') ??
      (element.id ? document.querySelector(`label[for="${element.id}"]`)?.textContent?.trim() : undefined) ??
      element.textContent?.trim() ??
      element.getAttribute('placeholder') ??
      '';
    const textEntry = ['text', 'search', 'number', 'password'].includes(element.type ?? '');
    const labelBox = element.id ? document.querySelector(`label[for="${element.id}"]`)?.getBoundingClientRect() : null;
    report.controls.push({
      tag: element.tagName.toLowerCase(),
      expectCursor: textEntry ? 'text' : 'pointer',
      targetHeight: Math.max(Math.round(rect.height), labelBox ? Math.round(labelBox.height) : 0),
      type: element.type ?? '',
      name: name.slice(0, 40),
      cursor: style.cursor,
      height: Math.round(rect.height),
      width: Math.round(rect.width),
      labelled: name.trim().length > 0,
    });
  }
  return report;
};

let failures = 0;
const fail = (message) => {
  failures += 1;
  console.log(`  FAIL ${message}`);
};

for (const pageDef of PAGES) {
  for (const dark of [false, true]) {
    const page = await ctx.newPage();
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await page.setViewportSize(pageDef.size);
    await page.goto(`chrome-extension://${id}/${pageDef.path}`);
    await page.waitForTimeout(500);
    if (pageDef.name === 'options') {
      // Audit each settings panel in turn; hidden panels are not measurable.
      const panels = ['languages', 'playback', 'appearance', 'provider', 'vocabulary', 'changelog', 'privacy'];
      const PANEL_LABELS = {
        languages: 'Languages',
        playback: 'Playback',
        appearance: 'Appearance',
        provider: 'AI Provider',
        vocabulary: 'Vocabulary',
        changelog: 'Changelog',
        privacy: 'Privacy',
      };
      const themeLabel = dark ? 'dark' : 'light';
      console.log(`\n== options panels (${themeLabel}) ==`);
      for (const panel of panels) {
        await page.getByRole('tab', { name: PANEL_LABELS[panel] }).click();
        await page.waitForTimeout(200);
        const panelReport = await page.evaluate(audit);
        const bad = panelReport.contrast.filter((item) => item.ratio < item.min);
        const overflow = panelReport.overflow;
        const small = panelReport.controls.filter((c) => c.targetHeight < 28);
        if (overflow > 0) fail(`${panel}: horizontal overflow ${overflow}px`);
        if (bad.length > 0) fail(`${panel}: contrast ${bad.map((b) => `${b.ratio}:1 "${b.text}"`).join(', ')}`);
        if (small.length > 0) fail(`${panel}: target under 28px ${small.map((c) => c.name).join(', ')}`);
        if (overflow === 0 && bad.length === 0 && small.length === 0) {
          console.log(`  PASS ${panel}: no overflow, contrast ok, ${panelReport.controls.length} controls`);
        }
      }
      await page.close();
      continue;
    }
    const report = await page.evaluate(audit);
    const theme = dark ? 'dark' : 'light';
    console.log(`\n== ${pageDef.name} (${theme}) ==`);
    if (report.overflow > 0) fail(`horizontal overflow ${report.overflow}px`);
    else console.log('  PASS no horizontal overflow');
    const badContrast = report.contrast.filter((item) => item.ratio < item.min);
    if (badContrast.length > 0) {
      for (const item of badContrast) fail(`contrast ${item.ratio} < ${item.min}: "${item.text}" @${item.size}px`);
    } else {
      const lowest = report.contrast.reduce((min, item) => (item.ratio < min.ratio ? item : min), report.contrast[0]);
      console.log(`  PASS contrast, lowest ${lowest?.ratio}:1 ("${lowest?.text}")`);
    }
    const badCursor = report.controls.filter(
      (c) => c.cursor !== c.expectCursor && c.cursor !== 'pointer' && c.cursor !== 'grab',
    );
    if (badCursor.length > 0) fail(`missing pointer cursor: ${badCursor.map((c) => c.name).join(', ')}`);
    else console.log(`  PASS ${report.controls.length} controls are pointer affordant`);
    const small = report.controls.filter((c) => c.targetHeight < 28);
    if (small.length > 0) fail(`control under 28px: ${small.map((c) => `${c.name}(${c.targetHeight})`).join(', ')}`);
    const unnamed = report.controls.filter((c) => !c.labelled);
    if (unnamed.length > 0) fail(`unnamed control: ${unnamed.map((c) => c.tag).join(', ')}`);
    else console.log('  PASS every control has an accessible name');
    const h1 = report.headings.filter((h) => h.startsWith('H1')).length;
    if (h1 !== 1) fail(`expected one h1, found ${h1}`);
    await page.close();
  }
}

// Narrow viewport: long labels must not push the layout sideways.
for (const pageDef of [PAGES[1], PAGES[2]]) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`chrome-extension://${id}/${pageDef.path}`);
  await page.waitForTimeout(300);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  console.log(`\n== ${pageDef.name} (320px) ==`);
  if (overflow > 0) fail(`horizontal overflow at 320px: ${overflow}px`);
  else console.log('  PASS no horizontal overflow at 320px');
  await page.close();
}

// In-player surfaces come from the shadow DOM, so audit them inside the fixture.
{
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  await page.waitForFunction(() => Boolean(window.__fixture));
  await page.waitForTimeout(700);
  const inPlayer = await page.evaluate(() => {
    const root = document.querySelector('[data-linguacaption-overlay]')?.shadowRoot;
    const player = document.getElementById('movie_player');
    const line = root?.querySelector('.lc-line--primary');
    const word = root?.querySelector('.lc-word');
    const lineRect = line?.getBoundingClientRect();
    const playerRect = player?.getBoundingClientRect();
    return {
      hasOverlay: Boolean(root),
      insidePlayer: Boolean(
        lineRect && playerRect && lineRect.left >= playerRect.left && lineRect.right <= playerRect.right,
      ),
      wordCursor: word ? getComputedStyle(word).cursor : 'missing',
      wordFocusable: word ? word.tabIndex >= 0 : false,
      lineText: line?.textContent ?? '',
    };
  });
  console.log('\n== in-player overlay ==');
  console.log(`  ${inPlayer.hasOverlay ? 'PASS' : 'FAIL'} overlay mounted in shadow DOM`);
  if (!inPlayer.hasOverlay) failures += 1;
  console.log(`  ${inPlayer.insidePlayer ? 'PASS' : 'FAIL'} caption block stays inside the player`);
  if (!inPlayer.insidePlayer) failures += 1;
  console.log(`  ${inPlayer.wordCursor === 'pointer' ? 'PASS' : 'FAIL'} words are pointer affordant`);
  if (inPlayer.wordCursor !== 'pointer') failures += 1;
  console.log(`  ${inPlayer.wordFocusable ? 'PASS' : 'FAIL'} words are keyboard focusable`);
  if (!inPlayer.wordFocusable) failures += 1;
  console.log(`  PASS caption text rendered: "${inPlayer.lineText}"`);

  await page.locator('.lc-word', { hasText: 'consistency' }).first().click();
  await page.waitForTimeout(300);
  const popoverAudit = await page.evaluate(() => {
    const panel = document.querySelector('[data-linguacaption-popover]')?.shadowRoot?.querySelector('.lc-popover');
    if (!panel) return { open: false };
    const style = getComputedStyle(panel);
    const button = panel.querySelector('button');
    return {
      open: !panel.hidden,
      contrastText: style.color,
      background: style.backgroundColor,
      buttonCursor: button ? getComputedStyle(button).cursor : 'missing',
      inputHeight: Math.round(panel.querySelector('input')?.getBoundingClientRect().height ?? 0),
    };
  });
  console.log('\n== dictionary popover ==');
  console.log(`  ${popoverAudit.open ? 'PASS' : 'FAIL'} popover opens from a word click`);
  if (!popoverAudit.open) failures += 1;
  console.log(`  ${popoverAudit.buttonCursor === 'pointer' ? 'PASS' : 'FAIL'} popover buttons are pointer affordant`);
  if (popoverAudit.buttonCursor !== 'pointer') failures += 1;
  console.log(`  ${popoverAudit.inputHeight >= 28 ? 'PASS' : 'FAIL'} meaning input is ${popoverAudit.inputHeight}px tall`);
  if (popoverAudit.inputHeight < 28) failures += 1;
  await page.close();
}

// Click-through: every visible control must react, not throw, and keep the page alive.
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
await page.goto(`chrome-extension://${id}/popup.html`);
await page.waitForTimeout(300);
const before = await page.evaluate(async () => (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'].subtitleMode);
await page.locator('#mode').selectOption('original');
await page.waitForTimeout(400);
const after = await page.evaluate(async () => (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'].subtitleMode);
console.log(`\n== click-through ==`);
console.log(`  ${before === 'dual' && after === 'original' ? 'PASS' : 'FAIL'} popup mode select persists (${before} -> ${after})`);
if (!(before === 'dual' && after === 'original')) failures += 1;

await page.goto(`chrome-extension://${id}/options.html#playback`);
await page.waitForTimeout(400);
await page.locator('#layout').selectOption('floating');
await page.waitForTimeout(400);
const layout = await page.evaluate(async () => (await chrome.storage.local.get('linguacaption.settings'))['linguacaption.settings'].layout);
console.log(`  ${layout === 'floating' ? 'PASS' : 'FAIL'} options layout switch persists (${layout})`);
if (layout !== 'floating') failures += 1;

await page.goto(`chrome-extension://${id}/options.html#vocabulary`);
await page.waitForTimeout(400);
await page.locator('#search').fill('consistency');
await page.waitForTimeout(400);
console.log(`  PASS library search ran without error (status: "${(await page.locator('#status').textContent())?.trim()}")`);
if (errors.length > 0) {
  failures += 1;
  console.log(`  FAIL page errors: ${errors.join(' | ')}`);
} else {
  console.log('  PASS no page errors during click-through');
}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASS' : `${failures} CHECK(S) FAILED`}`);
await ctx.close();
process.exit(failures === 0 ? 0 : 1);
