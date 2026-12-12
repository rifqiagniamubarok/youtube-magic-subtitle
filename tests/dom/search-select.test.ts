/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { createSearchSelect } from '@/src/extension/search-select';
import { languageLabel, languageOptions, sourceLanguageOptions, targetLanguageOptions } from '@/src/utils/languages';

function mount() {
  document.body.innerHTML = '<label id="lang-label">Language</label><div id="slot"></div>';
  const changes: string[] = [];
  const select = createSearchSelect(document.getElementById('slot') as HTMLElement, {
    id: 'lang',
    labelledBy: 'lang-label',
    options: sourceLanguageOptions(),
    value: 'auto',
    searchPlaceholder: 'Search language',
    onChange: (value) => changes.push(value),
  });
  return { select, changes };
}

const trigger = () =>
  document.getElementById('lang') as HTMLButtonElement;
const panel = () => document.querySelector('.search-select__panel') as HTMLElement;
const searchInput = () => document.querySelector('.search-select__search') as HTMLInputElement;
const visibleOptions = () => [...document.querySelectorAll('.search-select__option')];

describe('language options', () => {
  it('names tags through Intl.DisplayNames and keeps the tag visible', () => {
    const options = languageOptions();
    expect(options.some((option) => option.value === 'id' && option.label === 'Indonesian (id)')).toBe(true);
    expect(options.some((option) => option.value === 'pt-BR' && option.label.includes('Brazil'))).toBe(true);
    expect(options).toEqual([...options].sort((a, b) => a.label.localeCompare(b.label, 'en')));
  });

  it('pins Auto first for the source language only', () => {
    expect(sourceLanguageOptions()[0]).toEqual({ value: 'auto', label: 'Auto (from the video)' });
    expect(targetLanguageOptions().some((option) => option.value === 'auto')).toBe(false);
  });

  it('resolves a label for display, falling back to the raw tag', () => {
    expect(languageLabel('ja')).toContain('Japanese');
    expect(languageLabel('auto')).toContain('Auto');
    expect(languageLabel('xx-unknown')).toBe('xx-unknown');
  });
});

describe('SearchSelect', () => {
  it('is a combobox with the current value, closed by default', () => {
    mount();
    expect(trigger().getAttribute('role')).toBe('combobox');
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(trigger().textContent).toContain('Auto (from the video)');
    expect(panel().hidden).toBe(true);
    expect(trigger().getAttribute('aria-labelledby')).toBe('lang-label lang-value');
  });

  it('opens with auto first and lists languages', () => {
    mount();
    trigger().click();
    expect(panel().hidden).toBe(false);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(visibleOptions()[0]?.textContent).toContain('Auto');
    expect(document.activeElement).toBe(searchInput());
  });

  it('filters by name and by tag, and selects with a click', () => {
    const { changes } = mount();
    trigger().click();
    searchInput().value = 'indo';
    searchInput().dispatchEvent(new Event('input', { bubbles: true }));
    const options = visibleOptions();
    expect(options[0]?.textContent).toContain('Indonesian');
    expect(options.length).toBeLessThan(5);

    (options[0] as HTMLElement).click();
    expect(changes).toEqual(['id']);
    expect(trigger().textContent).toContain('Indonesian (id)');
    expect(panel().hidden).toBe(true);
  });

  it('does not call onChange when the value is unchanged by opening', () => {
    const { changes } = mount();
    trigger().click();
    expect(changes).toEqual([]);
  });

  it('supports keyboard navigation and Enter', () => {
    const { changes } = mount();
    trigger().click();
    searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(changes).toHaveLength(1);
    expect(changes[0]).not.toBe('auto');
  });

  it('closes on Escape and returns focus to the trigger', () => {
    mount();
    trigger().click();
    searchInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panel().hidden).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it('closes when clicking outside', () => {
    mount();
    trigger().click();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(panel().hidden).toBe(true);
  });

  it('shows "No match" for an empty result and keeps the previous value', () => {
    mount();
    trigger().click();
    searchInput().value = 'zzzzzz';
    searchInput().dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('.search-select__empty')?.textContent).toBe('No match');
    expect(trigger().textContent).toContain('Auto');
  });

  it('updates from outside without firing onChange', () => {
    const { select, changes } = mount();
    select.setValue('ja');
    expect(trigger().textContent).toContain('Japanese');
    expect(select.currentValue).toBe('ja');
    expect(changes).toEqual([]);
  });

  it('renders an unknown stored value instead of blank', () => {
    document.body.innerHTML = '<div id="slot"></div>';
    const select = createSearchSelect(document.getElementById('slot') as HTMLElement, {
      id: 'lang',
      options: targetLanguageOptions(),
      value: 'xx-custom',
      onChange: () => undefined,
    });
    expect(select.element.textContent).toContain('xx-custom');
  });
});
