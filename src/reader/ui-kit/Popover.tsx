import type { Placement } from '@floating-ui/dom';
import type { ComponentChildren, HTMLAttributes } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { readerLabel } from '../ui.js';
import { attachFloatingPopover, type FloatingPopoverOptions } from './floating.js';
import { SvgIcon } from './icon.js';
import { mountIsland } from './mount.js';

export interface PopoverProps extends Omit<FloatingPopoverOptions, 'onDetached'> {
  id?: string;
  open: boolean;
  anchor: Element | null;
  onClose: (restoreFocus: boolean) => void;
  role?: HTMLAttributes<HTMLDivElement>['role'];
  ariaLabel?: string;
  className?: string;
  onKeyDown?: (event: KeyboardEvent) => void;
  children: ComponentChildren;
}

const BASE_POPOVER =
  'fixed inset-auto m-0 bg-surface-popover text-desk-ink rounded-md shadow-popover [border:var(--popover-border)]';
const INFO_BTN =
  'icon-btn ui-info-btn inline-flex items-center justify-center flex-none min-w-6 h-6 rounded-pill text-muted hover:text-purple hover:bg-lavender focus-visible:text-purple focus-visible:bg-lavender mobile:min-w-11 mobile:min-h-11';
const INFO_TIP =
  'ui-info-tooltip fixed inset-auto m-0 w-max max-w-[min(320px,calc(100vw-32px))] px-3 py-2 rounded-md bg-surface-popover text-desk-ink shadow-popover [border:var(--popover-border)] whitespace-normal text-start pointer-events-none';
const INFO_D = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v5M12 8h.01';

function useTopLayer(anchor: Element | null, open: boolean, opts: FloatingPopoverOptions) {
  const ref = useRef<HTMLDivElement | null>(null);
  const detachedRef = useRef(opts.onDetached);
  detachedRef.current = opts.onDetached;
  const { placement, offset, padding } = opts;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!open || !anchor || !node?.isConnected) {
      return;
    }
    if (!node.matches(':popover-open')) {
      node.showPopover();
    }
    const onDetached = () => detachedRef.current?.();
    const stop = attachFloatingPopover(anchor, node, { placement, offset, padding, onDetached });
    return () => {
      stop();
      if (node.matches(':popover-open')) {
        node.hidePopover();
      }
    };
  }, [open, anchor, placement, offset, padding]);
  return ref;
}

export function Popover(p: PopoverProps) {
  const meta = useRef({ open: p.open, onClose: p.onClose });
  meta.current = { open: p.open, onClose: p.onClose };
  const ref = useTopLayer(p.anchor, p.open, {
    ...p,
    onDetached: () => meta.current.onClose(false)
  });
  useEffect(() => {
    const node = ref.current;
    const onToggle = () => {
      if (meta.current.open && !node?.matches(':popover-open')) {
        meta.current.onClose(false);
      }
    };
    node?.addEventListener('toggle', onToggle);
    return () => node?.removeEventListener('toggle', onToggle);
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') {
      p.onKeyDown?.(e);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    meta.current.open = false;
    if (ref.current?.matches(':popover-open')) {
      ref.current.hidePopover();
    }
    meta.current.onClose(true);
  };
  const cls = p.className ? `${BASE_POPOVER} ${p.className}` : BASE_POPOVER;
  return (
    <div
      ref={ref}
      id={p.id}
      popover="auto"
      tabIndex={-1}
      role={p.role}
      aria-label={p.ariaLabel}
      class={cls}
      onKeyDown={onKeyDown}
    >
      {p.open ? p.children : null}
    </div>
  );
}

type TipMode = 'closed' | 'hover' | 'focus' | 'pinned' | 'dismissed';

export function InfoTip(p: { text: string; label?: string; placement?: Placement }) {
  const tipId = useId();
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [mode, setMode] = useState<TipMode>('closed');
  const visible = mode !== 'closed' && mode !== 'dismissed';
  const tipRef = useTopLayer(btnRef.current, visible, {
    placement: p.placement,
    offset: 8,
    padding: 12,
    onDetached: () => setMode('closed')
  });
  useEffect(() => {
    if (!visible) {
      return;
    }
    const ac = new AbortController();
    const { signal } = ac;
    const onDown = (e: PointerEvent) => {
      if (!(e.target instanceof Node && btnRef.current?.contains(e.target))) {
        setMode('closed');
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (mode === 'pinned') {
          btnRef.current?.focus({ preventScroll: true });
        }
        setMode('dismissed');
      }
    };
    document.addEventListener('pointerdown', onDown, { signal });
    document.addEventListener('keydown', onKey, { capture: true, signal });
    return () => ac.abort();
  }, [visible, mode]);
  const keep = (next: TipMode) => setMode(m => (m === 'pinned' ? 'pinned' : next));
  const togglePin = (e: MouseEvent) => {
    e.stopPropagation();
    setMode(m => (m === 'pinned' ? 'dismissed' : 'pinned'));
  };
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        class={INFO_BTN}
        aria-label={`${p.label || readerLabel('Info', '说明')}: ${p.text}`}
        aria-expanded={mode === 'pinned' ? 'true' : 'false'}
        aria-describedby={visible ? tipId : undefined}
        onPointerEnter={() => keep('hover')}
        onPointerLeave={() => keep('closed')}
        onFocus={() => btnRef.current?.matches(':focus-visible') && keep('focus')}
        onBlur={() => keep('closed')}
        onClick={togglePin}
      >
        <SvgIcon d={INFO_D} size={20} />
      </button>
      <div ref={tipRef} id={tipId} role="tooltip" popover="manual" class={INFO_TIP}>
        {p.text}
      </div>
    </>
  );
}

export function mountInfoTip(text: string, label?: string): HTMLElement {
  const host = Object.assign(document.createElement('span'), { className: 'contents' });
  mountIsland(host, <InfoTip text={text} label={label} />);
  return host;
}
