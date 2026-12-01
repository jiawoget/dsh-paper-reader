import { useLayoutEffect, useRef } from 'preact/hooks';
import type { GraphPaper } from '../../shared/types.js';
import { api } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import * as M from './citations-model.js';
import type { CitationsStore } from './citations-state.js';
import { RESEARCH_ICON_PATHS } from './icons.js';
import { researchText as rt } from './labels.js';
import { isAbortError } from './paper-intake.js';
import { PaperPicker, type PaperPickerExternalItem } from './paper-picker.js';

const ICO = 'text-muted group-hover:text-purple group-aria-expanded:text-purple';
const TRUNC = 'block flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap';

const extMeta = (p: GraphPaper) => {
  const auth = p.authors.length > 1 ? `${p.authors[0]} et al.` : (p.authors[0] ?? '');
  const cited = p.citationCount && p.citationCount > 0 ? rt.citedCount(p.citationCount) : '';
  const id = p.doi ? `DOI: ${p.doi}` : '';
  const ax = !id && p.arxivId ? `arXiv:${p.arxivId}` : '';
  return [p.inLibrary && rt.inLibraryNode(), auth, p.year, cited, p.venue, id || ax]
    .filter(Boolean)
    .join(' · ');
};

const pickExternal = (store: CitationsStore, item: PaperPickerExternalItem) => {
  const p = item.paper;
  const docId = p?.inLibrary && p.docId ? p.docId : '';
  const [doi, arxivId, title] = [p?.doi ?? '', p?.arxivId ?? '', p?.title ?? item.title];
  store.selectTarget(
    { docId, doi, arxivId, query: docId || doi || arxivId ? '' : title },
    { title }
  );
};

export function CitationsWorkbenchPicker({
  store,
  label
}: {
  store: CitationsStore;
  label: string;
}) {
  const s = store.ui.value;
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLSpanElement>(null);
  const pickerRef = useRef<PaperPicker | null>(null);

  useLayoutEffect(() => {
    const picker = new PaperPicker({
      docs: () => store.ui.value.docs,
      selectedDocId: () => store.ui.value.target.docId,
      currentReadingDocId: () => store.shell?.activeDocId() || '',
      ariaLabel: rt.citationsSearchLabel(),
      searchAriaLabel: rt.citationsSearchLabel(),
      placeholder: rt.citationsSearchPlaceholder(),
      pickerClass:
        'pp-picker cit-wb-picker start-auto end-0 w-[min(400px,calc(100vw-24px))] max-[700px]:start-0 max-[700px]:end-auto max-[700px]:w-[calc(100vw-16px)] max-[700px]:max-w-[376px]',
      searchClass: 'pp-search cit-wb-search',
      listClass: 'pp-list cit-wb-list',
      optionClass: 'pp-opt',
      onSelectDoc: d =>
        store.selectTarget(M.emptyCitationTarget(d.id), { title: d.paperTitle || d.title }),
      onSelectExternal: item => pickExternal(store, item),
      onSubmitRaw: (q, hasOpts) => {
        const hit = M.parseDirectCitationTarget(q, store.ui.value.docs);
        if (hit || (!hasOpts && q.length >= 3)) {
          store.selectTarget(
            hit ?? { ...M.emptyCitationTarget(), query: q },
            hit ? undefined : { title: q }
          );
          return true;
        }
        return false;
      },
      externalSearch: async (query, sig) => {
        try {
          const res = await api('graph.search', { query, limit: 8 }, false, sig);
          const items = res.papers.map(paper => ({
            id: paper.id,
            title: paper.title,
            meta: extMeta(paper),
            paper
          }));
          return !items.length && res.degraded.length
            ? { items, note: rt.pickerExternalDegraded() }
            : { items };
        } catch (err) {
          if (sig.aborted || isAbortError(err)) {
            throw err;
          }
          return { items: [], note: rt.pickerExternalDegraded() };
        }
      },
      onClose: refocus => store.setOverlay('pickerOpen', false, refocus)
    });
    pickerRef.current = picker;
    hostRef.current?.replaceChildren(picker.root);
    const onDown = (e: Event) => {
      if (
        store.ui.value.pickerOpen &&
        !(e.target instanceof Node && wrapRef.current?.contains(e.target))
      ) {
        store.setOverlay('pickerOpen', false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      picker.dispose();
      pickerRef.current = null;
      hostRef.current?.replaceChildren();
    };
  }, [store]);

  useLayoutEffect(() => {
    const picker = pickerRef.current;
    if (picker) {
      if (s.pickerOpen) {
        picker.open();
      } else {
        picker.close();
      }
    }
  }, [s.pickerOpen]);

  useLayoutEffect(() => pickerRef.current?.refresh(), [s.docs, s.target.docId]);

  const setBtn = (el: HTMLButtonElement | null) => {
    store.refs.trigger = el ?? undefined;
  };
  return (
    <div
      ref={wrapRef}
      class="cit-wb-wrap relative inline-flex items-center min-w-0 max-[700px]:flex-1"
    >
      <button
        ref={setBtn}
        type="button"
        class="btn cit-wb-trigger group inline-flex items-center gap-2 min-h-8 min-w-[180px] max-w-[280px] px-3 py-1 rounded-md bg-surface-sunken text-desk-ink text-xs font-medium hover:bg-lavender hover:text-purple hover:border-[var(--quote-border)] aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] max-[700px]:w-full max-[700px]:min-w-0 max-[700px]:max-w-none motion-safe:transition-colors motion-safe:duration-150"
        aria-label={rt.citationsSearchLabel()}
        aria-haspopup="dialog"
        aria-expanded={s.pickerOpen ? 'true' : 'false'}
        onClick={() => store.setOverlay('pickerOpen', !s.pickerOpen)}
      >
        <SvgIcon d={RESEARCH_ICON_PATHS.search} size={16} cls={ICO} />
        <span class={`cit-wb-title ${TRUNC} text-start`} title={label}>
          {label}
        </span>
        <span class={`cit-wb-caret flex-none ${ICO}`} aria-hidden="true">
          ▾
        </span>
      </button>
      <span ref={hostRef} class="contents" />
    </div>
  );
}

export function CitationsRecentStrip({ store }: { store: CitationsStore }) {
  const s = store.ui.value;
  const curId = { ...s.target, key: M.canonicalCitationTargetKey(s.target) };
  return (
    <nav
      class="cit-recent-strip flex items-center gap-2 px-4 py-2 border-0 border-b border-line bg-paper flex-none min-w-0 max-[700px]:p-2"
      aria-label={rt.citationsRecentLabel()}
      hidden={!s.recent.length}
    >
      <span class="cit-recent-label flex-none text-xs font-semibold text-muted whitespace-nowrap">
        {rt.citationsRecent()}
      </span>
      <div class="cit-recent-list flex items-center gap-2 flex-1 min-w-0 overflow-x-auto [scrollbar-width:thin] max-[700px]:[scrollbar-width:none]">
        {s.recent.map(entry => (
          <button
            key={entry.key}
            type="button"
            class="btn cit-recent-chip group inline-flex items-center gap-2 flex-none max-w-[220px] max-[700px]:max-w-[200px] min-h-7 px-3 py-1 rounded-pill text-xs aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold motion-safe:transition-colors motion-safe:duration-150"
            data-recent-key={entry.key}
            aria-pressed={M.sameCitationIdentity(entry, curId) ? 'true' : 'false'}
            title={entry.year ? `${entry.title} (${entry.year})` : entry.title}
            onClick={() => store.selectTarget(M.pickTarget(entry), { title: entry.title })}
          >
            <span class={`cit-recent-title ${TRUNC}`}>{entry.title}</span>
            {entry.year && (
              <span class="cit-recent-year flex-none text-[11px] text-muted tabular-nums group-aria-pressed:text-purple">
                {entry.year}
              </span>
            )}
          </button>
        ))}
      </div>
    </nav>
  );
}
