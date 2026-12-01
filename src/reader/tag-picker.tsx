import { signal } from '@preact/signals';
import { createPortal } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import * as tg from '../shared/tags.js';
import type { DocMeta, DocumentInfo } from '../shared/types.js';
import { RESEARCH_ICON_PATHS as ICONS } from './research/icons.js';
import { researchText as T } from './research/labels.js';
import { api, message, toast } from './ui.js';
import { attachFloatingPopover } from './ui-kit/floating.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

export interface TagPickerOptions {
  doc: DocumentInfo;
  getTaxonomy?: () => tg.TagStat[];
  aiConfigured?: boolean;
  heading?: string;
  compact?: boolean;
  onMetaUpdated?: (meta: DocMeta) => void;
}
type Patch = { add?: string[]; remove?: string[] };

const M = 'mobile:min-h-11 mobile:min-w-11';
const H =
  'hover:border-purple hover:bg-lavender hover:text-purple focus-visible:border-purple focus-visible:bg-lavender focus-visible:text-purple motion-safe:transition-colors motion-safe:duration-150';
const O = `inline-flex items-center gap-1 max-w-full min-h-7 min-w-7 ${M} px-3 py-1 border border-line rounded-pill bg-surface-sunken text-desk-ink text-xs cursor-pointer ${H}`;
const C = {
  root: 'tp-root grid gap-2 min-w-0 in-[.ref-tags-host]:my-3 in-[.ref-tags-host]:pt-3 in-[.ref-tags-host]:border-t in-[.ref-tags-host]:border-line',
  chip: 'tp-chip library-tag group inline-flex items-center gap-1 max-w-full min-w-0 min-h-6 py-0 pe-1 ps-2 border border-line rounded-pill bg-surface-sunken text-desk-ink text-xs leading-[1.4] hover:border-purple hover:bg-lavender focus-within:border-purple focus-within:bg-lavender motion-safe:transition-colors motion-safe:duration-150',
  del: `tp-chip-del inline-flex items-center justify-center shrink-0 min-w-6 min-h-6 p-0 border-0 rounded-pill bg-transparent text-muted text-sm leading-none cursor-pointer opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 mobile:opacity-100 ${M} hover:text-danger hover:bg-danger-bg focus-visible:text-danger focus-visible:bg-danger-bg motion-safe:transition-[color,background-color,opacity] motion-safe:duration-150`,
  trg: `tp-trigger inline-flex items-center gap-1 min-h-7 min-w-7 ${M} px-2 py-1 border border-dashed border-border-strong rounded-pill bg-transparent text-muted text-xs font-[550] cursor-pointer whitespace-nowrap hover:border-solid focus-visible:border-solid aria-expanded:border-solid aria-expanded:border-purple aria-expanded:bg-lavender aria-expanded:text-purple ${H}`,
  pop: 'tp-popover fixed z-40 box-border overflow-y-auto overscroll-contain grid gap-3 p-3 w-[min(320px,calc(100vw-24px))] max-w-[calc(100vw-24px)] rounded-md bg-surface-popover text-desk-ink [border:var(--popover-border)] shadow-popover text-[13px] [scrollbar-width:thin]',
  inp: `tp-input flex-1 min-w-0 min-h-9 ${M} px-3 py-1 border border-border-strong rounded-sm bg-surface-sunken text-desk-ink text-[13px]`,
  ai: `btn tp-ai-btn inline-flex items-center gap-1 shrink-0 min-h-9 ${M} px-3 py-1 rounded-sm text-xs whitespace-nowrap`,
  add: `tp-create-btn inline-flex items-center gap-2 max-w-full min-h-8 ${M} px-3 py-1 border border-purple rounded-sm bg-lavender text-purple text-xs font-semibold cursor-pointer motion-safe:transition-colors motion-safe:duration-150`,
  opt: `tp-opt ${O} aria-pressed:border-purple aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:font-semibold`,
  sug: `tp-sug-chip ${O}`,
  cnt: 'text-[11px] text-muted tabular-nums [[aria-pressed=true]_&]:text-current [[aria-pressed=true]_&]:opacity-80',
  sec: 'tp-sec grid gap-2 min-w-0',
  hd: 'text-[11px] font-[650] text-muted',
  row: 'flex items-center flex-wrap gap-1 min-w-0'
};

let metaSeq = 0;
let pickerSeq = 0;
let restoreFocus: (() => void) | null = null;
const activeId = signal<number | null>(null);
const docMetaMap = signal<Readonly<Record<string, { meta: DocMeta; seq: number }>>>({});
const low = (s: string) => s.toLocaleLowerCase();

export const isTagPopoverOpen = (): boolean => activeId.peek() !== null;
export function broadcastDocTags(docId: string, meta: DocMeta): void {
  docMetaMap.value = { ...docMetaMap.peek(), [docId]: { meta, seq: ++metaSeq } };
}
export function closeTagPopover(focusTrigger = false): void {
  if (activeId.peek() === null) {
    return;
  }
  const fn = focusTrigger ? restoreFocus : null;
  restoreFocus = null;
  activeId.value = null;
  fn?.();
}

function patchTax(prev: tg.TagStat[], clean: string, removed: boolean): tg.TagStat[] {
  const k = low(clean);
  const hit = prev.find(s => low(s.tag) === k);
  const out = prev.filter(s => low(s.tag) !== k);
  const count = Math.max(0, (hit?.count ?? 0) + (removed ? -1 : 1));
  if (count || hit?.label) {
    out.push(hit ? { ...hit, count } : { tag: clean, count });
  }
  return out.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

async function saveTags(o: TagPickerOptions, p: Patch, busy: { current: boolean }) {
  const cur = o.doc.meta?.tags ?? [];
  const add = p.add?.length ? p.add : undefined;
  if (busy.current) {
    return false;
  }
  if (add && cur.length >= tg.MAX_DOC_TAGS && tg.mergeTags(cur, p).length === cur.length) {
    toast(T.tagLimitReached());
    return false;
  }
  busy.current = true;
  try {
    const { meta } = await api('library.triage', {
      docId: o.doc.id,
      addTags: add,
      removeTags: p.remove
    });
    o.doc.meta = meta;
    broadcastDocTags(o.doc.id, meta);
    o.onMetaUpdated?.(meta);
    const keys = new Set(meta.tags.map(low));
    const dropped = add?.some(t => !keys.has(low(tg.normalizeTag(t))));
    if (meta.tags.length >= tg.MAX_DOC_TAGS && dropped) {
      toast(T.tagLimitReached());
      return false;
    }
    return true;
  } catch (e) {
    toast(message(e));
    return false;
  } finally {
    busy.current = false;
  }
}

function hydrateTax(doc: DocumentInfo, setTax: (xs: tg.TagStat[]) => void): () => void {
  let alive = true;
  const seq = metaSeq;
  void Promise.all([api('library.list', {}), api('topics.list', {}).catch(() => ({ topics: [] }))])
    .then(([{ docs }, { topics }]) => {
      if (!alive) {
        return;
      }
      const same = metaSeq === seq;
      const fresh = same ? docs.find(d => d.id === doc.id)?.meta : undefined;
      if (fresh) {
        doc.meta = fresh;
        broadcastDocTags(doc.id, fresh);
      }
      const ds = same ? docs : docs.map(d => (d.id === doc.id ? { ...d, meta: doc.meta } : d));
      setTax(tg.collectLibraryTags(ds, topics));
    })
    .catch(() => undefined);
  return () => void (alive = false);
}

function TagPopover(p: {
  o: TagPickerOptions;
  tags: readonly string[];
  trg: HTMLButtonElement;
  dlg: HTMLDialogElement | null;
  commit: (patch: Patch) => Promise<boolean>;
}) {
  const { doc, getTaxonomy, aiConfigured } = p.o;
  const popRef = useRef<HTMLDivElement | null>(null);
  const inpRef = useRef<HTMLInputElement | null>(null);
  const aiCtrl = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [localTax, setLocalTax] = useState(() => (getTaxonomy ?? tg.collectLibraryTags)([doc]));
  const [aiSugs, setAiSugs] = useState<string[] | null>(null);
  const [aiBusy, setAiBusy] = useState(false);

  useLayoutEffect(() => {
    const el = popRef.current;
    if (!el) {
      return;
    }
    const opts = { padding: 12, maxHeight: 360, maxWidth: 320, boundary: p.dlg ?? undefined };
    const stop = attachFloatingPopover(p.trg, el, { ...opts, onDismiss: closeTagPopover });
    inpRef.current?.focus({ preventScroll: true });
    return () => {
      stop();
      aiCtrl.current?.abort();
    };
  }, [p.trg, p.dlg]);
  useEffect(() => (getTaxonomy ? undefined : hydrateTax(doc, setLocalTax)), [doc, getTaxonomy]);

  const tax = getTaxonomy ? getTaxonomy() : localTax;
  const keys = new Set(p.tags.map(low));
  const f = tg.filterTagStats(tax, query, 24);
  const raw = aiSugs ?? tg.suggestOfflineTags(doc, tax, 4);
  const sugs = query.trim() ? [] : raw.filter(s => !keys.has(low(s)));

  const toggle = async (tag: string, addOnly = false, clear = false) => {
    const clean = tg.normalizeTag(tag);
    if (!clean || tg.isInternalTag(clean)) {
      return;
    }
    const has = keys.has(low(clean));
    if ((addOnly && has) || !(await p.commit(has ? { remove: [clean] } : { add: [clean] }))) {
      return;
    }
    if (!getTaxonomy) {
      setLocalTax(prev => patchTax(prev, clean, has));
    }
    if (clear && popRef.current?.isConnected) {
      setQuery('');
      inpRef.current?.focus({ preventScroll: true });
    }
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      const q = tg.normalizeTag(query);
      if (q && !tg.isInternalTag(q)) {
        void toggle(tax.find(s => low(s.tag) === low(q))?.tag ?? q, true, true);
      }
    }
  };
  const askAi = () => {
    if (aiBusy) {
      return;
    }
    setAiBusy(true);
    const ctrl = (aiCtrl.current = new AbortController());
    const live = () => !ctrl.signal.aborted;
    void api('library.suggestTags', { docId: doc.id }, false, ctrl.signal)
      .then(res => live() && setAiSugs(res.tags))
      .catch(e => live() && toast(message(e)))
      .finally(() => live() && setAiBusy(false));
  };

  const ph = T.tagSearchPlaceholder();
  const empty = !f.items.length && !f.createTag ? T.tagNoMatches() : '';
  const hint = f.hiddenCount > 0 ? T.tagMoreHidden(f.hiddenCount) : empty;
  const stop = (e: Event) => e.stopPropagation();

  return (
    <div ref={popRef} class={C.pop} role="dialog" aria-label={T.tagManageLabel()} onClick={stop}>
      <div class="tp-pop-head flex items-center gap-2 min-w-0">
        <input
          ref={inpRef}
          type="search"
          class={C.inp}
          maxLength={tg.MAX_TAG_LEN}
          value={query}
          placeholder={ph}
          aria-label={ph}
          onInput={e => setQuery((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={onEnter}
        />
        {aiConfigured && (
          <button type="button" class={C.ai} disabled={aiBusy} onClick={askAi}>
            <SvgIcon d={ICONS['ask-ai']} size={14} />
            <span>{aiBusy ? T.tagAiSuggesting() : T.tagAiSuggest()}</span>
          </button>
        )}
      </div>
      {f.createTag && (
        <button type="button" class={C.add} onClick={() => void toggle(f.createTag!, true, true)}>
          <SvgIcon d={ICONS.plus} size={14} />
          <span>{T.tagCreate(f.createTag)}</span>
        </button>
      )}
      {sugs.length > 0 && (
        <div class={C.sec}>
          <span class={C.hd}>{T.tagSuggestedHeading()}</span>
          <div class={C.row}>
            {sugs.map(t => {
              const add = () => void toggle(t, true);
              return <button key={t} type="button" class={C.sug} onClick={add}>{`+ ${t}`}</button>;
            })}
          </div>
        </div>
      )}
      <div class={C.sec}>
        <span class={C.hd}>{T.tagLibraryHeading()}</span>
        {f.items.length > 0 && (
          <div class={C.row}>
            {f.items.map(s => (
              <button
                key={s.tag}
                type="button"
                class={C.opt}
                data-tag={s.tag}
                aria-pressed={keys.has(low(s.tag)) ? 'true' : 'false'}
                onClick={() => void toggle(s.tag)}
              >
                <span>{s.tag}</span>
                {s.count > 0 && <span class={C.cnt}>{s.count}</span>}
              </button>
            ))}
          </div>
        )}
        {hint && <p class="m-0 text-xs text-muted">{hint}</p>}
      </div>
    </div>
  );
}

export function TagPicker(p: TagPickerOptions) {
  const id = useMemo(() => ++pickerSeq, []);
  const trg = useRef<HTMLButtonElement | null>(null);
  const busy = useRef(false);
  const baseSeq = useMemo(() => metaSeq, [p.doc, p.doc.meta]);
  const live = docMetaMap.value[p.doc.id];
  const meta = live && live.seq > baseSeq ? live.meta : p.doc.meta;
  if (meta && p.doc.meta !== meta) {
    p.doc.meta = meta;
  }
  const tags = (meta?.tags ?? []).filter(t => t && !tg.isInternalTag(t));
  const open = activeId.value === id;
  useEffect(() => () => void (activeId.peek() === id && closeTagPopover(false)), [id]);

  const onTrg = (e: MouseEvent) => {
    e.stopPropagation();
    if (open) {
      closeTagPopover(true);
      return;
    }
    closeTagPopover(false);
    document.dispatchEvent(new CustomEvent('tp:open'));
    restoreFocus = () => trg.current?.focus({ preventScroll: true });
    activeId.value = id;
  };
  const rm = (t: string) => (e: MouseEvent) => {
    e.stopPropagation();
    void saveTags(p, { remove: [t] }, busy);
  };
  const commit = (patch: Patch) => saveTags(p, patch, busy);
  const dlg = open ? (trg.current?.closest<HTMLDialogElement>('dialog[open]') ?? null) : null;

  const pop =
    open && trg.current ? (
      <TagPopover o={p} tags={tags} trg={trg.current} dlg={dlg} commit={commit} />
    ) : null;
  const exp = open ? 'true' : 'false';
  const lbl = T.tagManageLabel();

  return (
    <section class={p.compact ? `${C.root} tp-compact` : C.root} aria-label={T.tagsHeading()}>
      {p.heading && <h3 class="m-0 text-xs font-[650] text-muted">{p.heading}</h3>}
      <div class={C.row}>
        {tags.map(t => {
          const tip = T.tagRemoveLabel(t);
          return (
            <span key={t} class={C.chip} data-tag={t}>
              <span class="truncate min-w-0">{t}</span>
              <button type="button" class={C.del} aria-label={tip} title={tip} onClick={rm(t)}>
                ×
              </button>
            </span>
          );
        })}
        <button
          ref={trg}
          type="button"
          class={C.trg}
          aria-expanded={exp}
          aria-haspopup="dialog"
          aria-label={lbl}
          onClick={onTrg}
        >
          <SvgIcon d={ICONS.tag} size={14} />
          <span>{T.tagAddBtn()}</span>
        </button>
      </div>
      {pop && createPortal(pop, dlg ?? document.body)}
    </section>
  );
}

export function mountTagPicker(container: HTMLElement, opts: TagPickerOptions): () => void {
  return mountIsland(container, <TagPicker key={opts.doc.id} {...opts} />);
}
