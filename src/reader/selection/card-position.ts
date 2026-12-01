import { computePosition, shift, type ReferenceElement } from '@floating-ui/dom';
import type { AnnotationColor } from '../../shared/annotations.js';
import type { SelectionHit } from '../../shared/types.js';
import { insertNotebookPassage } from '../notebook-loader.js';
import { notifySkinHighlight, notifySkinSelectionCard } from '../skin/host.js';
import { api, byId, readerLabel as label, toast, type ReaderPort } from '../ui.js';
import { counterpartTextOf, type ActiveSelection } from './card-preview.js';

const INSET = 8;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export const visiblePane = () =>
  byId(byId('reader').dataset.compactLanguage === 'translation' ? 'translated' : 'original');

function passageGutters() {
  const paper = byId('paperScroll').getBoundingClientRect();
  const vp = window.visualViewport;
  const left = Math.max(paper.left, vp?.offsetLeft ?? 0) + INSET;
  const top = Math.max(paper.top, vp?.offsetTop ?? 0) + INSET;
  const right = Math.min(paper.right, (vp?.offsetLeft ?? 0) + (vp?.width ?? innerWidth)) - INSET;
  const bottom = Math.min(paper.bottom, (vp?.offsetTop ?? 0) + (vp?.height ?? innerHeight)) - INSET;
  const original = byId('original').getBoundingClientRect();
  return {
    original,
    left,
    top,
    right,
    bottom,
    gutterLeft: original.left - left - INSET,
    gutterRight: right - original.right - INSET
  };
}

export function hasPassageGutter(): boolean {
  const { gutterLeft, gutterRight } = passageGutters();
  return Math.max(gutterLeft, gutterRight) >= 226;
}

function chooseGutterSide(
  current: string | undefined,
  gutterLeft: number,
  gutterRight: number,
  width: number,
  leading: boolean
): 'left' | 'right' {
  if (current === 'left' && gutterLeft >= 200) {
    return 'left';
  }
  if (current === 'right' && gutterRight >= 200) {
    return 'right';
  }
  return gutterLeft >= width && (leading || gutterRight < width) ? 'left' : 'right';
}

export function positionFloatingCard(
  card: HTMLElement,
  selection: DOMRect,
  isAlive: () => boolean
): void {
  const { original, left, top, right, bottom, gutterLeft, gutterRight } = passageGutters();
  const leading = selection.left < original.left + original.width / 2;
  const side = chooseGutterSide(
    card.dataset.gutter,
    gutterLeft,
    gutterRight,
    card.offsetWidth,
    leading
  );
  const useLeft = side === 'left';
  card.style.setProperty(
    '--window-max-width',
    `${Math.max(1, useLeft ? gutterLeft : gutterRight)}px`
  );
  card.style.setProperty('--window-max-height', `${Math.max(1, bottom - top)}px`);
  card.dataset.gutter = side;
  if (useLeft) {
    card.style.left = 'auto';
    card.style.right = `${Math.max(INSET, document.documentElement.clientWidth - (original.left - INSET))}px`;
  } else {
    card.style.right = 'auto';
    card.style.left = `${original.right + INSET}px`;
  }
  card.style.top = `${clamp(selection.top, top, bottom - card.offsetHeight)}px`;
  const anchor: ReferenceElement = {
    getBoundingClientRect: () =>
      new DOMRect(original.left, selection.top, original.width, selection.height)
  };
  const boundary = {
    x: left - INSET,
    y: top - INSET,
    width: right - left + INSET * 2,
    height: bottom - top + INSET * 2
  };
  void computePosition(anchor, card, {
    strategy: 'fixed',
    placement: useLeft ? 'left-start' : 'right-start',
    middleware: [shift({ padding: INSET, boundary })]
  }).then(({ y }) => {
    if (isAlive() && !card.dataset.docked && card.isConnected) {
      card.style.top = `${clamp(Math.round(y), top, Math.max(top, bottom - card.offsetHeight))}px`;
      notifySkinSelectionCard(true, card.getBoundingClientRect());
    }
  });
}

export function anchorRectFor(hit: SelectionHit, scroll: { x: number; y: number }): DOMRect {
  const pane = visiblePane();
  const native = Array.from(hit.segments?.at(-1)?.ranges.at(-1)?.getClientRects() ?? []).at(-1);
  if (native?.height && !pane.hidden) {
    return native;
  }
  const fallback = pane.querySelector(
    `.pdf-quote-mark, .web-reading-row[data-anchor="${CSS.escape(hit.id)}"]`
  );
  const paper = byId('paperScroll');
  return (
    fallback?.getBoundingClientRect() ??
    new DOMRect(
      hit.rect.x + scroll.x - paper.scrollLeft,
      hit.rect.y + scroll.y - paper.scrollTop,
      hit.rect.width,
      hit.rect.height
    )
  );
}

export function syncCardHostVisibility(visible: boolean): void {
  const dock = byId('selectionDock');
  byId('card').hidden = dock.hidden = !visible;
  if (!visible) {
    delete dock.dataset.floating;
  }
}

export function applyCardPlacement(
  docked: boolean,
  wasDocked: boolean,
  onDockedReveal: () => void
): boolean {
  const card = byId('card');
  const dock = byId('selectionDock');
  const changed =
    docked !== wasDocked ||
    (docked ? dock.dataset.floating === 'true' : dock.dataset.floating !== 'true');
  if (!changed) {
    return docked;
  }
  card.removeAttribute('style');
  if (docked) {
    card.dataset.docked = 'true';
    delete card.dataset.gutter;
    delete dock.dataset.floating;
    requestAnimationFrame(onDockedReveal);
  } else {
    delete card.dataset.docked;
    dock.dataset.floating = 'true';
  }
  return docked;
}

export function resetCardDom(clearNative: boolean): void {
  if (clearNative) {
    const sel = window.getSelection();
    const inPaper = (node: Node | null) =>
      (node instanceof Element ? node : node?.parentElement)?.closest('#original, #translated');
    if (sel && inPaper(sel.anchorNode) && inPaper(sel.focusNode)) {
      sel.removeAllRanges();
    }
  }
  const card = byId('card');
  card.removeAttribute('style');
  for (const k of ['docked', 'gutter', 'workspace', 'preview', 'selection'] as const) {
    delete card.dataset[k];
  }
  syncCardHostVisibility(false);
  notifySkinSelectionCard(false);
}

export function revealSelectionIn(
  pane: HTMLElement,
  hit: SelectionHit,
  isSame: () => boolean,
  onFit: () => void
): void {
  const opts = { block: 'nearest', inline: 'nearest', behavior: 'instant' } as const;
  const mark = Array.from(
    pane.querySelectorAll('.pdf-quote-mark, .reading-passage.is-selected, .pdf-anchor.is-active')
  ).find(n => n.getClientRects().length);
  mark?.scrollIntoView(opts);
  const row = pane.querySelector(`.web-reading-row[data-anchor="${CSS.escape(hit.id)}"]`);
  if (row) {
    // COMPAT: Web article rows resize after a pane becomes visible.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (isSame() && row.getClientRects().length) {
          row.scrollIntoView(opts);
          onFit();
        }
      })
    );
  }
  onFit();
}

export function bindCardTracking(
  card: HTMLElement,
  paper: HTMLElement,
  isDocked: () => boolean,
  onReveal: () => void,
  onFit: () => void
): AbortController {
  const ac = new AbortController();
  const { signal } = ac;
  const resize = new ResizeObserver(entries => {
    if (isDocked() && entries.some(e => e.target === paper)) {
      onReveal();
    } else {
      onFit();
    }
  });
  resize.observe(card);
  const main = card.querySelector('.selection-main');
  if (main) {
    resize.observe(main);
  }
  resize.observe(paper);
  paper.addEventListener('scroll', onFit, { signal, passive: true });
  window.addEventListener('resize', onFit, { signal });
  window.visualViewport?.addEventListener('resize', onFit, { signal });
  signal.addEventListener('abort', () => resize.disconnect(), { once: true });
  return ac;
}

export function captureDiscussionPosition(card: HTMLElement): () => void {
  const field = card.querySelector<HTMLTextAreaElement>('.chat-composer textarea');
  const start = field?.selectionStart ?? 0;
  const end = field?.selectionEnd ?? start;
  const top = card.querySelector('.selection-chat-log')?.scrollTop ?? 0;
  return () => {
    const input = card.querySelector<HTMLTextAreaElement>('.chat-composer textarea');
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(start, end);
    card.querySelector('.selection-chat-log')?.scrollTo({ top });
  };
}

export async function runHighlightAction(
  app: ReaderPort,
  active: ActiveSelection,
  color: AnnotationColor,
  isStillActive: () => boolean,
  onClose: () => void
): Promise<void> {
  const sel = document.getSelection();
  const hlRange = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : undefined;
  await app.saveHighlight!(active.item.source, active.item.original, color);
  if (hlRange) {
    notifySkinHighlight(hlRange, color ?? 'yellow');
  }
  if (isStillActive()) {
    onClose();
  }
}

export async function runSaveWordAction(app: ReaderPort, active: ActiveSelection): Promise<void> {
  const contextual = active.term && !active.item.exactPair;
  const meaning =
    active.chat.state.meanings?.[active.selKey + active.hit.side] ??
    (contextual ? '' : (counterpartTextOf(app, active.hit, active.item.original) ?? ''));
  await api('vocab.save', {
    ...active.item.source,
    text: active.item.selection,
    meaning,
    context: active.item.context
  });
  await app.refresh();
  toast(label('Saved to vocabulary.', '已添加到生词本。'));
}

export async function runRetranslateAction(
  app: ReaderPort,
  active: ActiveSelection,
  isStillActive: () => boolean,
  onUpdated: () => void
): Promise<void> {
  const parts = active.hit.segments ?? [];
  const ids = parts.length ? [...new Set(parts.map(p => p.id))] : [active.hit.id];
  await app.retranslateBlocks!(ids);
  for (const p of parts) {
    p.translated = undefined;
    p.exactPair = false;
  }
  if (isStillActive()) {
    onUpdated();
    app.view?.select(active.hit);
  }
}

export const runInsertLinkAction = (app: ReaderPort, active: ActiveSelection) =>
  insertNotebookPassage(app, active.item.source, active.item.selection);
