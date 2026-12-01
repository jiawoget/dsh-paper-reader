import type { Placement, ReferenceElement } from '@floating-ui/dom';
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_META as META,
  type AnnotationColor,
  type PaperAnnotation
} from '../shared/annotations.js';
import type { SourceRecord } from '../shared/types.js';
import { readTranslatedLocator } from '../shared/source-link.js';
import { api, byId, readerLabel as label, sourceUrl } from './ui.js';
import { positionFloating } from './ui-kit/floating.js';

export { ANNOTATION_COLORS };
export type AnnotationPoint = NonNullable<PaperAnnotation['point']>;
export interface AnnotationFilter {
  kind: PaperAnnotation['kind'] | 'all';
  color: AnnotationColor | 'all';
  query: string;
}
export interface AnnotationControls {
  showIndex(): void;
  locate(note: PaperAnnotation): Promise<void>;
  cite(note: PaperAnnotation, excerpt: string): Promise<void>;
  repaintPage(): void;
  trigger(id: string): HTMLElement | undefined;
  refresh(): Promise<void>;
}
export interface AnnotationEditorState {
  note: PaperAnnotation;
  inRail: boolean;
  saving: boolean;
  error: string;
  conflict?: PaperAnnotation;
  deletedConflict: boolean;
  confirmRemove: boolean;
  token: number;
  selection?: readonly [number, number];
}

export const MARK_PILL =
  'inline-flex items-center justify-center gap-[5px] bg-surface-sunken border border-solid border-transparent px-2 py-[5px] rounded-sm text-desk-ink [font:inherit] text-xs cursor-pointer aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] mobile:min-w-11 mobile:min-h-11';
export const DEFAULT_ANNOTATION_FILTER: AnnotationFilter = { kind: 'all', color: 'all', query: '' };
export const colorName = (c: AnnotationColor) => label(META[c].en, META[c].zh);
export const colorMeaning = (c: AnnotationColor) => label(META[c].meaningEn, META[c].meaningZh);
export const highlightName = (c: AnnotationColor) => colorName(c) + label(' highlight', '高亮');
export const highlightColorLabel = (c: AnnotationColor) => colorName(c) + ' · ' + colorMeaning(c);
export const highlightDotAriaLabel = (c: AnnotationColor) =>
  highlightName(c) + ' · ' + colorMeaning(c);
export const hasActiveMarksFilter = (f: AnnotationFilter) =>
  (f.kind !== 'pin' && f.color !== 'all') || f.query.trim().length > 0;
export const compareAnnotations = (a: PaperAnnotation, b: PaperAnnotation) =>
  a.page - b.page || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export function readPagePoint(anchor: string): AnnotationPoint | undefined {
  const m = /^point-(\d{1,7})-(\d{1,7})$/u.exec(anchor);
  return m && +m[1] <= 1e6 && +m[2] <= 1e6 ? { x: +m[1] / 1e6, y: +m[2] / 1e6 } : undefined;
}
export function visibleQuote(note: PaperAnnotation): string {
  const url = URL.parse(note.sourceUrl);
  return (url && readTranslatedLocator(url)?.text) || note.quote;
}
function figureAtPoint(sheet: HTMLElement, pt: AnnotationPoint): HTMLElement | undefined {
  const b = sheet.getBoundingClientRect();
  const x = b.left + pt.x * b.width;
  const y = b.top + pt.y * b.height;
  return [...sheet.querySelectorAll<HTMLElement>('.pdf-figure')].find(el => {
    const a = el.getBoundingClientRect();
    return x >= a.left && x <= a.right && y >= a.top && y <= a.bottom;
  });
}
export function chipLabel(note: PaperAnnotation, hasBook: boolean): string {
  const kind = note.kind === 'pin' ? 'Page note' : 'Highlight';
  let place = label('Page ' + note.page, '第 ' + note.page + ' 页');
  if (hasBook) {
    place = label('Section', '小节');
  } else if (note.docId.startsWith('web-')) {
    place = label('Article', '文章');
  }
  if (!note.label || note.label === kind || note.label === '页边笔记') {
    return place;
  }
  return note.label.startsWith(place + ' · ') ? note.label : place + ' · ' + note.label;
}
export function positionAnnotationPopover(
  trigger: HTMLElement,
  pop: HTMLElement,
  paper: HTMLElement,
  note: PaperAnnotation,
  isDead: () => boolean
): void {
  const p = paper.getBoundingClientRect();
  const sheet = trigger.closest<HTMLElement>('.pdf-sheet');
  let ref: ReferenceElement = trigger;
  let placement: Placement = 'right-start';
  if (sheet) {
    const b = sheet.getBoundingClientRect();
    const w = pop.offsetWidth || 292;
    const leftG = b.left - p.left >= w + 14;
    const rightG = p.right - b.right >= w + 14;
    if (leftG || rightG) {
      const t = trigger.getBoundingClientRect();
      placement =
        leftG && (!rightG || t.left < (b.left + b.right) / 2) ? 'left-start' : 'right-start';
      ref = {
        contextElement: trigger,
        getBoundingClientRect: () => {
          const sb = sheet.getBoundingClientRect();
          const tb = trigger.getBoundingClientRect();
          return new DOMRect(sb.left, tb.top, sb.width, Math.max(1, tb.height));
        }
      };
    } else if (note.point) {
      const fig = figureAtPoint(sheet, note.point);
      if (fig) {
        ref = fig;
        placement = 'bottom-start';
      }
    }
  }
  positionFloating(
    ref,
    pop,
    {
      placement,
      offset: 8,
      padding: 6,
      boundary: paper,
      crossAxis: true,
      maxHeight: Math.max(120, Math.floor(p.height - 8))
    },
    isDead
  );
}
export function filterAnnotations(
  items: readonly PaperAnnotation[],
  filter: AnnotationFilter,
  quoteOf: (note: PaperAnnotation) => string
): PaperAnnotation[] {
  const needle = filter.query.trim().toLowerCase();
  return items
    .filter(n => {
      if (filter.kind !== 'all' && n.kind !== filter.kind) {
        return false;
      }
      const colorMiss =
        filter.kind !== 'pin' &&
        filter.color !== 'all' &&
        (n.kind !== 'highlight' || n.color !== filter.color);
      if (colorMiss) {
        return false;
      }
      return (
        !needle ||
        [quoteOf(n), n.quote, n.text, n.label].some(s => s.toLowerCase().includes(needle))
      );
    })
    .sort(compareAnnotations);
}
export const newHighlightDraft = (
  source: SourceRecord,
  quote: string,
  color: AnnotationColor
): PaperAnnotation => ({
  ...source,
  id: crypto.randomUUID(),
  kind: 'highlight',
  color,
  quote,
  text: '',
  createdAt: '',
  updatedAt: ''
});
export function newPinDraft(
  doc: { id: string; title: string },
  page: number,
  point: AnnotationPoint
): PaperAnnotation {
  const anchor = 'point-' + Math.round(point.x * 1e6) + '-' + Math.round(point.y * 1e6);
  const sheet = byId('original').querySelector<HTMLElement>('.pdf-sheet');
  return {
    id: crypto.randomUUID(),
    docId: doc.id,
    title: doc.title,
    page,
    anchor,
    label: (sheet && figureAtPoint(sheet, point)?.ariaLabel) || 'Page note',
    sourceUrl: sourceUrl(doc.id, page, anchor),
    kind: 'pin',
    color: 'purple',
    quote: '',
    text: '',
    point,
    createdAt: '',
    updatedAt: ''
  };
}

const storageKey = (docId: string) => 'reader.annotation-drafts.' + docId;
function isStoredDraft(item: unknown, docId: string): item is PaperAnnotation {
  if (!item || typeof item !== 'object') {
    return false;
  }
  const c = item as Record<string, unknown>;
  const okKind =
    c.kind === 'highlight' ||
    (c.kind === 'pin' && typeof c.anchor === 'string' && Boolean(readPagePoint(c.anchor)));
  return (
    c.docId === docId &&
    typeof c.id === 'string' &&
    typeof c.text === 'string' &&
    typeof c.sourceUrl === 'string' &&
    ANNOTATION_COLORS.includes(c.color as AnnotationColor) &&
    okKind
  );
}
export function loadStoredDrafts(docId: string): Map<string, PaperAnnotation> {
  const out = new Map<string, PaperAnnotation>();
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(storageKey(docId)) || '[]');
    if (Array.isArray(data)) {
      for (const item of data) {
        if (isStoredDraft(item, docId)) {
          out.set(item.id, item);
        }
      }
    }
  } catch {}
  return out;
}
export function saveStoredDrafts(docId: string, drafts: Map<string, PaperAnnotation>): void {
  try {
    if (drafts.size) {
      sessionStorage.setItem(storageKey(docId), JSON.stringify([...drafts.values()]));
    } else {
      sessionStorage.removeItem(storageKey(docId));
    }
  } catch {}
}
export function reconcileDraftMap(
  drafts: Map<string, PaperAnnotation>,
  note: PaperAnnotation,
  saved: PaperAnnotation
): void {
  const d = drafts.get(note.id);
  if (!d || d.updatedAt !== note.updatedAt) {
    return;
  }
  if (d.text === note.text && d.color === note.color) {
    drafts.delete(note.id);
  } else {
    drafts.set(note.id, { ...d, createdAt: saved.createdAt, updatedAt: saved.updatedAt });
  }
}
export function reconcileOtherDocDraft(note: PaperAnnotation, saved: PaperAnnotation): void {
  const drafts = loadStoredDrafts(note.docId);
  reconcileDraftMap(drafts, note, saved);
  saveStoredDrafts(note.docId, drafts);
}
export async function saveAnnotationApi(note: PaperAnnotation): Promise<PaperAnnotation> {
  const { createdAt: _, updatedAt, ...input } = note;
  return (await api('annotation.save', { ...input, expectedUpdatedAt: updatedAt || undefined }))
    .annotation;
}
export async function deleteAnnotationApi(note: PaperAnnotation): Promise<void> {
  if (note.updatedAt) {
    await api('annotation.delete', {
      docId: note.docId,
      id: note.id,
      expectedUpdatedAt: note.updatedAt
    });
  }
}
export function restoreMarkFocus(
  inRail: boolean,
  id: string,
  root: HTMLElement | undefined,
  trigger: HTMLElement | undefined,
  prev: HTMLElement | undefined
): void {
  queueMicrotask(() => {
    const target = inRail
      ? root?.querySelector<HTMLElement>('[data-id="' + CSS.escape(id) + '"]')
      : trigger;
    (target ?? (prev?.isConnected ? prev : byId('paperScroll'))).focus({ preventScroll: true });
  });
}
