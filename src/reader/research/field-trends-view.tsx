import { useLayoutEffect, useRef } from 'preact/hooks';
import type { TrendSort, TrendSource, TrendWindow } from '../../shared/research-types.js';
import { readerLabel as t } from '../ui.js';
import { mountIsland } from '../ui-kit/mount.js';
import { FieldTrendsChartStage } from './field-trends-chart.js';
import { FieldTrendsDrilldownPanel } from './field-trends-drilldown.js';
import { FieldTrendsMatrix } from './field-trends-matrix.js';
import { yn } from './field-trends-model.js';
import { FieldTrendsStore } from './field-trends-state.js';
import { infoTip } from './icons.js';
import { researchText } from './labels.js';
import { formatCachedAt, formatDegradedSources } from './paper-intake.js';
import type { ResearchViewModule } from './state.js';

const STARTERS = ['LLM inference', 'GLP-1'] as const;
const WINDOWS: readonly TrendWindow[] = [3, 5, 8];
const PR =
  'aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold';
const EX =
  'aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] aria-expanded:font-semibold';
const TR = 'motion-safe:transition-colors motion-safe:duration-150';
const PILL_BASE = 'ft-pill flex-none px-2 py-1 rounded-pill border text-xs';
const PILL = `${PILL_BASE} border-line bg-paper text-desk-ink whitespace-nowrap`;
const CACHE = `${PILL_BASE} is-cache border-[var(--quote-border)] bg-lavender text-purple whitespace-nowrap`;
const WARN = `${PILL_BASE} is-warn border-warn-border bg-warn-bg text-warn whitespace-normal max-[700px]:whitespace-nowrap`;
const SEL =
  'ft-select flex-none min-h-[30px] mobile:min-h-11 px-2 py-[3px] border border-border-strong rounded-sm bg-paper text-desk-ink text-xs';
const EMPTY =
  'max-w-[520px] my-12 mx-auto px-5 py-6 text-center grid justify-items-center gap-4 text-muted';

function SegGroup<T extends string | number>(p: {
  label: string;
  extra?: string;
  attr: 'data-metric' | 'data-window' | 'data-view-mode';
  value: T;
  items: readonly [T, string][];
  onSelect: (v: T) => void;
}) {
  return (
    <div
      class={`ft-seg inline-flex items-center gap-1 p-1 border border-line rounded-sm bg-surface-sunken ${p.extra ?? ''}`}
      role="group"
      aria-label={p.label}
    >
      {p.items.map(([v, text]) => (
        <button
          key={String(v)}
          type="button"
          class={`btn ft-seg-btn flex-none min-h-6 mobile:min-h-11 px-2 py-1 border-transparent bg-transparent rounded-sm text-xs whitespace-nowrap ${TR} ${PR}`}
          {...{ [p.attr]: String(v) }}
          aria-pressed={yn(p.value === v)}
          onClick={() => p.onSelect(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

function MetaBar({ store, count }: { store: FieldTrendsStore; count: number }) {
  const s = store.ui.value;
  const raw = s.rawResult;
  if (!raw || s.loading || s.errorText) {
    return <div class="ft-meta-bar" hidden />;
  }
  const lastY = raw.years.at(-1);
  const ytd = raw.ytdYear !== null && lastY === raw.ytdYear ? '*' : '';
  const span = raw.years.length ? `${raw.years[0]}–${lastY}${ytd}` : '';
  const miss = raw.missingRequestedYears ?? [];
  return (
    <div class="ft-meta-bar flex items-center justify-between flex-wrap gap-2 px-3 py-1 border-0 border-t border-line bg-surface-sunken text-xs text-muted max-[700px]:flex-nowrap max-[700px]:justify-start max-[700px]:overflow-x-auto max-[700px]:px-2 max-[700px]:py-0 max-[700px]:[scrollbar-width:none]">
      <div class="ft-meta-pills flex items-center flex-wrap gap-2 min-w-0 max-[700px]:flex-none max-[700px]:flex-nowrap">
        <span class={PILL}>{t(`${count} topics · ${span}`, `${count} 个子方向 · ${span}`)}</span>
        {raw.fromCache && <span class={CACHE}>{formatCachedAt(raw.cachedAt)}</span>}
        {miss.length > 0 && (
          <>
            <span class={`${WARN} ft-missing-pill`}>{researchText.missingYearsNotice(miss)}</span>
            <button
              type="button"
              class={`btn ft-retry-missing-btn flex-none min-h-7 mobile:min-h-11 px-3 py-1 rounded-pill text-xs font-semibold text-warn border-warn-border bg-paper whitespace-nowrap hover:enabled:bg-warn-bg ${TR}`}
              disabled={s.retryingMissing}
              onClick={() => void store.retryMissingYears(miss)}
            >
              {s.retryingMissing ? researchText.retryingMissing() : researchText.retryMissing()}
            </button>
          </>
        )}
        {raw.degraded.length > 0 && <span class={WARN}>{formatDegradedSources(raw.degraded)}</span>}
      </div>
    </div>
  );
}

function TrendsBody(p: {
  store: FieldTrendsStore;
  rows: ReturnType<FieldTrendsStore['visibleRows']>;
}) {
  const { store, rows } = p;
  const s = store.ui.value;
  if (s.loading || s.errorText || (s.rawResult && !rows.length)) {
    const allCov = Boolean(s.rawResult && s.blindSpotsOnly && s.rawResult.topics.length);
    let msg = s.errorText;
    if (s.loading) {
      msg = t('Analyzing field trends…', '正在聚合研究趋势…');
    } else if (!msg) {
      msg = allCov
        ? t(
            'All matching topics already have papers in your library.',
            '当前匹配的子方向均已有本地文献覆盖。'
          )
        : t(
            'No subtopics matched this query and time window.',
            '该查询和时间窗下未聚合到子方向数据。'
          );
    }
    return (
      <div class={`ft-empty ${EMPTY}`}>
        {s.loading ? msg : <p>{msg}</p>}
        {s.errorText && (
          <button type="button" class="btn primary" onClick={() => void store.runQuery(s.query)}>
            {t('Retry', '重试')}
          </button>
        )}
        {!s.loading && !s.errorText && allCov && (
          <button type="button" class="btn" onClick={() => store.patch({ blindSpotsOnly: false })}>
            {t('Show all topics', '显示全部子方向')}
          </button>
        )}
      </div>
    );
  }
  if (!s.rawResult) {
    return (
      <div class={`ft-idle ${EMPTY}`}>
        <h2 class="ft-idle-title m-0 text-desk-ink [text-wrap:balance]">
          {t('Scan subtopic momentum across years', '跨年份扫描细分研究方向热度')}
        </h2>
        <div class="ft-starters flex items-center justify-center flex-wrap gap-2">
          {STARTERS.map(topic => (
            <button
              key={topic}
              type="button"
              class="btn ft-starter-chip flex-none rounded-pill px-4 py-2 font-semibold text-purple border-[var(--quote-border)] bg-lavender"
              onClick={() => void store.runQuery(topic)}
            >
              {topic}
            </button>
          ))}
        </div>
      </div>
    );
  }
  return s.viewMode === 'chart' ? (
    <FieldTrendsChartStage store={store} rows={rows} />
  ) : (
    <FieldTrendsMatrix store={store} rows={rows} />
  );
}

function FieldTrendsApp({ store }: { store: FieldTrendsStore }) {
  const s = store.ui.value;
  const [tipRef, scrollRef] = [useRef<HTMLSpanElement>(null), useRef<HTMLDivElement>(null)];
  const title = t('Field Trends', '研究趋势');

  useLayoutEffect(() => {
    const tipHost = tipRef.current;
    tipHost?.replaceChildren(infoTip(researchText.trendsGuide(), title));
    store.setMatrixScrollEl(scrollRef.current);
    return () => {
      store.setMatrixScrollEl(null);
      tipHost?.replaceChildren();
    };
  }, [store, title]);

  const rows = store.visibleRows();
  const drillOpen = Boolean(s.drill);
  const reQuery = (patch: Partial<typeof s>) => {
    store.patch(patch);
    if (s.query.trim()) {
      void store.runQuery(s.query);
    }
  };

  return (
    <section
      class="ft-view mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-h-11 mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-w-11"
      aria-label={title}
    >
      <div class="ft-top" data-filters-open={yn(s.filtersOpen)}>
        <form
          class="ft-search-row flex items-center gap-1.5 px-3 pt-2 pb-1.5 max-[700px]:px-2 max-[700px]:py-1"
          onSubmit={e => {
            e.preventDefault();
            void store.runQuery(s.query);
          }}
        >
          <input
            type="search"
            class="search ft-query-input flex-1 min-w-0 min-h-8 mobile:min-h-11 px-2.5 py-1 text-[13px]"
            value={s.query}
            aria-label={t('Research field query', '研究领域查询')}
            placeholder={t(
              'Field or topic, e.g. LLM inference, GLP-1…',
              '输入研究领域或主题关键词…'
            )}
            onInput={e => store.patch({ query: e.currentTarget.value })}
          />
          <button
            type="submit"
            class="btn primary ft-submit-btn flex-none min-h-8 mobile:min-h-11 px-3.5"
            disabled={s.loading}
          >
            {t('Analyze', '分析')}
          </button>
          <button
            type="button"
            class={`btn ft-filters-toggle hidden max-[700px]:inline-flex max-[700px]:px-2.5 ${EX}`}
            aria-expanded={yn(s.filtersOpen)}
            onClick={() => store.patch({ filtersOpen: !s.filtersOpen })}
          >
            {t('Filters', '筛选')}
          </button>
          <span ref={tipRef} class="contents" />
        </form>
        <div
          class={`ft-filters flex items-center flex-wrap gap-1.5 px-3 pb-2 max-[700px]:px-2 max-[700px]:pt-1.5 max-[700px]:pb-2 max-[700px]:border-0 max-[700px]:border-t max-[700px]:border-line ${s.filtersOpen ? '' : 'max-[700px]:hidden'}`}
        >
          <select
            class={`${SEL} ft-source`}
            aria-label={t('Data source', '数据源')}
            value={s.source}
            onChange={e => reQuery({ source: e.currentTarget.value as TrendSource })}
          >
            <option value="openalex">OpenAlex</option>
            <option value="europepmc">Europe PMC</option>
            <option value="all">{researchText.all()}</option>
          </select>
          <SegGroup
            label={t('Trend metric', '趋势指标')}
            attr="data-metric"
            value={s.metric}
            items={[
              ['volume', t('Volume', '发文量')],
              ['growth', t('Growth', '增速')],
              ['citations', t('Citations', '引文热度')]
            ]}
            onSelect={metric => store.patch({ metric })}
          />
          <select
            class={`${SEL} ft-sort`}
            aria-label={t('Sort topics', '子方向排序')}
            value={s.sort}
            onChange={e => store.patch({ sort: e.currentTarget.value as TrendSort })}
          >
            <option value="fastest_growing">{t('Fastest Growing', '最快增长')}</option>
            <option value="hottest">{t('Hottest', '最热')}</option>
            <option value="blind_spots_first">{t('Unmatched First', '未匹配优先')}</option>
          </select>
          <SegGroup
            label={t('Time window', '时间窗口')}
            attr="data-window"
            value={s.windowYears}
            items={WINDOWS.map(w => [w, `${w}Y`])}
            onSelect={w => s.windowYears !== w && reQuery({ windowYears: w })}
          />
          <button
            type="button"
            class={`btn ft-blind-btn flex-none min-h-8 mobile:min-h-11 px-3 py-1 text-xs whitespace-nowrap ${TR} ${PR}`}
            aria-pressed={yn(s.blindSpotsOnly)}
            onClick={() => store.patch({ blindSpotsOnly: !s.blindSpotsOnly })}
          >
            {researchText.blindSpot()}
          </button>
          <SegGroup
            label={t('Display mode', '显示视图')}
            extra="ft-view-seg ms-auto max-[700px]:ms-0"
            attr="data-view-mode"
            value={s.viewMode}
            items={[
              ['chart', researchText.chartView()],
              ['matrix', researchText.matrixView()]
            ]}
            onSelect={viewMode => store.patch({ viewMode })}
          />
        </div>
        <MetaBar store={store} count={rows.length} />
      </div>
      <div
        class={`ft-split grid min-h-0 overflow-hidden relative ${drillOpen ? 'grid-cols-[minmax(0,1fr)_380px] max-[1220px]:grid-cols-[minmax(0,1fr)_340px] max-[700px]:grid-cols-[minmax(0,1fr)]' : 'grid-cols-[minmax(0,1fr)]'}`}
        data-drill-open={yn(drillOpen)}
      >
        <div class="ft-matrix-pane col-start-1 row-start-1 flex flex-col min-w-0 min-h-0 bg-paper">
          <div
            ref={scrollRef}
            class="ft-matrix-scroll flex-1 min-w-0 min-h-0 overflow-auto overscroll-contain"
          >
            <TrendsBody store={store} rows={rows} />
          </div>
        </div>
        <FieldTrendsDrilldownPanel store={store} />
      </div>
    </section>
  );
}

export function createFieldTrendsView(): ResearchViewModule {
  const store = new FieldTrendsStore();
  let unmountView: (() => void) | undefined;
  return {
    id: 'field-trends',
    mount(host, ctx, initialState) {
      store.mount(ctx, initialState);
      unmountView = mountIsland(host, <FieldTrendsApp store={store} />);
    },
    unmount() {
      store.unmount();
      unmountView?.();
      unmountView = undefined;
    },
    saveState: () => store.saveState(),
    handleEscape: () => store.handleEscape(),
    onDocumentMutated: (docId, deleted) => store.onDocumentMutated(docId, deleted)
  };
}
