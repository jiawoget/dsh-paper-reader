import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { TrendPaper, TrendPaperSort } from '../../shared/research-types.js';
import type { DocumentInfo } from '../../shared/types.js';
import { api, message, readerLabel as t, safeWeb, toast } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import {
  clipAbstract,
  drillStatusText,
  savePaperInPlaceOp,
  topicLinkTag,
  type DrilldownState
} from './field-trends-drilldown-ops.js';
import { yn } from './field-trends-model.js';
import type { FieldTrendsStore } from './field-trends-state.js';
import { RESEARCH_ICON_PATHS } from './icons.js';
import { researchText } from './labels.js';
import { renderPaperActions } from './paper-intake.js';
import { filterLibraryPapers } from './paper-picker.js';

const SORTS: readonly [TrendPaperSort, string, string][] = [
  ['representative', 'Representative', '高引代表作'],
  ['newest', 'Newest', '最新'],
  ['library', '★ In Library', '★ 库内已有']
];
const TR = 'motion-safe:transition-colors motion-safe:duration-150';
const CTX_LINE = 'text-xs text-muted leading-[1.4] [overflow-wrap:anywhere]';
const P_TITLE =
  'ft-paper-title text-[13px] font-[620] leading-[1.35] text-desk-ink m-0 no-underline [overflow-wrap:anywhere] mobile:inline-flex mobile:items-center';

function DrilldownPaperCard(p: { paper: TrendPaper; store: FieldTrendsStore; saving: boolean }) {
  const { paper, store, saving } = p;
  const topicId = store.ui.value.drill?.target.topicId;
  const [cardRef, actRef] = [useRef<HTMLElement>(null), useRef<HTMLDivElement>(null)];
  useLayoutEffect(() => {
    const sh = store.shell;
    if (actRef.current) {
      renderPaperActions(actRef.current, paper, {
        prefix: 'ft',
        busy: saving,
        openLabel: t('Open', '打开'),
        arxivFormat: sh?.arxivFormat?.(),
        onOpen: docId => void sh?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e))),
        onSave: fmt => void savePaperInPlaceOp(store, paper, fmt)
      });
    }
    if (cardRef.current) {
      sh?.paperFloatBar?.attach(cardRef.current, {
        paper: { ...paper },
        onSaved: doc => store.onFloatBarSaved(topicId, paper.id, doc)
      });
    }
  }, [paper, paper.inLibrary, paper.docId, saving, store, topicId]);

  const { authors, year, venue, citationCount, url, doi, title } = paper;
  const authText =
    authors.length > 4 ? `${authors.slice(0, 4).join(', ')} et al.` : authors.join(', ');
  const cites =
    citationCount !== undefined ? t(`${citationCount} citations`, `${citationCount} 次被引`) : '';
  const meta = [authText, year || '', venue ?? '', cites].filter(Boolean).join(' · ');
  const href =
    safeWeb(url) ?? (doi ? safeWeb(`https://doi.org/${encodeURIComponent(doi)}`) : undefined);

  return (
    <article
      ref={cardRef}
      class={`ft-paper-card grid gap-2 px-2 py-4 border-0 border-b border-line rounded-sm bg-transparent text-desk-ink hover:bg-surface-sunken ${TR}`}
      data-paper-id={paper.id}
    >
      {href ? (
        <a
          class={`${P_TITLE} hover:text-purple hover:underline`}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          {title}
        </a>
      ) : (
        <h3 class={P_TITLE}>{title}</h3>
      )}
      <p class={`ft-paper-meta m-0 ${CTX_LINE}`}>{meta}</p>
      <p class="ft-paper-abs text-xs text-desk-ink leading-[1.5] m-0 [overflow-wrap:anywhere]">
        {clipAbstract(paper.abstract)}
      </p>
      <div ref={actRef} class="ft-paper-actions flex items-center flex-wrap gap-1.5 mt-0.5" />
    </article>
  );
}

function DrilldownContext(p: {
  store: FieldTrendsStore;
  tgt?: DrilldownState['target'];
  yr: string;
}) {
  const { store, tgt, yr } = p;
  const [st, setSt] = useState({
    open: false,
    loading: false,
    err: '',
    query: '',
    docs: [] as DocumentInfo[],
    linkingId: ''
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const patch = (next: Partial<typeof st>) => setSt(prev => ({ ...prev, ...next }));

  useEffect(() => patch({ open: false, linkingId: '' }), [tgt?.topicId, tgt?.year]);
  useEffect(() => {
    if (st.open && !st.loading && !st.err) {
      inputRef.current?.focus();
    }
  }, [st.open, st.loading, st.err]);

  const toggle = async () => {
    if (!tgt || st.open) {
      patch({ open: false });
      return;
    }
    patch({ open: true, loading: true, err: '', query: '' });
    try {
      const { docs } = await api('library.list', {});
      if (store.isMounted()) {
        patch({ docs, loading: false });
      }
    } catch (e) {
      if (store.isMounted()) {
        patch({ loading: false, err: message(e) });
      }
    }
  };
  const linkDoc = async (doc: DocumentInfo) => {
    if (!tgt || st.linkingId) {
      return;
    }
    patch({ linkingId: doc.id });
    try {
      await api('library.triage', {
        docId: doc.id,
        addTags: [topicLinkTag(tgt.topicId, tgt.topicName)]
      });
      if (!store.isMounted() || store.ui.value.drill?.target.topicId !== tgt.topicId) {
        return;
      }
      store.updateRowCoverage(tgt.topicId, 0, doc.id, true);
      toast(researchText.linkedLocalToast(doc.paperTitle || doc.title, tgt.topicName));
      patch({ open: false, linkingId: '' });
      if (store.ui.value.drill?.sort === 'library') {
        store.reloadDrilldown();
      }
    } catch (e) {
      if (store.isMounted()) {
        patch({ linkingId: '' });
        toast(message(e));
      }
    }
  };

  const linked = new Set(tgt?.localDocIds ?? []);
  const candidates = st.docs.filter(doc => !linked.has(doc.id));
  const items = st.open ? filterLibraryPapers(candidates, st.query, 20).items : [];
  let empty = '';
  if (st.loading) {
    empty = t('Loading library…', '正在读取本地文库…');
  } else if (st.err) {
    empty = st.err;
  } else if (!items.length) {
    empty = candidates.length
      ? researchText.pickerEmpty()
      : t('No unlinked library papers available.', '暂无可关联的本地文献。');
  }

  return (
    <div class="ft-drill-ctx grid gap-2 px-3 py-2 border-0 border-b border-line bg-paper flex-none">
      <div class="ft-drill-ctx-row flex items-center justify-between gap-2 flex-wrap">
        <div class="ft-drill-ctx-meta grid gap-0.5 min-w-0 flex-1">
          {tgt && (
            <>
              <div class={`ft-drill-ctx-line ${CTX_LINE}`}>
                {t(`Query: "${tgt.query}" · ${yr}`, `查询：「${tgt.query}」· ${yr}`)}
              </div>
              <div class={`ft-drill-ctx-line ${CTX_LINE}`}>{researchText.localMatchCriteria()}</div>
            </>
          )}
        </div>
        <button
          type="button"
          class={`btn ft-link-local-btn flex-none min-h-7 mobile:min-h-11 px-3 py-1 text-xs whitespace-nowrap ${TR} aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] aria-expanded:font-semibold`}
          aria-expanded={yn(st.open)}
          onClick={() => void toggle()}
        >
          {researchText.linkLocalPaper()}
        </button>
      </div>
      <div class="ft-link-panel grid gap-2 pt-2 border-0 border-t border-line" hidden={!st.open}>
        <input
          ref={inputRef}
          type="search"
          class="search ft-link-search w-full min-h-8 mobile:min-h-11 px-3 py-1 text-xs"
          value={st.query}
          placeholder={researchText.pickerFilterPlaceholder()}
          aria-label={researchText.pickerFilterLabel()}
          onInput={e => patch({ query: e.currentTarget.value })}
        />
        <div
          class="ft-link-list grid gap-1 max-h-[180px] overflow-auto overscroll-contain"
          role="listbox"
        >
          {empty ? (
            <div class={`ft-link-empty ${CTX_LINE}`}>{empty}</div>
          ) : (
            items.map(doc => (
              <button
                key={doc.id}
                type="button"
                role="option"
                class={`ft-link-opt grid gap-0.5 w-full p-2 rounded-sm bg-transparent text-desk-ink text-start hover:bg-surface-sunken hover:text-purple focus-visible:bg-surface-sunken focus-visible:text-purple ${TR}`}
                data-doc-id={doc.id}
                disabled={st.linkingId === doc.id}
                onClick={() => void linkDoc(doc)}
              >
                <span class="ft-link-opt-title text-xs font-semibold leading-[1.35] [overflow-wrap:anywhere]">
                  {doc.paperTitle || doc.title}
                </span>
                <span class={`ft-link-opt-meta ${CTX_LINE}`}>
                  {[doc.year, doc.venue].filter(Boolean).join(' · ') ||
                    researchText.localDocument()}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function FieldTrendsDrilldownPanel({ store }: { store: FieldTrendsStore }) {
  const s = store.ui.value;
  const d = s.drill;
  const tgt = d?.target;
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    store.setDrillListEl(listRef.current);
    return () => store.setDrillListEl(null);
  }, [store]);

  let yr = '';
  let sub = '';
  if (d && tgt) {
    yr = tgt.isYtd ? `${tgt.year}* YTD` : String(tgt.year);
    sub =
      d.sort === 'library'
        ? t(`Library papers · ${tgt.query}`, `本地库文献 · ${tgt.query}`)
        : `${yr} · ${tgt.query}`;
  }
  const closeLbl = t('Close panel', '关闭面板');
  const openDeepSearch = () => {
    if (tgt && store.shell) {
      const name = tgt.topicName.replace(/\s*\(Europe PMC \/ PubMed\)$/i, '').trim();
      const q = name.toLowerCase().includes(tgt.query.toLowerCase())
        ? name
        : `${name} ${tgt.query}`.trim();
      store.shell.openView('deep-search', { query: q });
    }
  };

  return (
    <>
      <div
        class="ft-drill-backdrop hidden max-[700px]:block max-[700px]:fixed max-[700px]:inset-0 max-[700px]:z-24 max-[700px]:bg-backdrop"
        hidden={!d}
        onClick={store.closeDrilldown}
      />
      <aside
        class="ft-drill col-start-2 row-start-1 flex flex-col min-w-0 min-h-0 bg-paper border-0 border-s border-line overflow-hidden max-[700px]:fixed max-[700px]:inset-x-0 max-[700px]:bottom-0 max-[700px]:top-auto max-[700px]:max-h-[75dvh] max-[700px]:z-25 max-[700px]:border-s-0 max-[700px]:border-t max-[700px]:rounded-t-md max-[700px]:shadow-dialog"
        hidden={!d}
        aria-label={t('Topic papers drilldown', '方向代表作下钻')}
      >
        <div class="ft-drill-head flex items-start justify-between gap-2 px-3 py-2.5 border-0 border-b border-line flex-none">
          <div class="ft-drill-head-text min-w-0 flex-1">
            <h2 class="ft-drill-title text-[15px] font-[650] leading-[1.3] m-0 [overflow-wrap:anywhere] [text-wrap:balance]">
              {tgt?.topicName ?? ''}
            </h2>
            <p class="ft-drill-sub text-xs text-muted mt-[3px] mb-0 [overflow-wrap:anywhere]">
              {sub}
            </p>
          </div>
          <button
            type="button"
            class="icon-btn ft-drill-close flex-none min-w-[30px] min-h-[30px] mobile:min-w-11 mobile:min-h-11 text-muted"
            aria-label={closeLbl}
            title={closeLbl}
            onClick={store.closeDrilldown}
          >
            <SvgIcon d={RESEARCH_ICON_PATHS.close} size={16} />
          </button>
        </div>
        <div
          class="ft-drill-tabs flex items-center gap-1 px-2.5 py-1.5 border-0 border-b border-line bg-surface-sunken overflow-x-auto flex-none"
          role="group"
          aria-label={t('Paper view', '论文排序视图')}
        >
          {SORTS.map(([key, en, zh]) => (
            <button
              key={key}
              type="button"
              class={`btn ft-drill-tab flex-none text-xs min-h-7 mobile:min-h-11 px-[9px] py-[3px] whitespace-nowrap ${TR} aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold`}
              data-sort={key}
              aria-pressed={yn(d?.sort === key)}
              onClick={() => store.setDrillSort(key)}
            >
              {t(en, zh)}
            </button>
          ))}
        </div>
        <DrilldownContext store={store} tgt={tgt} yr={yr} />
        <div
          class="ft-drill-status px-3 pt-1.5 text-muted text-xs leading-[1.4] flex-none empty:hidden"
          role="status"
        >
          {d ? drillStatusText(d) : ''}
        </div>
        <div
          ref={listRef}
          class="ft-drill-list flex-1 min-h-0 overflow-auto overscroll-contain px-4 pt-3 pb-4 flex flex-col gap-1"
        >
          {(d?.papers ?? []).map(paper => (
            <DrilldownPaperCard
              key={paper.id}
              paper={paper}
              store={store}
              saving={s.savingIds.includes(paper.id)}
            />
          ))}
        </div>
        <div class="ft-drill-foot px-3 py-2.5 border-0 border-t border-line bg-paper flex-none">
          <button
            type="button"
            class="btn primary ft-deep-btn w-full justify-center"
            onClick={openDeepSearch}
          >
            {t('Deep Search this direction', '对此方向深搜')}
          </button>
        </div>
      </aside>
    </>
  );
}
