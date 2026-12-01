import type {
  DeepSearchCandidate,
  DeepSearchCompletionStatus,
  DeepSearchHardFilters,
  DeepSearchProgressEvent,
  DeepSearchQuestion,
  DeepSearchResult,
  DeepSearchRoundMetric,
  DeepSearchStage
} from '../../shared/deep-search-types.js';
import type { GraphPaper } from '../../shared/types.js';
import { readerLabel as t } from '../ui.js';

export type DeepSearchMode = 'scoping' | 'telemetry' | 'results';

export const STAGE_LABELS: Record<DeepSearchStage, () => string> = {
  decompose: () => t('Decomposing', '拆解问题'),
  recall: () => t('Recalling', '多源召回'),
  score: () => t('Scoring', '相关性评估'),
  expand: () => t('Expanding', '扩词与引文滚雪球'),
  overview: () => t('Synthesizing', '生成综述')
};

export const emptyTel = (totalRounds = 2, msg = '') => ({
  round: 1,
  totalRounds,
  stage: 'decompose' as DeepSearchStage,
  evaluated: 0,
  matched: 0,
  message: msg,
  curve: [] as DeepSearchRoundMetric[],
  degraded: [] as string[],
  candidates: [] as DeepSearchCandidate[]
});

export const emptyUi = () => ({
  mode: 'scoping' as DeepSearchMode,
  query: '',
  rounds: 2 as 2 | 3,
  clarifying: false,
  sendingReview: false,
  batchSaving: false,
  activeCat: '',
  unread: 0,
  wlOpen: false,
  questions: [] as DeepSearchQuestion[],
  answers: {} as Record<string, string>,
  hardFilters: {} as DeepSearchHardFilters,
  result: null as DeepSearchResult | null,
  selected: [] as string[],
  expanded: [] as string[],
  saving: [] as string[]
});

export type TelemetryState = ReturnType<typeof emptyTel>;
export type DsUiState = ReturnType<typeof emptyUi>;
export type SavedDeepSearchState = Partial<DsUiState> & {
  selectedIds?: string[];
  expandedAbs?: string[];
  scrollTop?: number;
};

export const seedOf = (p: GraphPaper): string =>
  p.openAlexId || p.doi || (p.arxivId ? `arXiv:${p.arxivId}` : p.s2Id || p.title);

export const editIds = (cur: readonly string[], ids: readonly string[], on?: boolean): string[] => {
  const s = new Set(cur);
  for (const id of ids) {
    if (on ?? !s.has(id)) {
      s.add(id);
    } else {
      s.delete(id);
    }
  }
  return [...s];
};

export const activeHardFilters = (hf: DeepSearchHardFilters): DeepSearchHardFilters | undefined =>
  hf.excludeSurveys || hf.peerReviewedOnly
    ? {
        ...(hf.excludeSurveys ? { excludeSurveys: true } : {}),
        ...(hf.peerReviewedOnly ? { peerReviewedOnly: true } : {})
      }
    : undefined;

export function buildSearchPayload(
  s: DsUiState,
  query: string,
  locale: 'en' | 'zh',
  skip: boolean
) {
  const clean = skip
    ? []
    : Object.entries(s.answers)
        .map(([k, v]) => [k, v.trim()] as const)
        .filter(([, v]) => v);
  const hardFilters = activeHardFilters(s.hardFilters);
  return {
    query,
    locale,
    ...(clean.length ? { answers: Object.fromEntries(clean) } : {}),
    ...(hardFilters ? { hardFilters } : {}),
    rounds: s.rounds,
    maxResults: 25
  };
}

export function buildPartial(query: string, tel: TelemetryState): DeepSearchResult {
  const cats = new Map<string, number>();
  for (const c of tel.candidates) {
    if (c.category) {
      cats.set(c.category, (cats.get(c.category) ?? 0) + 1);
    }
  }
  const top = tel.candidates
    .slice(0, 5)
    .map((c, i) => `- [#${i + 1}] **${c.title}** — ${c.rationale}`);
  return {
    query,
    overview:
      top.join('\n') ||
      t('No papers had finished scoring before stop.', '停止前尚未完成首批文献评分。'),
    categories: [...cats.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => k)
      .slice(0, 8),
    candidates: [...tel.candidates],
    roundsCompleted: tel.curve.length || tel.round,
    totalEvaluated: tel.evaluated,
    saturationCurve: tel.curve.map(m => ({ ...m })),
    degraded: [...tel.degraded],
    aborted: true,
    completionStatus: 'stopped',
    excludedByConstraints: 0
  };
}

export function parseProgress(cur: TelemetryState, raw: string): TelemetryState | undefined {
  try {
    const ev = JSON.parse(raw) as DeepSearchProgressEvent;
    if (ev.type !== 'progress') {
      return undefined;
    }
    const { round, totalRounds, stage, evaluatedCount: evaluated, matchedCount: matched } = ev;
    return {
      round,
      totalRounds,
      stage,
      evaluated,
      matched,
      message: ev.message,
      curve: ev.saturationCurve ?? cur.curve,
      degraded: ev.degraded ?? cur.degraded,
      candidates: ev.candidates ?? cur.candidates
    };
  } catch {
    return undefined;
  }
}

export function restoreSavedUi(sv: SavedDeepSearchState, unread: number): DsUiState {
  return {
    ...emptyUi(),
    unread,
    mode: sv.mode === 'results' && sv.result ? 'results' : 'scoping',
    query: sv.query ?? '',
    rounds: sv.rounds === 3 ? 3 : 2,
    hardFilters: sv.hardFilters ? { ...sv.hardFilters } : {},
    questions: Array.isArray(sv.questions) ? sv.questions : [],
    answers: sv.answers ? { ...sv.answers } : {},
    result: sv.result ?? null,
    activeCat: sv.activeCat ?? '',
    selected: [...(sv.selectedIds ?? [])],
    expanded: [...(sv.expandedAbs ?? [])]
  };
}

export function serializeState(
  s: DsUiState,
  tel: TelemetryState,
  scrollTop: number
): SavedDeepSearchState {
  const partial = s.mode === 'telemetry' && tel.candidates.length > 0;
  let mode = s.mode;
  if (s.mode === 'telemetry') {
    mode = partial ? 'results' : 'scoping';
  }
  return {
    mode,
    query: s.query,
    rounds: s.rounds,
    hardFilters: { ...s.hardFilters },
    questions: s.questions.map(q => ({ ...q, options: [...q.options] })),
    answers: { ...s.answers },
    result: partial ? buildPartial(s.query, tel) : s.result,
    activeCat: s.activeCat,
    selectedIds: [...s.selected],
    expandedAbs: [...s.expanded],
    scrollTop
  };
}

export function reviewFailureToast(savedCount: number, failedCount: number): string {
  return savedCount
    ? t(
        `Saved ${savedCount} paper(s); ${failedCount} failed and remain selected to retry.`,
        `已入库 ${savedCount} 篇；${failedCount} 篇失败并保持勾选，可直接重试。`
      )
    : t(
        'Could not save selected papers. They remain selected to retry.',
        '所选文献入库失败，已保持勾选以便重试。'
      );
}

export const resolveStatus = (res: DeepSearchResult): DeepSearchCompletionStatus => {
  if (res.completionStatus) {
    return res.completionStatus;
  }
  if (res.aborted) {
    return 'stopped';
  }
  return res.degraded.length ? 'partial_failure' : 'complete';
};

export function emptyCopy(res: DeepSearchResult, st: DeepSearchCompletionStatus): [string, string] {
  if (st === 'complete') {
    const n = res.excludedByConstraints ?? 0;
    const d1 = t(
      `${n} paper(s) were excluded by hard constraints. Adjust constraints or broaden your question.`,
      `有 ${n} 篇文献因不满足硬性约束被排除，可调整约束或放宽研究问题。`
    );
    const d0 = t(
      'Try broadening your question or removing restrictive criteria.',
      '可尝试放宽研究问题描述或减少限定条件。'
    );
    return [t('No matching papers found', '未找到匹配文献'), n > 0 ? d1 : d0];
  }
  if (st === 'stopped') {
    return [
      t('Search stopped before results were ready', '在结果生成前已停止检索'),
      t(
        'Your query and constraints are preserved. Retry to run again.',
        '已保留原研究问题与约束条件，可随时重试。'
      )
    ];
  }
  if (st === 'all_failed') {
    return [
      t('All search sources failed', '所有检索源均请求失败'),
      t(
        'Could not reach academic providers. Your query and constraints are preserved — retry when ready.',
        '未能连接到学术检索源。已保留原查询与约束条件，请检查配置后重试。'
      )
    ];
  }
  return [
    t('No matches from available sources', '可用检索源未返回匹配文献'),
    t(
      `Some search sources failed (${res.degraded.join(', ')}). Your query and constraints are preserved — retry when sources recover.`,
      `部分检索源失败（${res.degraded.join('、')}）。已保留原查询与约束条件，建议重试。`
    )
  ];
}
