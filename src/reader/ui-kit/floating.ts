import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift,
  size,
  type Boundary,
  type Placement
} from '@floating-ui/dom';

export interface FloatingPopoverOptions {
  placement?: Placement;
  offset?: number;
  padding?: number;
  boundary?: Boundary;
  maxHeight?: number;
  maxWidth?: number;
  onDetached?: () => void;
  onDismiss?: (restoreFocus: boolean) => void;
}

export interface PopoverLifecycleOptions extends FloatingPopoverOptions {
  syncAriaExpanded?: boolean;
  onBeforeOpen?: () => void;
  onOpen?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
}

const capPx = (v: number, min: number, lim: number) =>
  `${Math.max(min, Math.min(lim, Math.floor(v)))}px`;

function positionOnce(
  anchor: Element,
  floating: HTMLElement,
  opts: FloatingPopoverOptions,
  isDead: () => boolean
): void {
  const rect = anchor.isConnected && floating.isConnected ? anchor.getBoundingClientRect() : null;
  if (!rect || (!rect.width && !rect.height)) {
    (opts.onDetached ?? (opts.onDismiss ? () => opts.onDismiss?.(false) : undefined))?.();
    return;
  }
  const det = { padding: opts.padding ?? 8, ...(opts.boundary ? { boundary: opts.boundary } : {}) };
  const mw = [offset(opts.offset ?? 6), flip(det), shift(det)];
  if (opts.maxHeight || opts.maxWidth) {
    mw.push(
      size({
        ...det,
        apply({ availableHeight: ah, availableWidth: aw, elements: { floating: el } }) {
          if (opts.maxHeight) {
            el.style.maxHeight = capPx(ah, 120, opts.maxHeight);
          }
          if (opts.maxWidth) {
            el.style.maxWidth = capPx(aw, 220, opts.maxWidth);
          }
        }
      })
    );
  }
  void computePosition(anchor, floating, {
    strategy: 'fixed',
    placement: opts.placement ?? 'bottom-start',
    middleware: mw
  }).then(({ x, y }) => {
    if (!isDead() && floating.isConnected) {
      floating.style.left = `${Math.round(x)}px`;
      floating.style.top = `${Math.round(y)}px`;
    }
  });
}

export function attachFloatingPopover(
  anchor: Element,
  floating: HTMLElement,
  opts: FloatingPopoverOptions = {}
): () => void {
  let dead = false;
  const ac = opts.onDismiss ? new AbortController() : undefined;
  const dismiss = opts.onDismiss;
  if (ac && dismiss) {
    const cap = { capture: true, signal: ac.signal };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        dismiss(true);
      }
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target;
      if (t instanceof Node && !floating.contains(t) && !anchor.contains(t)) {
        dismiss(false);
      }
    };
    document.addEventListener('keydown', onKey, cap);
    document.addEventListener('pointerdown', onDown, cap);
  }
  const stop = autoUpdate(anchor, floating, () => {
    if (!dead) {
      positionOnce(anchor, floating, opts, () => dead);
    }
  });
  return () => {
    dead = true;
    ac?.abort();
    stop();
  };
}

export function bindPopoverLifecycle(
  anchor: HTMLElement,
  popover: HTMLElement,
  opts: PopoverLifecycleOptions = {}
) {
  const ac = new AbortController();
  const { signal } = ac;
  const syncExpanded = opts.syncAriaExpanded ?? anchor.hasAttribute('aria-expanded');
  let stopFloat: (() => void) | undefined;
  const close = (restoreFocus = false): boolean => {
    if (!popover.matches(':popover-open')) {
      return false;
    }
    popover.hidePopover();
    if (restoreFocus && anchor.isConnected) {
      anchor.focus({ preventScroll: true });
    }
    return true;
  };
  const floatOpts: FloatingPopoverOptions = { ...opts, onDetached: () => close(false) };
  const reposition = (): void => {
    if (popover.matches(':popover-open')) {
      positionOnce(anchor, popover, floatOpts, () => signal.aborted);
    }
  };
  const listen = <K extends keyof HTMLElementEventMap>(
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void
  ) => popover.addEventListener(type, fn, { signal });

  listen('beforetoggle', e => {
    if (e.newState === 'open') {
      opts.onBeforeOpen?.();
      positionOnce(anchor, popover, { ...opts, onDetached: undefined }, () => signal.aborted);
    }
  });
  listen('toggle', () => {
    stopFloat?.();
    stopFloat = undefined;
    const open = popover.matches(':popover-open');
    if (syncExpanded) {
      anchor.setAttribute('aria-expanded', String(open));
    }
    if (open) {
      stopFloat = attachFloatingPopover(anchor, popover, floatOpts);
      opts.onOpen?.();
    }
  });
  listen('keydown', e => {
    if (e.key === 'Escape' && popover.matches(':popover-open')) {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else {
      opts.onKeyDown?.(e);
    }
  });
  return {
    reposition,
    close,
    dispose: () => {
      stopFloat?.();
      ac.abort();
    }
  };
}
