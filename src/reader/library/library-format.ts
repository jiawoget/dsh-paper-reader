import { useState } from 'preact/hooks';
import { formatCompactAuthors, formatFullAuthors } from '../../shared/citation-authors.js';
import { openStaxLocation } from '../../shared/openstax.js';
import type { DocDeleteCounts, DocStatus, DocumentInfo } from '../../shared/types.js';
import { localBookPlace } from '../book-position.js';
import { formatReadingProgress } from '../library-url-state.js';
import { researchText } from '../research/labels.js';
import { GLYPH_PATHS, message, readerLabel as t, toast } from '../ui.js';

export const MOB_BTN = 'mobile:min-w-11 mobile:min-h-11';
export const DOC_BTN =
  'library-document flex items-center gap-3 w-full min-h-[54px] py-2 px-1.5 text-left no-underline text-inherit rounded-sm hover:text-purple [&>svg]:text-muted [&>svg]:flex-none motion-safe:transition-colors motion-safe:duration-150';
export const LIB_STATUS =
  'library-status text-[13px] leading-[1.55] my-3 text-muted break-words empty:hidden';
export const DANGER_BTN = `btn library-delete-confirm text-danger border-danger-border ${MOB_BTN}`;
const NEXT: Record<DocStatus, DocStatus> = { unread: 'reading', reading: 'done', done: 'unread' };
const LABELS: Record<DocStatus, readonly [string, string]> = {
  unread: ['Unread', '未读'],
  reading: ['Reading', '在读'],
  done: ['Done', '已读']
};
export const nextDocStatus = (s: DocStatus): DocStatus => NEXT[s];
export const statusText = (s: DocStatus): string => t(LABELS[s][0], LABELS[s][1]);
export const docIconPath = (d: DocumentInfo): string => {
  if (d.book) {
    return GLYPH_PATHS.book;
  }
  return d.kind === 'pdf' || d.kind === 'abstract' || !d.url ? GLYPH_PATHS.note : GLYPH_PATHS.globe;
};

export function useBusyAction() {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const run = (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    void fn()
      .catch(e => toast(message(e)))
      .finally(() => setBusyKey(null));
  };
  return { busyKey, run };
}

export function onEsc(e: KeyboardEvent, cancel: () => void): void {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }
}

function purge(st: Storage | undefined, fn: (k: string) => boolean): void {
  if (st) {
    Object.keys(st).forEach(k => {
      if (fn(k)) {
        st.removeItem(k);
      }
    });
  }
}

export function clearDocumentStorage(id: string): void {
  const ls = typeof localStorage !== 'undefined' ? localStorage : undefined;
  const ex = new Set(['page', 'tab', 'pdf-pages', 'book-position'].map(k => `reader.${k}.${id}`));
  purge(
    ls,
    k =>
      ex.has(k) ||
      (k === 'reader.last-document' && ls?.getItem(k) === id) ||
      k.startsWith(`reader.focus.${id}.`) ||
      (k.startsWith('reader.zotero.') && k.endsWith(`:${id}`))
  );
  try {
    const md = `reader.markdown-draft.${id}`;
    const pre = [
      `${md}/`,
      `reader.question-draft.${encodeURIComponent(id)}/`,
      `reader.selection-note-draft.[${JSON.stringify(id)},`
    ];
    const ss = typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
    purge(
      ss,
      k => k === md || k === `reader.annotation-drafts.${id}` || pre.some(p => k.startsWith(p))
    );
  } catch {}
}

function bookOrPdf(doc: DocumentInfo): string {
  if (doc.book) {
    const sec = doc.book.sections[(localBookPlace(doc.id)?.page ?? 0) - 1];
    if (sec) {
      return t('Continue at ', '续读 · ') + sec.title;
    }
    if (openStaxLocation(doc.url)) {
      return t('OpenStax book', 'OpenStax 图书');
    }
    const n = doc.book.sections.length;
    return t(`${n} ${n === 1 ? 'section' : 'sections'}`, `${n} 节`);
  }
  const ls =
    typeof localStorage !== 'undefined'
      ? Number(localStorage.getItem(`reader.pdf-pages.${doc.id}`))
      : 0;
  const total = doc.meta?.pageCount || ls || 0;
  if (doc.meta?.lastPage && doc.meta.lastPage > 1 && total > 1) {
    return t(`p. ${doc.meta.lastPage} / ${total}`, `第 ${doc.meta.lastPage} / ${total} 页`);
  }
  return total > 0 ? t(`${total} ${total === 1 ? 'page' : 'pages'}`, `${total} 页`) : 'PDF';
}

function primaryDetails(doc: DocumentInfo): string[] {
  if (doc.book || doc.kind === 'pdf') {
    return [bookOrPdf(doc)];
  }
  if (doc.kind === 'abstract') {
    const yr = doc.year && !doc.venue?.includes(doc.year) ? doc.year : '';
    const vy = [doc.venue, yr].filter(Boolean).join(' · ');
    return vy ? [vy] : [];
  }
  const out = [doc.url ? new URL(doc.url).hostname : researchText.localDocument()];
  if (doc.meta?.scrollFraction && doc.meta.scrollFraction > 0) {
    out.push(formatReadingProgress(doc.meta.scrollFraction));
  }
  return out;
}

export function formatDocDetails(doc: DocumentInfo, idx: number, count: number) {
  const details = primaryDetails(doc);
  const compact = formatCompactAuthors(doc.authors, doc.authorList);
  if (compact) {
    details.push(compact);
  }
  if (count > 1) {
    details.push(t(`Copy ${idx + 1}`, `第 ${idx + 1} 份`));
  }
  const full = formatFullAuthors(doc.authors, doc.authorList);
  return { text: details.join(' · '), title: full && compact !== full ? full : undefined };
}

export function formatDeleteSummary(c: DocDeleteCounts): string {
  const specs: readonly [number, string, string][] = [
    [c.highlights, 'highlight', '条高亮'],
    [c.notes, 'note', '条笔记'],
    [c.chats, 'chat', '次对话'],
    [c.reviewCells, 'review cell', '项提取'],
    [c.resources, 'resource', '条资源']
  ];
  const parts = specs
    .filter(([n]) => n > 0)
    .map(([n, en, zh]) => t(`${n} ${en}${n === 1 ? '' : 's'}`, `${n} ${zh}`));
  const total = specs.reduce((a, [n]) => a + n, 0);
  if (!total) {
    return t('No linked notes or marks.', '无关联笔记或标记。');
  }
  const j = parts.join(' · ');
  return parts.length > 1 ? t(`${total} linked items: ${j}`, `共 ${total} 项关联：${j}`) : parts[0];
}

const FMT = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } as const;
export function formatDeletedAt(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(undefined, FMT).format(ts);
  } catch {
    return iso.slice(0, 10);
  }
}
