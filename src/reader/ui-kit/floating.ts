import { autoUpdate, computePosition, flip, offset, shift, type Placement } from '@floating-ui/dom';

export interface FloatingPopoverOptions {
  placement?: Placement;
  offset?: number;
  padding?: number;
  onDetached?: () => void;
}

export interface PopoverLifecycleOptions extends FloatingPopoverOptions {
  syncAriaExpanded?: boolean;
  onBeforeOpen?: () => void;
  onOpen?: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
}

function positionOnce(
  anchor: Element,
  floating: HTMLElement,
  opts: FloatingPopoverOptions,
  isDead: () => boolean
): void {
  const rect = anchor.isConnected && floating.isConnected ? anchor.getBoundingClientRect() : null;
  if (!rect || (!rect.width && !rect.height)) {
    opts.onDetached?.();
    return;
  }
  const pad = opts.padding ?? 8;
  void computePosition(anchor, floating, {
    strategy: 'fixed',
    placement: opts.placement ?? 'bottom-start',
    middleware: [offset(opts.offset ?? 6), flip({ padding: pad }), shift({ padding: pad })]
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
  const stop = autoUpdate(anchor, floating, () => {
    if (!dead) {
      positionOnce(anchor, floating, opts, () => dead);
    }
  });
  return () => {
    dead = true;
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
