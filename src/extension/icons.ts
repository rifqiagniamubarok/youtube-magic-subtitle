/**
 * Inline icons for generic, repeated actions. Each icon is drawn by hand for the
 * action it represents (check = save, bin = delete), not pulled from an icon set,
 * and is always paired with an accessible name on the button.
 */

type IconName = 'check' | 'trash' | 'refresh' | 'close';

const PATHS: Record<IconName, string[]> = {
  check: ['M20 6 9 17l-5-5'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 14h10l1-14', 'M10 11v5', 'M14 11v5'],
  refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
  close: ['M18 6 6 18', 'M6 6l12 12'],
};

const SVG_NS = 'http://www.w3.org/2000/svg';

export function createIcon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of PATHS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

/** Icon-only button: the accessible name lives in aria-label and title. */
export function iconButton(name: IconName, label: string, tone: 'default' | 'danger' = 'default'): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `btn btn--icon${tone === 'danger' ? ' btn--icon-danger' : ''}`;
  button.setAttribute('aria-label', label);
  button.title = label;
  button.append(createIcon(name));
  return button;
}
