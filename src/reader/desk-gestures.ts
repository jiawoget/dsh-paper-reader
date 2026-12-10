import type { TranslationFocus } from './pdf/focus.js';
import type { ZoomSetting } from './pdf-controls.js';
import { byId, el, readerLabel as label } from './ui.js';

export type ReadingMode = 'source' | 'bilingual' | 'translation';
export type SidebarPosition = 'left' | 'right' | 'float';
export type HighlightDisplay = 'inline' | 'separate';
export interface DeskSettings {
  proportion?: number;
  originalScale?: number;
  translationScale?: number;
  previewHeight?: number;
  notebookWidth?: number;
  notebookDock?: SidebarPosition;
  highlightDisplay?: HighlightDisplay;
  notebookFloating?: boolean;
  notebookPosition?: { x: number; y: number };
  notebookOpen?: boolean;
  drawerOpen?: boolean;
  focus?: TranslationFocus;
  mode?: ReadingMode;
  zoom?: ZoomSetting;
}

const PREF_KEY = 'reader.desk.layout';

export function readDeskSettings(): DeskSettings {
  try {
    const val: unknown = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
    if (!val || typeof val !== 'object' || Array.isArray(val)) {
      return {};
    }
    const s = val as DeskSettings & { compactNotebookOpen?: boolean };
    if (typeof s.compactNotebookOpen === 'boolean') {
      s.notebookOpen ??= s.compactNotebookOpen;
      s.drawerOpen ??= s.compactNotebookOpen;
      delete s.compactNotebookOpen;
    }
    return s;
  } catch {
    return {};
  }
}

export const saveDeskSettings = (settings: DeskSettings): void =>
  localStorage.setItem(PREF_KEY, JSON.stringify(settings));

export const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));

export interface FloatBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export interface FloatController {
  place(x: number, y: number): { x: number; y: number };
  clamp(): { x: number; y: number };
}
interface FloatOptions {
  handle: HTMLElement;
  panel: HTMLElement;
  bounds: () => FloatBounds;
  enabled?: () => boolean;
  onMove?: (x: number, y: number) => void;
  onCommit?: (x: number, y: number) => void;
  onFocus?: () => void;
  signal?: AbortSignal;
}
interface SplitterOptions {
  grip: HTMLElement;
  root?: HTMLElement;
  reversed?: () => boolean;
  step?: number;
  onAdjust: (delta: number, reset: boolean) => void;
  onApply?: () => void;
  onCommit?: () => void;
  signal?: AbortSignal;
}

const ARROW_DELTAS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
};

export function syncSliderAria(
  node: HTMLElement,
  min: number,
  max: number,
  now: number,
  text?: string
): void {
  node.setAttribute('aria-valuemin', String(Math.round(min)));
  node.setAttribute('aria-valuemax', String(Math.round(max)));
  node.setAttribute('aria-valuenow', String(Math.round(now)));
  if (text !== undefined) {
    node.setAttribute('aria-valuetext', text);
  }
}

const FOCUSABLE =
  'button, input, textarea, select, a[href], summary, [tabindex], [contenteditable="true"]';

function handleSheetKeydown(
  event: KeyboardEvent,
  rail: HTMLElement,
  isSheet: boolean,
  onClose: () => void
): void {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return;
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    onClose();
    return;
  }
  if (event.key !== 'Tab' || !isSheet) {
    return;
  }
  const controls = [...rail.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    n => n.tabIndex >= 0 && !n.matches(':disabled') && n.getClientRects().length
  );
  const target = event.shiftKey ? controls.at(-1) : controls[0];
  const edge = event.shiftKey ? controls[0] : controls.at(-1);
  if (document.activeElement === edge) {
    event.preventDefault();
    target?.focus({ preventScroll: true });
  }
}

export function applyDrawerModal(root: HTMLElement, rail: HTMLElement, drawer: boolean): void {
  root.querySelector<HTMLElement>('.workspace')!.inert = drawer;
  byId('card').inert = drawer;
  byId('notebookBackdrop').hidden = !drawer;
  if (!drawer) {
    rail.removeAttribute('role');
    rail.removeAttribute('aria-modal');
    return;
  }
  const entering = !rail.hasAttribute('aria-modal');
  rail.setAttribute('role', 'dialog');
  rail.setAttribute('aria-modal', 'true');
  if (entering && !rail.contains(document.activeElement)) {
    byId('closeRail').focus({ preventScroll: true });
  }
}

export function bindPositionSelect<T extends string>(
  select: HTMLSelectElement,
  name: string,
  value: T,
  onChange: (next: T) => void,
  signal?: AbortSignal
): void {
  select.ariaLabel = select.title = name;
  for (const [id, caption] of [
    ['left', label('Dock left', '左侧停靠')],
    ['right', label('Dock right', '右侧停靠')],
    ['float', label('Float', '悬浮')]
  ] as const) {
    const option = el('option', '', caption);
    option.value = id;
    select.append(option);
  }
  select.value = value;
  select.addEventListener('change', () => onChange(select.value as T), { signal });
}

export function clampFloat(
  panel: HTMLElement,
  x: number,
  y: number,
  bounds: FloatBounds
): { x: number; y: number } {
  const maxX = Math.max(bounds.minX, bounds.maxX - panel.offsetWidth);
  const maxY = Math.max(bounds.minY, bounds.maxY - panel.offsetHeight);
  return {
    x: clamp(Number.isFinite(x) ? x : bounds.minX, bounds.minX, maxX),
    y: clamp(Number.isFinite(y) ? y : bounds.minY, bounds.minY, maxY)
  };
}

export function connectFloat(options: FloatOptions): FloatController {
  const { handle, panel, bounds, enabled, onMove, onCommit, onFocus, signal } = options;
  const listen = { signal };
  let held: { id: number; dx: number; dy: number } | undefined;
  const apply = (x: number, y: number) => {
    const pos = clampFloat(panel, x, y, bounds());
    if (onMove) {
      onMove(pos.x, pos.y);
    } else {
      panel.style.left = pos.x + 'px';
      panel.style.top = pos.y + 'px';
    }
    return pos;
  };
  handle.addEventListener(
    'pointerdown',
    e => {
      if (
        enabled?.() === false ||
        e.button !== 0 ||
        !e.isPrimary ||
        (e.target instanceof Element && e.target.closest('button, a, input, select, textarea'))
      ) {
        return;
      }
      onFocus?.();
      e.preventDefault();
      held = { id: e.pointerId, dx: e.clientX - panel.offsetLeft, dy: e.clientY - panel.offsetTop };
      handle.setPointerCapture(e.pointerId);
    },
    listen
  );
  handle.addEventListener(
    'pointermove',
    e => {
      if (held?.id === e.pointerId && enabled?.() !== false) {
        apply(e.clientX - held.dx, e.clientY - held.dy);
      }
    },
    listen
  );
  handle.addEventListener(
    'lostpointercapture',
    () => {
      if (held && enabled?.() !== false) {
        onCommit?.(panel.offsetLeft, panel.offsetTop);
      }
      held = undefined;
    },
    listen
  );
  handle.addEventListener(
    'keydown',
    e => {
      const dir = ARROW_DELTAS[e.key];
      if (
        !dir ||
        enabled?.() === false ||
        e.target !== handle ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      ) {
        return;
      }
      const step = e.shiftKey ? 60 : 20;
      onFocus?.();
      e.preventDefault();
      e.stopPropagation();
      const pos = apply(panel.offsetLeft + dir[0] * step, panel.offsetTop + dir[1] * step);
      onCommit?.(pos.x, pos.y);
    },
    listen
  );
  return { place: apply, clamp: () => apply(panel.offsetLeft, panel.offsetTop) };
}

function splitterStep(e: KeyboardEvent, horizontal: boolean, step: number): number {
  if (e.key === 'Home' || e.key === 'End') {
    return horizontal ? innerHeight : innerWidth;
  }
  return e.shiftKey ? step * 3 : step;
}

export function bindSplitter(options: SplitterOptions): void {
  const { grip, root, reversed, step = 20, onAdjust, onApply, onCommit, signal } = options;
  const listen = { signal };
  let pointer: number | undefined;
  let last = 0;
  const horizontal = () => grip.getAttribute('aria-orientation') === 'horizontal';
  const coord = (e: PointerEvent) => (horizontal() ? e.clientY : e.clientX);
  grip.addEventListener(
    'pointerdown',
    e => {
      if (e.button !== 0 || !e.isPrimary) {
        return;
      }
      e.preventDefault();
      grip.focus({ preventScroll: true });
      pointer = e.pointerId;
      last = coord(e);
      grip.setPointerCapture(pointer);
      root?.classList.add('is-resizing');
    },
    listen
  );
  grip.addEventListener(
    'pointermove',
    e => {
      if (pointer === e.pointerId) {
        onAdjust(coord(e) - last, false);
        last = coord(e);
        onApply?.();
      }
    },
    listen
  );
  grip.addEventListener(
    'lostpointercapture',
    () => {
      if (pointer !== undefined) {
        pointer = undefined;
        root?.classList.remove('is-resizing');
        onCommit?.();
      }
    },
    listen
  );
  grip.addEventListener(
    'keydown',
    e => {
      const [dec, inc] = horizontal() ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
      if (e.altKey || e.ctrlKey || e.metaKey || ![dec, inc, 'Home', 'End'].includes(e.key)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const dist = splitterStep(e, horizontal(), step);
      const neg = e.key === dec || e.key === (reversed?.() ? 'End' : 'Home');
      onAdjust(neg ? -dist : dist, false);
      onApply?.();
      onCommit?.();
    },
    listen
  );
  grip.addEventListener(
    'dblclick',
    () => {
      onAdjust(0, true);
      onApply?.();
      onCommit?.();
    },
    listen
  );
}

export function bindDeskControls<P extends string>(
  root: HTMLElement,
  opts: {
    settings: DeskSettings;
    getPose: () => string;
    getPosition: () => P;
    highlightDisplay: HighlightDisplay;
    limits: () => [number, number];
    onDock: (next: P) => void;
    onClose: () => void;
    onHighlightDisplay: () => void;
    onPlaceFloat: () => void;
    onApply: () => void;
    onCommit: () => void;
  }
): void {
  const { settings, onApply, onCommit } = opts;
  const paper = byId('paperScroll');
  const dock = byId('selectionDock');
  const previewGrip = byId('passageSplit');
  previewGrip.ariaLabel = previewGrip.title = label('Resize passage preview', '调整选段窗口高度');
  const maxP = () => Math.max(64, Math.floor(innerHeight * 0.65));
  new ResizeObserver(() =>
    root.style.setProperty('--paper-height', paper.clientHeight + 'px')
  ).observe(paper);
  new ResizeObserver(() => {
    opts.onPlaceFloat();
    syncSliderAria(previewGrip, 64, maxP(), dock.offsetHeight);
  }).observe(dock);
  const common = { root, onApply, onCommit };
  bindSplitter({
    ...common,
    grip: previewGrip,
    reversed: () => true,
    onAdjust: (d, r) =>
      (settings.previewHeight = r ? undefined : clamp(dock.offsetHeight - d, 64, maxP()))
  });
  bindSplitter({
    ...common,
    grip: byId('pageSplit'),
    onAdjust: (d, r) => {
      const total =
        paper.querySelector<HTMLElement>('.pages')!.clientWidth - byId('pageSplit').offsetWidth;
      const w = byId('original').getBoundingClientRect().width;
      const min = Math.min(0.43, Math.max(0.25, 200 / Math.max(total, 1)));
      settings.proportion = r ? undefined : clamp((w + d) / total, min, 1 - min);
    }
  });
  bindSplitter({
    ...common,
    grip: byId('notesSplit'),
    reversed: () => opts.getPose() === 'right',
    onAdjust: (d, r) => {
      const w = byId('rail').getBoundingClientRect().width;
      settings.notebookWidth = r
        ? undefined
        : clamp(w + (opts.getPose() === 'left' ? d : -d), ...opts.limits());
    }
  });
  const vp = window.visualViewport;
  if (vp) {
    const fit = () => {
      root.style.setProperty('--sheet-viewport-height', vp.height + 'px');
      root.style.setProperty(
        '--sheet-bottom',
        Math.max(0, root.clientHeight - vp.offsetTop - vp.height) + 'px'
      );
    };
    vp.addEventListener('resize', fit);
    vp.addEventListener('scroll', fit);
    fit();
  }
  byId('closeRail').addEventListener('click', opts.onClose);
  byId('notebookBackdrop').addEventListener('click', opts.onClose);
  const rail = byId('rail');
  rail.addEventListener('keydown', e =>
    handleSheetKeydown(e, rail, opts.getPose() === 'sheet', opts.onClose)
  );
  bindPositionSelect(
    byId<HTMLSelectElement>('notebookPose'),
    label('Sidebar position', '侧边栏位置'),
    opts.getPosition(),
    opts.onDock
  );
  const display = byId<HTMLSelectElement>('highlightDisplay');
  display.value = opts.highlightDisplay;
  display.addEventListener('change', () => {
    settings.highlightDisplay = display.value === 'separate' ? 'separate' : 'inline';
    onCommit();
    opts.onHighlightDisplay();
  });
}
