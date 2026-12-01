import {
  computeCitationCoverage,
  coverageFromTallies,
  formatCitationCoverageNote,
  formatCitationCoverageSummary,
  formatStanceCount
} from '../../shared/citation-coverage.js';
import {
  VALID_CITATION_SECTIONS,
  type CitationReport,
  type CitationStance
} from '../../shared/citation-stance-types.js';
import { isZhLocale, readerLabel as t } from '../ui.js';
import {
  activeFacetCount,
  EMPTY_TALLIES,
  type SortMode,
  type SourceFilter,
  type YearFilter
} from './citations-model.js';
import type { CitationsStore } from './citations-state.js';
import { researchText as rt } from './labels.js';
import { STANCE_ITEMS, stanceText } from './reference-citations.js';

export const CIT_SELECT_CLS =
  'min-h-[30px] px-2 py-[3px] border border-border-strong rounded-sm bg-paper text-desk-ink text-xs';
const BAR_KEY: Record<CitationStance, string> = {
  supporting: 'sup',
  extending: 'ext',
  contrasting: 'con',
  mentioning: 'men',
  unclassified: 'unc'
};
const CHECK_ROW =
  'cit-check-row flex items-center gap-[7px] min-h-[26px] mobile:min-h-11 mobile:min-w-11 mobile:gap-2 text-[12.5px] cursor-pointer text-desk-ink';
const CHECK = 'cit-check flex-none size-[15px] mobile:size-6 m-0 accent-[var(--accent-solid)]';
const FACET_TITLE = 'cit-facet-title text-[11.5px] font-[680] text-muted';
const FACET_DRAWER =
  'cit-facets flex flex-col gap-2.5 min-h-0 overflow-auto overscroll-contain p-3 bg-paper border-0 border-e border-line max-[700px]:fixed max-[700px]:inset-x-0 max-[700px]:bottom-0 max-[700px]:top-auto max-[700px]:max-h-[78dvh] max-[700px]:z-25 max-[700px]:border-e-0 max-[700px]:border-t max-[700px]:border-line max-[700px]:rounded-t-md max-[700px]:shadow-dialog';
const SORTS: readonly [SortMode, string, string][] = [
  ['local', 'Local first', '本地反引优先'],
  ['newest', 'Newest', '最新优先'],
  ['influential', 'Influential', '高影响力优先'],
  ['contrasting', 'Contrasting first', '反驳优先']
];
type Opt = readonly [string, string];

function stanceMeta(report: CitationReport | null, zh: boolean) {
  const tl = report?.tallies ?? EMPTY_TALLIES;
  const cov = report
    ? (report.coverage ?? computeCitationCoverage(report.statements, report))
    : coverageFromTallies(EMPTY_TALLIES, false);
  const rows = STANCE_ITEMS.map(item => {
    const disp = formatStanceCount(item.key, tl[item.key], cov, zh);
    return { item, disp, label: `${stanceText(item.key)}: ${disp.detail}` };
  });
  return { tl, cov, rows };
}

function FacetSelect(p: {
  lbl: string;
  facet: string;
  val: string;
  opts: readonly Opt[];
  set: (v: string) => void;
}) {
  return (
    <label class="cit-facet-group grid gap-[5px] min-w-0">
      <span class={FACET_TITLE}>{p.lbl}</span>
      <select
        class={`cit-facet-select ${CIT_SELECT_CLS} w-full min-w-0 max-w-full box-border`}
        data-facet={p.facet}
        value={p.val}
        onChange={e => p.set(e.currentTarget.value)}
      >
        {p.opts.map(([v, txt]) => (
          <option key={v} value={v}>
            {txt}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CitationsTallies({ store }: { store: CitationsStore }) {
  const s = store.ui.value;
  const zh = isZhLocale();
  const { tl, cov, rows } = stanceMeta(s.report, zh);
  const note = s.report ? formatCitationCoverageNote(cov, s.report.degraded, zh) : '';
  const distSummary = rows.map(r => `${zh ? r.item.zh : r.item.en} ${r.disp.text}`);
  const distAria = zh
    ? `引用立场分布：${distSummary.join('，')}`
    : `Stance distribution: ${distSummary.join(', ')}`;
  return (
    <div class="cit-tallies-wrap flex-none px-3.5 py-2.5 border-0 border-b border-line bg-paper grid gap-2 max-[700px]:px-2.5 max-[700px]:py-2 max-[700px]:gap-1.5">
      <div
        class="cit-coverage flex items-baseline flex-wrap gap-x-3 gap-y-1 text-xs leading-[1.45]"
        hidden={!s.report}
        data-state={cov.coverageState}
        data-scope={cov.scope}
      >
        <span class="cit-coverage-summary font-semibold text-desk-ink tabular-nums">
          {formatCitationCoverageSummary(cov, zh, s.direction)}
        </span>
        <span class="cit-coverage-note text-muted tabular-nums" hidden={!note}>
          {note}
        </span>
      </div>
      <div class="cit-tallies flex items-center flex-wrap gap-1.5">
        {rows.map(({ item, disp, label }) => {
          const cntCls = disp.pending ? 'text-xs font-medium text-muted' : 'text-[13px]';
          return (
            <button
              key={item.key}
              type="button"
              class="cit-tally-btn inline-flex items-center gap-1.5 min-h-8 min-w-6 px-2.5 py-1 border rounded-sm text-[12.5px] font-semibold whitespace-nowrap aria-pressed:shadow-[0_0_0_2px_var(--focus-ring)] motion-safe:transition-colors motion-safe:duration-150"
              data-stance={item.key}
              data-pending={String(disp.pending)}
              aria-pressed={s.stances.includes(item.key) ? 'true' : 'false'}
              aria-label={label}
              title={label}
              onClick={() => store.toggle('stances', item.key)}
            >
              <span class="cit-tally-ico">{item.icon}</span>
              <span class="cit-tally-name">{t(item.en, item.zh)}</span>
              <strong class={`cit-tally-count tabular-nums ${cntCls}`}>{disp.text}</strong>
            </button>
          );
        })}
      </div>
      <div
        class="cit-dist-bar flex w-full h-2 rounded-pill overflow-hidden bg-surface-sunken gap-px"
        role="img"
        aria-label={distAria}
      >
        {STANCE_ITEMS.map(i => {
          const n = tl[i.key];
          if (!n || !tl.citationStatements) {
            return null;
          }
          const pct = Math.round((n / tl.citationStatements) * 100);
          const style = { flex: `${n} 0 0`, background: `var(--cit-${BAR_KEY[i.key]}-bar)` };
          return (
            <span
              key={i.key}
              class="cit-dist-seg"
              data-stance={i.key}
              style={style}
              title={`${stanceText(i.key)}: ${n} (${pct}%)`}
            />
          );
        })}
      </div>
    </div>
  );
}

export function CitationsFacetsDrawer({ store }: { store: CitationsStore }) {
  const s = store.ui.value;
  const { rows } = stanceMeta(s.report, isZhLocale());
  const hasFilters = activeFacetCount(s.filters, s.stances) > 0 || Boolean(s.filters.search.trim());
  const closeMob = () => store.setOverlay('mobileFiltersOpen', false);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && s.mobileFiltersOpen && window.innerWidth <= 700) {
      e.preventDefault();
      e.stopPropagation();
      store.setOverlay('mobileFiltersOpen', false, true);
    }
  };
  const all = rt.all();
  const secOpts: Opt[] = [
    ['', all],
    ...VALID_CITATION_SECTIONS.map((sec): Opt => [
      sec,
      sec === 'Unknown' ? t('Unknown', '未知') : sec
    ])
  ];
  const srcOpts: Opt[] = [
    ['all', all],
    ['local', t('★ Local Offline Back-Citations', '★ 本地离线反引')],
    ['external', t('External', '外部来源')]
  ];
  const yrOpts: Opt[] = [
    ['all', all],
    ['2y', t('Last 2Y', '近 2 年')],
    ['5y', t('Last 5Y', '近 5 年')]
  ];
  const setClear = (el: HTMLButtonElement | null) => {
    store.refs.clear = el ?? undefined;
  };
  const setSec = (section: string) => store.patchFilters({ section });
  const setSrc = (v: string) => store.patchFilters({ source: v as SourceFilter });
  const setYr = (v: string) => store.patchFilters({ yearRange: v as YearFilter });
  return (
    <>
      <div
        class="cit-facets-backdrop hidden max-[700px]:block max-[700px]:fixed max-[700px]:inset-0 max-[700px]:z-24 max-[700px]:bg-backdrop"
        hidden={!s.mobileFiltersOpen}
        onClick={closeMob}
      />
      <aside
        class={s.mobileFiltersOpen ? FACET_DRAWER : `${FACET_DRAWER} max-[700px]:hidden`}
        aria-label={t('Citation filters', '引用筛选')}
        onKeyDown={onKey}
      >
        <div class="cit-facets-head hidden max-[700px]:flex items-center justify-between pb-1.5 border-0 border-b border-line">
          <strong>{t('Filters', '筛选条件')}</strong>
          <button
            type="button"
            class="icon-btn cit-facets-close"
            aria-label={t('Close filters', '关闭筛选')}
            onClick={closeMob}
          >
            ×
          </button>
        </div>
        <div class="cit-facet-group grid gap-[5px] min-w-0">
          <div class={FACET_TITLE}>{t('Citation Type', '引用立场')}</div>
          {rows.map(({ item, disp, label }) => {
            const cntCls = disp.pending ? 'text-xs font-medium' : 'text-[11.5px]';
            return (
              <label key={item.key} class={CHECK_ROW}>
                <input
                  type="checkbox"
                  class={CHECK}
                  data-stance={item.key}
                  checked={s.stances.includes(item.key)}
                  onChange={() => store.toggle('stances', item.key)}
                />
                <span class="cit-check-label flex-1 min-w-0">{`${item.icon} ${t(item.en, item.zh)}`}</span>
                <span
                  class={`cit-facet-count flex-none tabular-nums text-muted ${cntCls}`}
                  data-pending={String(disp.pending)}
                  title={label}
                >
                  {disp.text}
                </span>
              </label>
            );
          })}
        </div>
        <FacetSelect
          lbl={t('Section', '章节')}
          facet="section"
          val={s.filters.section}
          opts={secOpts}
          set={setSec}
        />
        <FacetSelect
          lbl={t('Source', '来源')}
          facet="source"
          val={s.filters.source}
          opts={srcOpts}
          set={setSrc}
        />
        <label class={`${CHECK_ROW} cit-self-row`}>
          <input
            type="checkbox"
            class={CHECK}
            data-facet="excludeSelf"
            checked={s.filters.excludeSelf}
            onChange={e => store.patchFilters({ excludeSelf: e.currentTarget.checked })}
          />
          <span class="cit-check-label flex-1 min-w-0">
            {t('Exclude self-citations', '排除自引')}
          </span>
        </label>
        <FacetSelect
          lbl={t('Year', '年份')}
          facet="year"
          val={s.filters.yearRange}
          opts={yrOpts}
          set={setYr}
        />
        <button
          ref={setClear}
          type="button"
          class="btn cit-clear-btn justify-center mt-0.5"
          hidden={!hasFilters}
          onClick={store.resetFilters}
        >
          {t('Clear filters', '重置筛选')}
        </button>
      </aside>
    </>
  );
}

export function CitationsToolbar(p: {
  store: CitationsStore;
  shownCount: number;
  totalCount: number;
}) {
  const s = p.store.ui.value;
  const setSearch = (el: HTMLInputElement | null) => {
    p.store.refs.search = el ?? undefined;
  };
  const match = s.report
    ? t(`Showing ${p.shownCount} / ${p.totalCount}`, `显示 ${p.shownCount} / ${p.totalCount} 条`)
    : '';
  return (
    <div class="cit-toolbar flex items-center flex-wrap gap-2 px-3.5 py-2 border-0 border-b border-line bg-paper flex-none max-[700px]:px-2.5 max-[700px]:py-2 max-[700px]:gap-1.5">
      <input
        ref={setSearch}
        type="search"
        class="search cit-search-input flex-1 min-w-[160px] min-h-8 px-2.5 py-1 text-[12.5px]"
        value={s.filters.search}
        aria-label={t('Search citation snippets', '搜索引用片段')}
        placeholder={t('Search snippets or titles…', '搜索引句内容或论文标题…')}
        onInput={e => p.store.patchFilters({ search: e.currentTarget.value })}
      />
      <select
        class={`cit-sort-select ${CIT_SELECT_CLS}`}
        aria-label={t('Sort citations', '排序方式')}
        value={s.filters.sort}
        onChange={e => p.store.patchFilters({ sort: e.currentTarget.value as SortMode })}
      >
        {SORTS.map(([v, en, zh]) => (
          <option key={v} value={v}>
            {t(en, zh)}
          </option>
        ))}
      </select>
      <span class="cit-match-count text-xs text-muted tabular-nums whitespace-nowrap">{match}</span>
    </div>
  );
}
