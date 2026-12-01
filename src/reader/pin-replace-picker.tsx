import { useLayoutEffect, useRef } from 'preact/hooks';
import { researchText } from './research/labels.js';
import { byId, readerLabel as label } from './ui.js';
import { closeDialog, DialogFooter, openDialog, unmountDialog } from './ui-kit/dialog.js';

interface PinReplaceItem {
  key: string;
  caption: string;
  image: string;
}

const OPT =
  'pin-replace-option flex items-center gap-3 w-full min-h-12 mobile:min-h-[52px] px-3 py-2 rounded-md text-desk-ink text-left';
const THUMB = 'w-12 h-9 flex-none object-contain p-1 bg-surface-sunken rounded-sm';
const CAPTION = 'flex-1 basis-0 min-w-0 text-sm font-medium [overflow-wrap:anywhere]';
const ACTION = 'flex-none text-xs font-semibold text-purple whitespace-nowrap';

function PinReplaceView(p: {
  items: readonly PinReplaceItem[];
  onSettle: (key?: string, closeDom?: boolean) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const queryBtns = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('.pin-replace-option') ?? []);

  useLayoutEffect(() => {
    (queryBtns()[0] ?? document.getElementById('closeDialog'))?.focus({ preventScroll: true });
    const dlg = document.getElementById('dialog');
    const onBackdrop = (e: MouseEvent) => {
      if (e.target === dlg) {
        p.onSettle();
      }
    };
    dlg?.addEventListener('click', onBackdrop);
    return () => {
      dlg?.removeEventListener('click', onBackdrop);
      p.onSettle(undefined, false);
    };
  }, [p.onSettle]);

  const onKeyDown = (e: KeyboardEvent) => {
    const btns = queryBtns();
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    const n = btns.length;
    if (i < 0 || !n) {
      return;
    }
    const next = { ArrowDown: (i + 1) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      btns[next].focus({ preventScroll: true });
    }
  };

  return (
    <>
      <div ref={listRef} class="flex flex-col gap-2" onKeyDown={onKeyDown}>
        {p.items.map(item => (
          <button
            key={item.key}
            type="button"
            class={OPT}
            data-pin-key={item.key}
            aria-label={label('Replace ', '替换 ') + item.caption}
            onClick={() => p.onSettle(item.key)}
          >
            <img class={THUMB} src={item.image} alt="" draggable={false} />
            <span class={CAPTION}>{item.caption}</span>
            <span class={ACTION}>{label('Replace', '替换')}</span>
          </button>
        ))}
      </div>
      <DialogFooter>
        <button type="button" class="btn" onClick={() => p.onSettle()}>
          {researchText.resourceCancel()}
        </button>
      </DialogFooter>
    </>
  );
}

export function openPinReplacePicker(
  items: readonly PinReplaceItem[],
  onPick: (key: string) => void
): () => void {
  const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dlg = document.getElementById('dialog') as HTMLDialogElement | null;
  let closed = false;

  const settle = (key?: string, closeDom = true) => {
    if (closed) {
      return;
    }
    closed = true;
    dlg?.classList.remove('pin-replace-dialog');
    if (closeDom) {
      unmountDialog();
      closeDialog();
    }
    if (key !== undefined) {
      onPick(key);
    } else if (closeDom || !dlg?.open) {
      const cap = document.getElementById('captureRegion');
      const fallback = cap && !cap.hidden && cap.offsetParent ? cap : byId('paperScroll');
      const ok = prior?.isConnected && !prior.closest('[hidden]') && prior !== document.body;
      (ok ? prior : fallback).focus({ preventScroll: true });
    }
  };

  dlg?.classList.add('pin-replace-dialog');
  openDialog(label('Replace a pinned figure', '替换一张已钉选图表'), () => (
    <PinReplaceView items={items} onSettle={settle} />
  ));
  return () => settle(undefined, true);
}
