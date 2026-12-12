/**
 * Shadow-DOM overlay host mounted inside the player element so fullscreen
 * includes it. One host per player; safe remount and teardown.
 */
import styles from '@/src/ui/styles.css?inline';

const HOST_ATTR = 'data-linguacaption-overlay';

export class OverlayHost {
  private hostEl: HTMLDivElement | null = null;
  private shadowRoot: ShadowRoot | null = null;
  private mountedOn: HTMLElement | null = null;

  constructor(private readonly doc: Document = document) {}

  get host(): HTMLDivElement | null {
    return this.hostEl;
  }

  get root(): ShadowRoot | null {
    return this.shadowRoot;
  }

  get playerRoot(): HTMLElement | null {
    return this.mountedOn;
  }

  /** Mounts (or re-mounts) the overlay inside the given player element. */
  mount(playerRoot: HTMLElement): ShadowRoot {
    if (this.mountedOn === playerRoot && this.hostEl?.isConnected) return this.shadowRoot as ShadowRoot;
    this.destroy();

    const existing = playerRoot.querySelector<HTMLElement>(`:scope > [${HOST_ATTR}]`);
    existing?.remove();

    const host = this.doc.createElement('div');
    host.setAttribute(HOST_ATTR, '');
    host.style.position = 'absolute';
    host.style.inset = '0';
    host.style.pointerEvents = 'none';
    host.style.zIndex = '24';
    host.style.overflow = 'hidden';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = this.doc.createElement('style');
    style.textContent = styles;
    const overlay = this.doc.createElement('div');
    overlay.className = 'lc-overlay';
    overlay.setAttribute('part', 'overlay');
    const lines = this.doc.createElement('div');
    lines.className = 'lc-lines';
    lines.id = 'lc-lines';
    const status = this.doc.createElement('div');
    status.className = 'lc-status';
    status.id = 'lc-status';
    status.hidden = true;
    status.setAttribute('role', 'status');
    overlay.append(lines, status);
    shadow.append(style, overlay);

    playerRoot.append(host);
    this.hostEl = host;
    this.shadowRoot = shadow;
    this.mountedOn = playerRoot;
    return shadow;
  }

  /** Returns true when the mounted host is still inside the current player. */
  isAttachedTo(playerRoot: HTMLElement): boolean {
    return this.mountedOn === playerRoot && Boolean(this.hostEl?.isConnected);
  }

  destroy(): void {
    this.hostEl?.remove();
    this.hostEl = null;
    this.shadowRoot = null;
    this.mountedOn = null;
  }
}

export function findOverlayHosts(doc: Document): HTMLElement[] {
  return [...doc.querySelectorAll<HTMLElement>(`[${HOST_ATTR}]`)];
}

const POPOVER_HOST_ATTR = 'data-linguacaption-popover';

/**
 * A second, independent shadow host inside the player for the dictionary
 * popover, so it stays visible in fullscreen and while the caption overlay is
 * hidden (transcript layout).
 */
export class PopoverHost {
  private hostEl: HTMLDivElement | null = null;
  private shadowRoot: ShadowRoot | null = null;

  constructor(private readonly doc: Document = document) {}

  get root(): ShadowRoot | null {
    return this.shadowRoot;
  }

  mount(playerRoot: HTMLElement): ShadowRoot {
    this.destroy();
    const host = this.doc.createElement('div');
    host.setAttribute(POPOVER_HOST_ATTR, '');
    host.style.position = 'absolute';
    host.style.inset = '0';
    host.style.pointerEvents = 'none';
    host.style.zIndex = '26';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = this.doc.createElement('style');
    style.textContent = styles;
    shadow.append(style);

    playerRoot.append(host);
    this.hostEl = host;
    this.shadowRoot = shadow;
    return shadow;
  }

  destroy(): void {
    this.hostEl?.remove();
    this.hostEl = null;
    this.shadowRoot = null;
  }
}

export function findPopoverHosts(doc: Document): HTMLElement[] {
  return [...doc.querySelectorAll<HTMLElement>(`[${POPOVER_HOST_ATTR}]`)];
}
