import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { formatCompactAuthors } from '../../shared/citation-authors.js';
import { extractArxivId } from '../../shared/citation-export.js';
import type { DocumentInfo, GraphPaper } from '../../shared/types.js';
import { researchText as rt } from './labels.js';

export const PAPER_PICKER_VISIBLE_CAP = 40;
export interface PaperPickerExternalItem {
  id: string;
  title: string;
  meta?: string;
  paper?: GraphPaper;
}
type ExtRes = PaperPickerExternalItem[] | { items: PaperPickerExternalItem[]; note?: string };
export interface PaperPickerProps {
  open: boolean;
  docs: readonly DocumentInfo[];
  selectedDocId?: string;
  currentReadingDocId?: string;
  ariaLabel?: string;
  placeholder?: string;
  searchAriaLabel?: string;
  pickerClass?: string;
  searchClass?: string;
  listClass?: string;
  optionClass?: string;
  onSelectDoc: (doc: DocumentInfo) => void;
  onSelectExternal?: (item: PaperPickerExternalItem) => void;
  onSubmitRaw?: (query: string, hasOptions: boolean) => boolean;
  externalSearch?: (query: string, signal: AbortSignal) => Promise<ExtRes>;
  onClose?: (refocus: boolean) => void;
}

const C = {
  root: 'absolute top-[calc(100%+4px)] z-32 p-2 border border-line rounded-md bg-surface-popover shadow-popover grid gap-2',
  search: 'w-full box-border min-h-8 max-[700px]:min-h-11 px-3 py-1 text-xs',
  cur: 'btn pp-current-btn w-full justify-start min-h-7 max-[700px]:min-h-11 px-3 py-1 text-xs text-purple bg-lavender border-[var(--quote-border)]',
  list: 'max-h-[240px] overflow-auto overscroll-contain flex flex-col gap-1',
  opt: 'flex flex-col items-start gap-1 flex-none w-full h-auto min-w-0 max-[700px]:min-h-11 px-3 py-2 rounded-sm text-start motion-safe:transition-colors motion-safe:duration-150',
  idle: 'bg-transparent text-desk-ink hover:bg-lavender hover:text-purple',
  lit: 'bg-lavender text-purple',
  title:
    'text-[13px] font-semibold leading-[1.35] [overflow-wrap:anywhere] max-w-full line-clamp-2',
  meta: 'text-xs text-muted whitespace-nowrap overflow-hidden text-ellipsis max-w-full',
  empty: 'cm-seed-empty my-2 text-center text-xs text-muted',
  sec: 'pp-section-label text-[11px] font-semibold text-muted pt-2 px-1 pb-1 border-0 border-t border-line',
  note: 'pp-ext-note mt-1 mb-0 pt-2 px-1 pb-1 border-0 border-t border-line text-xs leading-[1.45] text-warn'
};
const NO_EXT = { items: [] as PaperPickerExternalItem[], note: '', busy: false };

export function filterLibraryPapers(
  docs: readonly DocumentInfo[],
  query: string,
  cap = PAPER_PICKER_VISIBLE_CAP
): { total: number; matched: number; items: DocumentInfo[] } {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matched = tokens.length
    ? docs.filter(d => {
        const hay =
          `${d.paperTitle || d.title} ${d.authors ?? ''} ${d.year ?? ''} ${d.doi ?? ''} ${extractArxivId(d.url, d.doi) ?? ''} ${(d.meta?.tags ?? []).join(' ')}`.toLowerCase();
        return tokens.every(tok => hay.includes(tok));
      })
    : [...docs];
  return { total: docs.length, matched: matched.length, items: matched.slice(0, Math.max(1, cap)) };
}

const docMeta = (d: DocumentInfo) =>
  [formatCompactAuthors(d.authors, d.authorList) ?? '', d.year ?? ''].filter(Boolean).join(' · ');

export function PaperPicker(p: PaperPickerProps) {
  const [query, setQuery] = useState('');
  const [idx, setIdx] = useState(-1);
  const [ext, setExt] = useState(NO_EXT);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!p.open) {
      return;
    }
    setQuery('');
    setIdx(-1);
    setExt(NO_EXT);
    inputRef.current?.focus({ preventScroll: true });
  }, [p.open]);

  useEffect(() => {
    const q = query.trim();
    if (!p.open || !p.externalSearch || q.length < 2) {
      setExt(NO_EXT);
      return;
    }
    let alive = true;
    const ctrl = new AbortController();
    setExt({ items: [], note: '', busy: true });
    const t = setTimeout(async () => {
      try {
        const r = await p.externalSearch!(q, ctrl.signal);
        if (alive) {
          const items = Array.isArray(r) ? r : r.items;
          setExt({ items, note: Array.isArray(r) ? '' : (r.note ?? ''), busy: false });
        }
      } catch {
        if (alive) {
          setExt(NO_EXT);
        }
      }
    }, 220);
    return () => {
      alive = false;
      clearTimeout(t);
      ctrl.abort();
    };
  }, [p.open, query, p.externalSearch]);

  const { total, matched, items } = filterLibraryPapers(p.docs, query);
  const cur = p.currentReadingDocId ? p.docs.find(d => d.id === p.currentReadingDocId) : null;
  const shown = new Set(items.map(d => d.id));
  const extShown = p.onSelectExternal
    ? ext.items.filter(it => !it.paper?.docId || !shown.has(it.paper.docId))
    : [];
  const totalOpts = items.length + extShown.length;
  const focusIdx = idx >= totalOpts ? -1 : idx;
  const optCls = p.optionClass ?? 'pp-opt';
  const extra = p.pickerClass ?? 'pp-picker';
  const rootCls = `${extra} ${C.root} ${/\bstart-/.test(extra) ? '' : 'start-0'} ${/\bw-/.test(extra) ? '' : 'w-[min(340px,calc(100vw-24px))]'}`;

  useEffect(() => {
    if (focusIdx >= 0) {
      listRef.current?.querySelector('.is-focused')?.scrollIntoView({ block: 'nearest' });
    }
  }, [focusIdx, totalOpts]);

  const pickAt = (i: number) =>
    i < items.length ? p.onSelectDoc(items[i]) : p.onSelectExternal?.(extShown[i - items.length]);

  const onInputKey = (e: KeyboardEvent) => {
    if (e.isComposing) {
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && totalOpts > 0) {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setIdx(c => {
        if (c < 0) {
          return d > 0 ? 0 : totalOpts - 1;
        }
        return (c + d + totalOpts) % totalOpts;
      });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (focusIdx >= 0) {
        pickAt(focusIdx);
      } else if (!p.onSubmitRaw?.(query.trim(), totalOpts > 0) && totalOpts > 0) {
        pickAt(0);
      }
    }
  };

  const row = (
    id: string,
    title: string,
    meta: string,
    i: number,
    sel: boolean,
    isExt: boolean,
    fn: () => void
  ) => {
    const foc = i === focusIdx;
    const cls = `${optCls}${isExt ? ' is-external' : ''}${sel ? ' is-active' : ''}${foc ? ' is-focused' : ''} ${C.opt} ${sel || foc ? C.lit : C.idle}`;
    const a = isExt
      ? { 'data-ext-id': id }
      : { 'aria-selected': sel ? ('true' as const) : ('false' as const), 'data-doc-id': id };
    return (
      <button key={id} type="button" role="option" {...a} class={cls} onClick={fn}>
        <span class={`${optCls}-title ${C.title}`}>{title}</span>
        {meta && <span class={`${optCls}-meta ${C.meta}`}>{meta}</span>}
      </button>
    );
  };

  const onEsc = (e: KeyboardEvent) => {
    if (!e.isComposing && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      p.onClose?.(true);
    }
  };
  const onInput = (e: Event) => {
    setIdx(-1);
    setQuery((e.currentTarget as HTMLInputElement).value);
  };
  const lbl = p.ariaLabel ?? rt.pickerFilterLabel();
  const sLbl = p.searchAriaLabel ?? rt.pickerFilterLabel();
  const sPh = p.placeholder ?? rt.pickerFilterPlaceholder();
  const sCls = `search ${p.searchClass ?? 'pp-search'} ${C.search}`;

  return (
    <div class={rootCls} role="dialog" aria-label={lbl} hidden={!p.open} onKeyDown={onEsc}>
      <input
        ref={inputRef}
        type="search"
        class={sCls}
        aria-label={sLbl}
        placeholder={sPh}
        value={query}
        onInput={onInput}
        onKeyDown={onInputKey}
      />
      <div class="pp-current-wrap flex" hidden={!cur}>
        {cur && (
          <button
            type="button"
            class={C.cur}
            data-current-doc-id={cur.id}
            title={cur.paperTitle || cur.title}
            onClick={() => p.onSelectDoc(cur)}
          >
            {rt.pickerCurrentPaper()}
          </button>
        )}
      </div>
      <div class="pp-count text-[11px] text-muted px-1 tabular-nums">
        {rt.pickerCount(items.length, matched, total)}
      </div>
      <div ref={listRef} class={`${p.listClass ?? 'pp-list'} ${C.list}`} role="listbox">
        {items.map((d, i) =>
          row(
            d.id,
            d.paperTitle || d.title,
            docMeta(d),
            i,
            d.id === (p.selectedDocId ?? ''),
            false,
            () => p.onSelectDoc(d)
          )
        )}
        {!totalOpts && !ext.busy && <p class={C.empty}>{rt.pickerEmpty()}</p>}
        {ext.busy && <p class={C.empty}>{rt.pickerSearching()}</p>}
        {!ext.busy && extShown.length > 0 && (
          <>
            <div class={C.sec}>{rt.pickerExternalHeading()}</div>
            {extShown.map((it, i) =>
              row(it.id, it.title, it.meta ?? '', items.length + i, false, true, () =>
                p.onSelectExternal?.(it)
              )
            )}
          </>
        )}
        {!ext.busy && !extShown.length && ext.note && (
          <p class={C.note} role="status">
            {ext.note}
          </p>
        )}
      </div>
    </div>
  );
}
