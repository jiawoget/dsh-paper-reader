import type { VirtualElement } from '@floating-ui/dom';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RegionIntent } from '../shared/types.js';
import { activateAfterTouchDrag, message, readerLabel as label, toast } from './ui.js';
import {
  attachFloatingPopover,
  positionFloating,
  type FloatingPopoverOptions
} from './ui-kit/floating.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

const PIN_D = 'm8 4 8 0-1 6 3 3v1H6v-1l3-3zM12 14v7';
const SAVE_D = 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5';
const BTN = 'btn min-h-8 min-w-6 px-2.5 mobile:min-h-11 mobile:min-w-11';
const ROW = 'flex flex-wrap items-center gap-1';
type Spec = readonly [intent: RegionIntent, text: string, primary?: boolean, icon?: string];

interface RegionActionsOptions {
  outer: HTMLElement;
  getRect: () => DOMRect | null;
  canFollow: boolean;
  onAction: (intent: RegionIntent) => Promise<void>;
  onCancel: () => void;
}

function RegionCaptureActions(
  p: RegionActionsOptions & { repositionRef: { current: (() => void) | null } }
) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const [busy, setBusy] = useState(false);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) {
      return;
    }
    for (const b of bar.querySelectorAll<HTMLButtonElement>('button')) {
      activateAfterTouchDrag(b);
    }
    const anchor: VirtualElement = {
      contextElement: p.outer,
      getBoundingClientRect: () => p.getRect() ?? new DOMRect()
    };
    const opts: FloatingPopoverOptions = {
      placement: 'bottom-end',
      offset: 6,
      padding: 6,
      crossAxis: true,
      boundary: () => {
        const frame = p.outer.closest('#paperScroll')?.getBoundingClientRect();
        const top = Math.max(0, frame?.top ?? 0);
        const bottom = Math.min(window.innerHeight, frame?.bottom ?? window.innerHeight);
        return { x: 0, y: top, width: window.innerWidth, height: Math.max(0, bottom - top) };
      }
    };
    const stop = attachFloatingPopover(anchor, bar, opts);
    p.repositionRef.current = () => positionFloating(anchor, bar, opts);
    primaryRef.current?.focus({ preventScroll: true });
    return () => {
      p.repositionRef.current = null;
      stop();
    };
  }, [p.outer, p.getRect, p.repositionRef]);

  const run = (intent: RegionIntent) => async () => {
    setBusy(true);
    try {
      await p.onAction(intent);
    } catch (error) {
      toast(message(error));
    } finally {
      setBusy(false);
    }
  };

  const askText = p.canFollow ? label('Ask separately', '单独提问') : label('Ask', '提问');
  const primary: Spec[] = [
    ...(p.canFollow
      ? [['continue', label('Ask in this discussion', '接着问'), true] as const]
      : []),
    ['explain', label('Explain', '解释')],
    ['ask', askText, !p.canFollow],
    ['note', label('Write note', '记笔记')]
  ];
  const tools: Spec[] = [
    ['pin', label('Pin', '钉选'), false, PIN_D],
    ['copy', label('Copy PNG', '复制 PNG')],
    ['save', label('Save PNG', '保存 PNG'), false, SAVE_D]
  ];
  const btn = ([intent, text, isPrimary, glyph]: Spec) => (
    <button
      key={intent}
      ref={isPrimary ? primaryRef : undefined}
      type="button"
      class={isPrimary ? `${BTN} primary` : BTN}
      disabled={busy}
      onClick={run(intent)}
    >
      {glyph && <SvgIcon d={glyph} size={14} />}
      {text}
    </button>
  );

  return (
    <div
      ref={barRef}
      role="group"
      aria-label={label('Screenshot actions', '截图操作')}
      class="pdf-capture-actions fixed z-50 flex flex-col max-w-[calc(100vw-16px)] gap-1 p-[5px] text-desk-ink"
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          p.onCancel();
        }
      }}
    >
      <div class={ROW}>{primary.map(btn)}</div>
      <div class={`${ROW} pt-1 border-0 border-t border-line`}>
        {tools.map(btn)}
        <button type="button" class={BTN} disabled={busy} onClick={p.onCancel}>
          {label('Cancel', '取消')}
        </button>
      </div>
    </div>
  );
}

export function mountRegionCaptureActions(opts: RegionActionsOptions) {
  const host = Object.assign(document.createElement('div'), { className: 'contents' });
  const repositionRef: { current: (() => void) | null } = { current: null };
  document.body.append(host);
  const unmount = mountIsland(
    host,
    <RegionCaptureActions {...opts} repositionRef={repositionRef} />
  );
  return {
    reposition: () => repositionRef.current?.(),
    unmount: () => {
      repositionRef.current = null;
      unmount();
      host.remove();
    }
  };
}
