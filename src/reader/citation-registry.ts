import { signal } from '@preact/signals';
import type { RefObject } from 'preact';
import { citationGroups, type CitationGroup, type ReferencePaper } from './bibliography.js';
import {
  mountCitationPopover,
  type CitationActions,
  type CitationTarget as Target,
  type PopoverModel
} from './citation-preview-popover.js';
import { el, readerLabel as t } from './ui.js';

export type { CitationActions };
export type PlaneBox = { x: number; y: number; width: number; height: number };
type Link = { node: HTMLElement; box: PlaneBox };
type PdfTarget = { target: Target; textNode: Text; key: string };
type PlaneRec = { boxes: PlaneBox[]; links: readonly Link[]; targets: PdfTarget[]; raf: number };
type Scan = {
  prev: PdfTarget[];
  next: PdfTarget[];
  boxes: PlaneBox[];
  rect: DOMRect;
  scale: number;
};
type LineRect = { left: number; top: number; right: number; bottom: number };

const planes = new WeakMap<HTMLElement, PlaneRec>();
const anchors = new WeakMap<Element, Target>();
const popoverState = signal<PopoverModel | null>(null);
const popupRef: RefObject<HTMLDivElement | null> = { current: null };
let getPaper: (() => ReferencePaper | undefined) | undefined;
let pinned: Target | undefined;
let hovered: Target | undefined;
let focused: Target | undefined;
let down: { x: number; y: number } | undefined;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
let suppressFocusOpen = false;
let docEvents: AbortController | undefined;

const inPopup = (n: EventTarget | null) =>
  n instanceof Node && Boolean(popupRef.current?.contains(n));
const hitTrigger = (n: EventTarget | null) => (n instanceof Element ? anchors.get(n) : undefined);
const citeLabel = (g: CitationGroup) =>
  `${t(g.numbers.length === 1 ? 'Reference ' : 'References ', '参考文献 ')}${g.numbers.join(', ')}`;
const overlaps = (a: PlaneBox, b: PlaneBox) =>
  Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) &&
  Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
const planeRecord = (p: HTMLElement) =>
  planes.get(p) ?? planes.set(p, { boxes: [], links: [], targets: [], raf: 0 }).get(p)!;
function makeAnchor(node: HTMLElement, group: CitationGroup): Target {
  node.ariaLabel = citeLabel(group);
  const target: Target = { node, group };
  anchors.set(node, target);
  return target;
}

function reconcileCiteLinks(rec: PlaneRec): void {
  for (const { node, box } of rec.links) {
    const hit = rec.boxes.some(c => overlaps(box, c));
    node.tabIndex = hit ? -1 : 0;
    node.style.pointerEvents = hit ? 'none' : '';
    node.ariaHidden = hit ? 'true' : null;
  }
}
function sync(reposition = false): void {
  const target = [pinned, hovered, focused].find(x => x?.node.isConnected);
  const paper = getPaper?.();
  const prev = popoverState.value;
  if (target) {
    clearTimeout(closeTimer);
  }
  if (target === prev?.target && paper === prev?.paper) {
    if (reposition && prev) {
      popoverState.value = { ...prev };
    }
    return;
  }
  prev?.target.node.removeAttribute('aria-expanded');
  prev?.target.node.classList.remove('citation-active');
  target?.node.classList.toggle('citation-active', Boolean(paper));
  if (target && paper) {
    target.node.ariaExpanded = 'true';
  }
  popoverState.value = target && paper ? { target, paper } : null;
}
function dismiss(restoreFocus = false): void {
  clearTimeout(closeTimer);
  const prev = popoverState.value?.target;
  const wasInPopup = inPopup(document.activeElement);
  pinned = hovered = focused = undefined;
  sync();
  if (restoreFocus && prev?.node.isConnected && wasInPopup) {
    suppressFocusOpen = true;
    prev.node.focus({ preventScroll: true });
    suppressFocusOpen = false;
  }
}
function scheduleClose(): void {
  if (!pinned && !focused) {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      hovered = undefined;
      sync();
    }, 160);
  }
}
function mergeLineRect(lines: LineRect[], r: DOMRect): void {
  if (!r.width || !r.height) {
    return;
  }
  const right = r.left + r.width;
  const bottom = r.top + r.height;
  const line = lines.find(
    l =>
      Math.min(l.bottom, bottom) - Math.max(l.top, r.top) >
      Math.min(l.bottom - l.top, r.height) * 0.4
  );
  if (line) {
    line.left = Math.min(line.left, r.left);
    line.top = Math.min(line.top, r.top);
    line.right = Math.max(line.right, right);
    line.bottom = Math.max(line.bottom, bottom);
  } else {
    lines.push({ left: r.left, top: r.top, right, bottom });
  }
}
function groupLineRects(
  parts: readonly { node: Text; from: number; to: number }[],
  group: CitationGroup
): LineRect[] {
  const lines: LineRect[] = [];
  for (const part of parts) {
    const range = document.createRange();
    range.setStart(part.node, Math.max(0, group.from - part.from));
    range.setEnd(part.node, Math.min(part.node.length, group.to - part.from));
    const raw = range.getClientRects?.();
    for (const r of raw?.length ? raw : [range.getBoundingClientRect()]) {
      mergeLineRect(lines, r);
    }
  }
  return lines;
}
function scanPdfGroup(plane: HTMLElement, elements: readonly HTMLElement[], st: Scan): void {
  const parts: { node: Text; from: number; to: number }[] = [];
  let text = '';
  for (const { firstChild } of elements) {
    if (firstChild?.nodeType === 3) {
      const node = firstChild as Text;
      parts.push({ node, from: text.length, to: text.length + node.data.length });
      text += node.data;
    }
  }
  for (const group of citationGroups(text)) {
    const hitParts = parts.filter(p => p.to > group.from && p.from < group.to);
    const textNode = hitParts[0].node;
    const offset = Math.max(0, group.from - hitParts[0].from);
    groupLineRects(hitParts, group).forEach((line, idx) => {
      const key = `${offset}:${group.text}:${idx}`;
      let rec = st.prev.find(i => i.textNode === textNode && i.key === key);
      if (!rec) {
        const btn = Object.assign(el('button', 'pdf-citation-focus'), { type: 'button' });
        rec = { target: makeAnchor(btn, group), textNode, key };
        plane.append(btn);
      }
      const rw = line.right - line.left;
      const rh = line.bottom - line.top;
      const w = Math.max(rw, 24) / st.scale;
      const h = Math.max(rh, 24) / st.scale;
      const x = (line.left + rw / 2 - st.rect.left) / st.scale - w / 2;
      const y = (line.top + rh / 2 - st.rect.top) / st.scale - h / 2;
      rec.target.node.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;--cite-w:${rw / st.scale}px;--cite-h:${rh / st.scale}px`;
      st.next.push(rec);
      st.boxes.push({ x, y, width: w, height: h });
    });
  }
}
export function syncPdfPlane(plane: HTMLElement): void {
  const rec = planeRecord(plane);
  const rect = plane.getBoundingClientRect();
  const scale = plane.offsetWidth ? rect.width / plane.offsetWidth : 0;
  const st: Scan = { prev: rec.targets, next: [], boxes: [], rect, scale };
  if (scale && (!getPaper || getPaper())) {
    const native = plane.querySelectorAll<HTMLElement>('.pdf-native-text [data-block-id]');
    Map.groupBy(native, n => n.dataset.blockId!).forEach(list => scanPdfGroup(plane, list, st));
    plane
      .querySelectorAll<HTMLElement>('.pdf-translated-text:not([hidden])')
      .forEach(n => scanPdfGroup(plane, [n], st));
  }
  rec.targets.forEach(p => !st.next.includes(p) && p.target.node.remove());
  Object.assign(rec, { targets: st.next, boxes: st.boxes });
  reconcileCiteLinks(rec);
  sync(true);
}
export function registerPdfPlane(plane: HTMLElement, signal: AbortSignal): void {
  if (signal.aborted) {
    return;
  }
  const rec = planeRecord(plane);
  const onResize = () => {
    rec.raf ||= requestAnimationFrame(() => {
      rec.raf = 0;
      syncPdfPlane(plane);
    });
  };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : undefined;
  ro?.observe(plane.closest<HTMLElement>('.pdf-sheet') ?? plane);
  const cleanup = () => {
    ro?.disconnect();
    cancelAnimationFrame(rec.raf);
    rec.targets.forEach(i => i.target.node.remove());
    planes.delete(plane);
    sync();
  };
  signal.addEventListener('abort', cleanup, { once: true });
  syncPdfPlane(plane);
}
export function registerPdfCiteLinks(plane: HTMLElement, links: readonly Link[]): void {
  reconcileCiteLinks(Object.assign(planeRecord(plane), { links }));
}
export function enhanceCitationProse(root: Element): void {
  if (getPaper && !getPaper()) {
    return;
  }
  const skip = 'a,button,pre,code,math,.katex,.paper-citation,[contenteditable=true]';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const hits: { node: Text; groups: CitationGroup[] }[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const groups = !n.parentElement?.closest(skip) ? citationGroups((n as Text).data) : [];
    if (groups.length) {
      hits.push({ node: n as Text, groups });
    }
  }
  for (const { node, groups } of hits) {
    const frag = document.createDocumentFragment();
    let from = 0;
    for (const group of groups) {
      const mark = Object.assign(el('span', 'paper-citation', group.text), {
        tabIndex: 0,
        role: 'button'
      });
      frag.append(node.data.slice(from, group.from), makeAnchor(mark, group).node);
      from = group.to;
    }
    frag.append(node.data.slice(from));
    node.replaceWith(frag);
  }
}
function onKeydown(e: KeyboardEvent): void {
  const active = popoverState.value?.target;
  if (e.key === 'Escape' && active && !e.isComposing) {
    e.preventDefault();
    e.stopImmediatePropagation();
    dismiss(true);
    return;
  }
  const hit = hitTrigger(e.target);
  if ((e.key === 'Enter' || e.key === ' ') && hit) {
    e.preventDefault();
    pinned = focused = hit;
    sync();
    return;
  }
  if (e.key === 'Tab' && active && popupRef.current && !popupRef.current.hidden) {
    const btn = popupRef.current.querySelector<HTMLButtonElement>('button:not(:disabled)');
    if (!e.shiftKey && e.target === active.node && btn) {
      e.preventDefault();
      btn.focus();
    } else if (e.shiftKey && e.target === btn) {
      e.preventDefault();
      active.node.focus({ preventScroll: true });
    }
  }
}
export function installCitationRegistry(
  currentPaper: () => ReferencePaper | undefined,
  actions?: CitationActions
): void {
  docEvents?.abort();
  getPaper = currentPaper;
  docEvents = new AbortController();
  const { signal } = docEvents;
  const unmount = mountCitationPopover({
    state: popoverState,
    popupRef,
    actions,
    onDismiss: () => dismiss(),
    onHover: inside => (inside ? clearTimeout(closeTimer) : scheduleClose())
  });
  signal.addEventListener('abort', unmount, { once: true });
  const add = <K extends keyof DocumentEventMap>(
    type: K,
    fn: (e: DocumentEventMap[K]) => void,
    capture = false
  ) => document.addEventListener(type, fn, { capture, signal });
  add('pointerover', e => {
    const hit = e.buttons ? undefined : hitTrigger(e.target);
    if (hit) {
      hovered = hit;
      sync();
    }
  });
  add('pointerout', e => {
    if (hovered && !inPopup(e.relatedTarget) && hitTrigger(e.relatedTarget) !== hovered) {
      scheduleClose();
    }
  });
  add('pointerdown', e => {
    const hit = hitTrigger(e.target);
    down = hit ? { x: e.clientX, y: e.clientY } : undefined;
    if (popoverState.value && !inPopup(e.target) && !hit) {
      dismiss();
    }
  });
  add('click', e => {
    const moved = e.detail > 0 && down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
    down = undefined;
    const hit = !moved && (getSelection()?.isCollapsed ?? true) ? hitTrigger(e.target) : undefined;
    if (hit) {
      e.stopPropagation();
      pinned = pinned === hit ? undefined : hit;
      sync();
    }
  });
  add('focusin', e => {
    if (suppressFocusOpen || inPopup(e.target)) {
      clearTimeout(closeTimer);
    } else {
      focused = hitTrigger(e.target);
      hovered = focused ? undefined : hovered;
      sync();
    }
  });
  add('focusout', e => {
    if (!inPopup(e.relatedTarget) && (focused?.node === e.target || inPopup(e.target))) {
      focused = undefined;
      sync();
    }
  });
  add('keydown', onKeydown, true);
  const onScroll = (e: Event) => {
    if (!inPopup(e.target)) {
      hovered = pinned || focused ? hovered : undefined;
      sync(true);
    }
  };
  add('scroll', onScroll, true);
}
