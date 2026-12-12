/**
 * Searchable select (combobox + listbox) for language choices.
 * Native <select> cannot be searched, and a plain text input lets typos silently
 * mismatched tracks. This keeps a closed set of values while staying filterable.
 */
import type { LanguageOption } from '@/src/utils/languages';

export interface SearchSelectConfig {
  id: string;
  options: LanguageOption[];
  value: string;
  onChange: (value: string) => void;
  /** id of the visible label element; keeps the button labelled without duplicating text. */
  labelledBy?: string;
  searchPlaceholder?: string;
}

const MAX_VISIBLE = 60;

export class SearchSelect {
  private readonly wrap: HTMLDivElement;
  private readonly trigger: HTMLButtonElement;
  private readonly valueEl: HTMLSpanElement;
  private readonly panel: HTMLDivElement;
  private readonly search: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private options: LanguageOption[];
  private value: string;
  private activeIndex = 0;
  private filtered: LanguageOption[] = [];
  private open = false;
  private readonly doc: Document;
  private readonly listId: string;

  constructor(
    private readonly slot: HTMLElement,
    private readonly config: SearchSelectConfig,
  ) {
    this.doc = slot.ownerDocument;
    this.options = config.options;
    this.value = config.value;
    this.listId = `${config.id}-listbox`;

    this.wrap = this.doc.createElement('div');
    this.wrap.className = 'search-select';

    this.trigger = this.doc.createElement('button');
    this.trigger.type = 'button';
    this.trigger.id = config.id;
    this.trigger.className = 'search-select__trigger';
    this.trigger.setAttribute('role', 'combobox');
    this.trigger.setAttribute('aria-haspopup', 'listbox');
    this.trigger.setAttribute('aria-expanded', 'false');
    this.trigger.setAttribute('aria-controls', this.listId);
    if (config.labelledBy) this.trigger.setAttribute('aria-labelledby', `${config.labelledBy} ${config.id}-value`);

    this.valueEl = this.doc.createElement('span');
    this.valueEl.className = 'search-select__value';
    this.valueEl.id = `${config.id}-value`;
    const caret = this.doc.createElement('span');
    caret.className = 'search-select__caret';
    caret.setAttribute('aria-hidden', 'true');
    this.trigger.append(this.valueEl, caret);

    this.panel = this.doc.createElement('div');
    this.panel.className = 'search-select__panel';
    this.panel.hidden = true;

    this.search = this.doc.createElement('input');
    this.search.type = 'search';
    this.search.className = 'search-select__search';
    this.search.placeholder = config.searchPlaceholder ?? 'Search';
    this.search.setAttribute('aria-label', config.searchPlaceholder ?? 'Search options');
    this.search.setAttribute('aria-controls', this.listId);
    this.search.setAttribute('autocomplete', 'off');

    this.list = this.doc.createElement('ul');
    this.list.className = 'search-select__list';
    this.list.id = this.listId;
    this.list.setAttribute('role', 'listbox');
    if (config.labelledBy) this.list.setAttribute('aria-labelledby', config.labelledBy);

    this.panel.append(this.search, this.list);
    this.wrap.append(this.trigger, this.panel);
    slot.append(this.wrap);

    this.bind();
    this.renderValue();
    this.renderList('');
  }

  get element(): HTMLElement {
    return this.wrap;
  }

  get currentValue(): string {
    return this.value;
  }

  setValue(value: string): void {
    this.value = value;
    this.renderValue();
    this.renderList(this.search.value);
    if (this.open) this.markActive(0);
  }

  setOptions(options: LanguageOption[]): void {
    this.options = options;
    this.renderList(this.search.value);
  }

  destroy(): void {
    this.close();
    this.wrap.remove();
  }

  private bind(): void {
    this.trigger.addEventListener('click', () => (this.open ? this.close() : this.openPanel()));
    this.trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        this.openPanel();
      }
    });
    this.search.addEventListener('input', () => {
      this.renderList(this.search.value);
      this.markActive(0);
    });
    this.search.addEventListener('keydown', (event) => this.onKey(event));
    this.list.addEventListener('click', (event) => {
      const option = (event.target as HTMLElement).closest('[role="option"]');
      if (!option) return;
      this.select(option.getAttribute('data-value') ?? '');
    });
    this.panel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.close();
      }
    });
    this.doc.addEventListener('mousedown', this.onDocumentDown, true);
  }

  private readonly onDocumentDown = (event: MouseEvent) => {
    if (!this.wrap.contains(event.target as Node)) this.close();
  };

  private onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.markActive(Math.min(this.activeIndex + 1, this.filtered.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.markActive(Math.max(this.activeIndex - 1, 0));
    } else if (event.key === 'Home') {
      event.preventDefault();
      this.markActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      this.markActive(this.filtered.length - 1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = this.filtered[this.activeIndex];
      if (option) this.select(option.value);
    } else if (event.key === 'Tab') {
      this.close();
    }
  }

  private openPanel(): void {
    if (this.open) return;
    this.open = true;
    this.panel.hidden = false;
    this.trigger.setAttribute('aria-expanded', 'true');
    this.search.value = '';
    this.renderList('');
    this.markActive(Math.max(0, this.filtered.findIndex((option) => option.value === this.value)));
    this.search.focus();
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.panel.hidden = true;
    this.trigger.setAttribute('aria-expanded', 'false');
    this.trigger.focus();
  }

  private select(value: string): void {
    this.value = value;
    this.renderValue();
    this.close();
    this.config.onChange(value);
  }

  private renderValue(): void {
    const option = this.options.find((candidate) => candidate.value === this.value);
    this.valueEl.textContent = option?.label ?? this.value;
  }

  private renderList(query: string): void {
    const needle = query.trim().toLowerCase();
    this.filtered = (
      needle === ''
        ? this.options
        : this.options.filter(
            (option) => option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
          )
    ).slice(0, MAX_VISIBLE);

    const fragment = this.doc.createDocumentFragment();
    this.filtered.forEach((option, index) => {
      const item = this.doc.createElement('li');
      item.className = 'search-select__option';
      item.setAttribute('role', 'option');
      item.setAttribute('data-value', option.value);
      item.setAttribute('aria-selected', String(option.value === this.value));
      item.id = `${this.listId}-${index}`;
      item.textContent = option.label;
      fragment.append(item);
    });

    if (this.filtered.length === 0) {
      const empty = this.doc.createElement('li');
      empty.className = 'search-select__empty';
      empty.textContent = 'No match';
      fragment.append(empty);
    }
    this.list.replaceChildren(fragment);
  }

  private markActive(index: number): void {
    if (this.filtered.length === 0) return;
    this.activeIndex = Math.max(0, Math.min(index, this.filtered.length - 1));
    for (let index = 0; index < this.filtered.length; index += 1) {
      const element = this.list.children[index] as HTMLElement | undefined;
      if (!element) continue;
      const active = index === this.activeIndex;
      element.dataset.active = String(active);
      element.classList.toggle('search-select__option--active', active);
    }
    this.search.setAttribute('aria-activedescendant', `${this.listId}-${this.activeIndex}`);
    const active = this.list.children[this.activeIndex] as HTMLElement | undefined;
    if (typeof active?.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
  }
}

export function createSearchSelect(slot: HTMLElement, config: SearchSelectConfig): SearchSelect {
  return new SearchSelect(slot, config);
}
