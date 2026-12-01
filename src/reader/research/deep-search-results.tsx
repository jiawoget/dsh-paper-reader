import { useLayoutEffect, useRef } from 'preact/hooks';
import { readerLabel as t } from '../ui.js';
import {
  CandidateCard,
  DegradedHost,
  DS as C,
  OverviewBody,
  SaturationChart
} from './deep-search-card.js';
import { emptyCopy, resolveStatus, STAGE_LABELS } from './deep-search-model.js';
import type { DeepSearchStore } from './deep-search-state.js';
import { researchText } from './labels.js';

const L = {
  empty:
    'ds-empty max-w-[480px] mx-auto my-9 text-center grid justify-items-center gap-2 text-muted',
  warn: 'ds-partial-banner flex items-center justify-between flex-wrap gap-2 px-3 py-2 rounded-sm text-xs border border-warn-border bg-warn-bg text-warn',
  stop: 'btn ds-stop-btn border-danger-border text-danger bg-danger-bg font-[650]',
  round: `ds-round-pill ${C.pill} bg-lavender text-purple border border-[var(--quote-border)]`,
  batch: `ds-batch-bar ${C.row} px-3 py-2 border border-line rounded-sm bg-paper`
};

export function DeepSearchTelemetry({ store }: { store: DeepSearchStore }) {
  const tel = store.tel.value;
  const kpis = [
    ['evaluated', t('Papers evaluated', '已评估文献'), String(tel.evaluated)],
    ['matched', t('Matches found', '高相关命中'), String(tel.matched)],
    ['stage', t('Current stage', '当前阶段'), STAGE_LABELS[tel.stage]()]
  ] as const;
  return (
    <div class={`ds-telemetry ${C.wrap}`}>
      <div class="ds-tel-banner flex items-start gap-2.5 px-3.5 py-3 rounded-md bg-paper">
        <span class={L.round}>
          {t(`Round ${tel.round} / ${tel.totalRounds}`, `第 ${tel.round} / ${tel.totalRounds} 轮`)}
        </span>
        <p class="ds-tel-query m-0 text-sm font-semibold leading-[1.45] [overflow-wrap:anywhere]">
          {store.ui.value.query}
        </p>
        <DegradedHost sources={tel.degraded} store={store} />
      </div>
      <div class="ds-tel-msg text-muted text-[13px]" role="status">
        {tel.message || STAGE_LABELS[tel.stage]()}
      </div>
      <div class="ds-kpi-grid grid grid-cols-3 max-[700px]:grid-cols-1 gap-2.5">
        {kpis.map(([key, lbl, val]) => (
          <div key={key} class="ds-kpi grid gap-1 px-3.5 py-3 rounded-md bg-paper" data-kpi={key}>
            <span class="ds-kpi-lbl text-xs text-muted">{lbl}</span>
            <strong class="ds-kpi-val">{val}</strong>
          </div>
        ))}
      </div>
      <section class={`ds-curve-card ${C.card}`}>
        <h2 class="ds-curve-title text-balance">
          {t('Discovery & Saturation Curve', '发现与饱和度曲线')}
        </h2>
        <SaturationChart curve={tel.curve} totalRounds={tel.totalRounds} />
      </section>
      <div class="ds-tel-actions flex justify-start">
        <button type="button" class={L.stop} onClick={store.stopAndKeepPartial}>
          {t('Stop & keep partial results', '停止并保留已有结果')}
        </button>
      </div>
    </div>
  );
}

export function DeepSearchResults({ store }: { store: DeepSearchStore }) {
  const s = store.ui.value;
  const res = s.result;
  const jump = store.jump.value;
  const selAllRef = useRef<HTMLInputElement>(null);
  const visible = res
    ? res.candidates
        .map((cand, i) => ({ cand, rank: i + 1 }))
        .filter(x => !s.activeCat || x.cand.category === s.activeCat)
    : [];
  const visIds = visible.map(x => x.cand.id);
  const allChk = visible.length > 0 && visible.every(x => s.selected.includes(x.cand.id));
  const someChk = !allChk && visible.some(x => s.selected.includes(x.cand.id));

  useLayoutEffect(() => {
    if (selAllRef.current) {
      selAllRef.current.indeterminate = someChk;
    }
  }, [someChk]);

  useLayoutEffect(() => {
    const card = jump
      ? store.bodyEl?.querySelector<HTMLElement>(`.ds-card[data-rank="${jump.rank}"]`)
      : null;
    if (!card) {
      return;
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    if (!reduced && typeof card.animate === 'function') {
      const kf = [
        { boxShadow: '0 0 0 0px var(--focus-ring)' },
        { boxShadow: '0 0 0 3px var(--focus-ring)', offset: 0.35 },
        { boxShadow: '0 0 0 2px var(--focus-ring)' }
      ];
      card.animate(kf, { duration: 360, easing: 'ease-out' });
    }
    card.focus({ preventScroll: true });
  }, [jump, store]);

  if (!res) {
    return null;
  }
  const status = resolveStatus(res);
  const goScope = () => store.patch({ mode: 'scoping' });
  const retry = () => void store.startSearch(false);
  if (!res.candidates.length) {
    const [title, desc] = emptyCopy(res, status);
    return (
      <div class={`ds-results ${C.wrap}`}>
        <div class={L.empty}>
          <h2 class="ds-empty-title text-balance text-desk-ink">{title}</h2>
          <p class="ds-empty-desc m-0 text-[13px]">{desc}</p>
          {status !== 'complete' && <DegradedHost sources={res.degraded} store={store} />}
          <div class="ds-empty-actions flex flex-wrap justify-center gap-2 mt-1">
            {status === 'complete' ? (
              <button type="button" class="btn primary ds-broaden-btn" onClick={goScope}>
                {t('Broaden scope', '放宽检索范围')}
              </button>
            ) : (
              <>
                <button type="button" class="btn primary ds-retry-btn" onClick={retry}>
                  {researchText.reviewDraftRetry()}
                </button>
                <button type="button" class="btn" onClick={goScope}>
                  {t('Edit scope', '修改范围')}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
  const ex = res.excludedByConstraints ?? 0;
  const exNote = ex > 0 ? t(` · ${ex} excluded`, ` · 排除 ${ex} 篇`) : '';
  const satTxt =
    t(
      `${res.roundsCompleted} rounds · ${res.totalEvaluated} evaluated · ${res.candidates.length} matches`,
      `${res.roundsCompleted} 轮 · 评估 ${res.totalEvaluated} 篇 · 命中 ${res.candidates.length} 篇`
    ) + exNote;
  const noUnsaved =
    s.batchSaving || !res.candidates.some(c => s.selected.includes(c.id) && !c.inLibrary);
  const noSel = s.sendingReview || !res.candidates.some(c => s.selected.includes(c.id));
  const onSelAll = (e: Event) =>
    store.toggle('selected', visIds, (e.currentTarget as HTMLInputElement).checked);
  const onTop = () => store.patch({ selected: visIds.slice(0, 5) });
  const onSave = () => void store.batchSaveSelected();
  const onRev = () => void store.sendToReviewTable();
  const onMap = () => store.openInCitationMap();
  const partialTxt =
    status === 'stopped'
      ? t(
          `Stopped early: showing ${res.candidates.length} partial matches.`,
          `已提前停止，保留 ${res.candidates.length} 篇部分命中结果。`
        )
      : t(
          `Partial source failure (${res.degraded.join(', ')}); results may be incomplete.`,
          `部分检索源失败（${res.degraded.join('、')}），结果可能不完整。`
        );

  return (
    <div class={`ds-results ${C.wrap}`}>
      {(status === 'stopped' || status === 'partial_failure') && (
        <div class={L.warn} role="status">
          <span>{partialTxt}</span>
          <div class={`ds-partial-actions ${C.row}`}>
            {status === 'stopped' ? (
              <button type="button" class="btn" onClick={goScope}>
                {t('Back to scope', '返回修改范围')}
              </button>
            ) : (
              <DegradedHost sources={res.degraded} store={store} />
            )}
            <button type="button" class="btn primary ds-retry-btn" onClick={retry}>
              {researchText.reviewDraftRetry()}
            </button>
          </div>
        </div>
      )}
      <section class={`ds-overview-card ${C.card}`}>
        <div class="ds-ov-head flex items-center justify-between flex-wrap gap-2">
          <h2 class="ds-ov-title text-balance">{t('Executive Overview', '综述概览')}</h2>
          <div class={`ds-ov-meta ${C.row}`}>
            <span class={`ds-sat-pill ${C.tag}`}>{satTxt}</span>
            {status !== 'partial_failure' && <DegradedHost sources={res.degraded} store={store} />}
            <button type="button" class="btn ds-watch-search-btn" onClick={store.watchCurrent}>
              {t('+ Watch this search', '+ 追踪此检索')}
            </button>
          </div>
        </div>
        <OverviewBody
          markdown={res.overview}
          maxRank={res.candidates.length}
          onJump={store.jumpToRank}
        />
        {res.saturationCurve.length > 0 && (
          <SaturationChart curve={res.saturationCurve} totalRounds={res.roundsCompleted} compact />
        )}
      </section>
      <div
        class={`ds-cat-bar ${C.row}`}
        role="group"
        aria-label={t('Filter by category', '按主题分类筛选')}
      >
        <button
          type="button"
          class={`ds-cat-chip ${C.chip}`}
          data-cat=""
          aria-pressed={s.activeCat ? 'false' : 'true'}
          onClick={() => store.patch({ activeCat: '' })}
        >
          {t(`All (${res.candidates.length})`, `全部 (${res.candidates.length})`)}
        </button>
        {res.categories.map(cat => {
          const cnt = res.candidates.filter(c => c.category === cat).length;
          const on = s.activeCat === cat;
          const pick = () => store.patch({ activeCat: on ? '' : cat });
          return cnt ? (
            <button
              key={cat}
              type="button"
              class={`ds-cat-chip ${C.chip}`}
              data-cat={cat}
              aria-pressed={on ? 'true' : 'false'}
              onClick={pick}
            >
              {`${cat} (${cnt})`}
            </button>
          ) : null;
        })}
      </div>
      <div class={L.batch}>
        <label class={`${C.sel} me-auto`}>
          <input
            ref={selAllRef}
            type="checkbox"
            class={C.chk}
            checked={allChk}
            onChange={onSelAll}
          />
          <span class="ds-sel-count">
            {t(`${s.selected.length} selected`, `已选 ${s.selected.length} 篇`)}
          </span>
        </label>
        <button
          type="button"
          class="btn ds-select-top-btn"
          disabled={s.sendingReview || !visible.length}
          onClick={onTop}
        >
          {t('Select top 5', '选前 5 篇')}
        </button>
        <button type="button" class="btn ds-batch-save-btn" disabled={noUnsaved} onClick={onSave}>
          {researchText.importSelected()}
        </button>
        <button type="button" class="btn primary ds-to-review-btn" disabled={noSel} onClick={onRev}>
          {t('Send selected to Review', '将已选送入筛选表')}
        </button>
        <button type="button" class="btn ds-to-map-btn" onClick={onMap}>
          {t('Open in Citation Map', '在引文脉络中查看')}
        </button>
      </div>
      <div class="ds-cards grid gap-1">
        {visible.map(({ cand, rank }) => (
          <CandidateCard key={cand.id} cand={cand} rank={rank} store={store} />
        ))}
      </div>
    </div>
  );
}
