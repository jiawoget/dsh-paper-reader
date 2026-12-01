import type { CitationDirection, CitationReport } from '../../shared/citation-stance-types.js';
import { readerLabel as t, safeWeb } from '../ui.js';
import { mountIsland } from '../ui-kit/mount.js';
import { CitationsFeed } from './citations-cards.js';
import { CitationsFacetsDrawer, CitationsTallies, CitationsToolbar } from './citations-facets.js';
import * as M from './citations-model.js';
import { CitationsRecentStrip, CitationsWorkbenchPicker } from './citations-picker.js';
import { CitationsStore } from './citations-state.js';
import { researchText, researchViewName } from './labels.js';
import { formatDegradedSources } from './paper-intake.js';
import type { ResearchViewModule } from './state.js';

const UNIT_CLS =
  'cit-unit px-[9px] py-0.5 rounded-pill border border-line bg-paper text-desk-ink text-xs font-[620] tabular-nums whitespace-nowrap';
const DIRS: readonly [CitationDirection, string, string][] = [
  ['cited_by', 'Cited by', '被引'],
  ['references', 'References', '参考文献']
];

function bannerOf(report: CitationReport | null): { kind: string; msg: string } {
  if (!report) {
    return { kind: '', msg: '' };
  }
  const llm = report.degraded.includes('llm')
    ? t(
        'AI stance classification unavailable; showing existing stances and raw contexts.',
        '立场分类服务暂不可用，当前保留已有分类与原文语境。'
      )
    : '';
  if (report.offline) {
    const off = t(
      'Offline mode — showing local library back-citations only. External sources are unavailable.',
      '离线模式 — 当前展示本地文献库反向引用，外部引文数据源暂不可用。'
    );
    return { kind: 'offline', msg: [off, llm].filter(Boolean).join(' ') };
  }
  const deg = report.degraded.length
    ? formatDegradedSources(report.degraded.filter(d => d !== 'llm'))
    : '';
  const msg = [deg, llm].filter(Boolean).join(' ');
  return { kind: msg ? 'degraded' : '', msg };
}

function CitationsApp({ store }: { store: CitationsStore }) {
  const s = store.ui.value;
  const viewTitle = researchViewName('citations');
  const title = M.citationTargetTitle(s.target, s.report, s.docs, s.targetTitleHint);
  const tgt = s.report?.target;
  const doc = s.target.docId ? s.docs.find(d => d.id === s.target.docId) : undefined;
  const doi = tgt?.doi ? `DOI: ${tgt.doi}` : '';
  const ax = !doi && tgt?.arxivId ? `arXiv:${tgt.arxivId}` : '';
  const byline = [
    tgt?.authors.length ? M.formatAuthors(tgt.authors) : (doc?.authors ?? ''),
    tgt?.year ?? doc?.year,
    doi || ax
  ]
    .filter(Boolean)
    .join(' · ');
  const sciteHref = safeWeb(s.report?.sciteUrl);
  const facetsN = M.activeFacetCount(s.filters, s.stances);
  const tl = s.report?.tallies ?? M.EMPTY_TALLIES;
  const banner = bannerOf(s.report);
  const filtered = s.report
    ? M.sortCitationStatements(
        s.report.statements.filter(st => M.matchesCitationFilters(st, s.filters, s.stances)),
        s.filters.sort
      )
    : [];
  const activeN = s.report ? tl.citationStatements : null;
  const papersLbl =
    s.direction === 'references'
      ? t(`Referenced Papers (${tl.citingPapers})`, `引文文献 (${tl.citingPapers})`)
      : t(`Citing Papers (${tl.citingPapers})`, `施引论文 (${tl.citingPapers})`);
  const setMob = (el: HTMLButtonElement | null) => {
    store.refs.mobFilters = el ?? undefined;
  };
  return (
    <section
      class="cit-view relative overflow-hidden mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-h-11 mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-w-11"
      aria-label={viewTitle}
      data-filters-open={String(s.mobileFiltersOpen)}
    >
      <header class="cit-top">
        <div class="cit-head flex items-start justify-between gap-3 px-5 py-3 max-[700px]:px-2 max-[700px]:py-1 max-[700px]:gap-2">
          <div class="cit-title-wrap flex-1 min-w-0 grid gap-1 max-[700px]:hidden">
            <h1 class="cit-title m-0 [overflow-wrap:anywhere] [text-wrap:balance]">
              {title || viewTitle}
            </h1>
            <p class="cit-byline m-0 text-xs text-muted [overflow-wrap:anywhere]" hidden={!byline}>
              {byline}
            </p>
          </div>
          <div class="cit-head-controls flex items-center flex-wrap gap-1.5 flex-none max-[700px]:w-full max-[700px]:flex-nowrap">
            <CitationsWorkbenchPicker
              store={store}
              label={title.trim() || researchText.citationsPickPaper()}
            />
            <button
              type="button"
              class="btn cit-refresh-btn max-[700px]:hidden"
              disabled={s.loading}
              onClick={() => void store.loadReport(true)}
            >
              {t('Refresh', '刷新')}
            </button>
            <a
              class="btn cit-scite-link inline-flex items-center justify-center no-underline whitespace-nowrap"
              href={sciteHref ?? undefined}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('Open Scite report', '打开 Scite 报告')}
              hidden={!sciteHref}
            >
              Scite ↗
            </a>
            <button
              ref={setMob}
              type="button"
              class="btn cit-filters-toggle hidden max-[700px]:inline-flex max-[700px]:flex-none max-[700px]:px-3 aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] aria-expanded:font-[650]"
              aria-expanded={s.mobileFiltersOpen ? 'true' : 'false'}
              onClick={() => store.setOverlay('mobileFiltersOpen', !s.mobileFiltersOpen)}
            >
              {facetsN > 0 ? t(`Filters (${facetsN})`, `筛选 (${facetsN})`) : t('Filters', '筛选')}
            </button>
          </div>
        </div>
      </header>
      <div class="cit-body flex flex-col min-h-0 overflow-hidden overscroll-contain max-[700px]:overflow-y-auto max-[700px]:flex-1">
        <CitationsRecentStrip store={store} />
        <div class="cit-subbar flex items-center justify-between flex-wrap gap-2 px-3.5 py-1.5 border-0 border-b border-line bg-surface-sunken flex-none max-[700px]:px-2.5 max-[700px]:gap-1.5 max-[700px]:overflow-x-visible">
          <div class="cit-units flex items-center flex-wrap gap-1.5">
            <span class={UNIT_CLS} data-unit="papers">
              {papersLbl}
            </span>
            <span class={UNIT_CLS} data-unit="statements">
              {t(
                `Citation Statements (${tl.citationStatements})`,
                `引文语句 (${tl.citationStatements})`
              )}
            </span>
          </div>
          <div class="cit-dir-tabs flex items-center flex-wrap gap-1.5">
            {DIRS.map(([dir, en, zh]) => {
              const n = dir === s.direction ? activeN : s.otherCount;
              return (
                <button
                  key={dir}
                  type="button"
                  class="btn cit-dir-btn min-h-7 px-2.5 py-0.5 text-xs whitespace-nowrap aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-[650] motion-safe:transition-colors motion-safe:duration-150"
                  data-dir={dir}
                  aria-pressed={s.direction === dir ? 'true' : 'false'}
                  onClick={() => store.switchDirection(dir)}
                >
                  {n !== null ? t(`${en} (${n})`, `${zh} (${n})`) : t(en, zh)}
                </button>
              );
            })}
          </div>
        </div>
        <div
          class="cit-banner flex-none px-3.5 py-[7px] border-0 border-b border-warn-border bg-warn-bg text-warn text-xs leading-[1.45]"
          role="status"
          data-kind={banner.kind}
          hidden={!banner.msg}
        >
          {banner.msg}
        </div>
        <CitationsTallies store={store} />
        <div class="cit-split flex-1 grid grid-cols-[232px_minmax(0,1fr)] min-h-0 overflow-hidden relative max-[700px]:flex-none max-[700px]:block max-[700px]:overflow-visible">
          <CitationsFacetsDrawer store={store} />
          <div class="cit-feed-pane flex flex-col min-w-0 min-h-0 bg-desk-shell">
            <CitationsToolbar
              store={store}
              shownCount={filtered.length}
              totalCount={s.report?.statements.length ?? 0}
            />
            <CitationsFeed store={store} statements={filtered} />
          </div>
        </div>
      </div>
    </section>
  );
}

export function createCitationsView(): ResearchViewModule {
  const store = new CitationsStore();
  return {
    id: 'citations',
    mount: (host, ctx, initialState) =>
      store.mount(ctx, initialState, () => mountIsland(host, <CitationsApp store={store} />)),
    unmount: () => store.unmount(),
    saveState: () => store.saveState(),
    handleEscape: () => store.handleEscape(),
    onDocumentMutated: (docId, deleted) => store.onDocumentMutated(docId, deleted)
  };
}
