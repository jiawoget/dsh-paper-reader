import { buildWatchlistScope } from '../../shared/deep-search-filters.js';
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
import type { ArxivFormat, GraphPaper } from '../../shared/types.js';
import { answerMarkdown } from '../answer-markdown.js';
import {
  api,
  apiStream,
  el,
  isZhLocale,
  message,
  readerLabel as t,
  safeWeb,
  toast
} from '../ui.js';
import { infoTip } from './icons.js';
import { researchText, researchViewName } from './labels.js';
import {
  createDegradedInfoButton,
  dismissDegradedPopover,
  isAbortError,
  mkBtn,
  renderPaperActions,
  saveGraphPaper
} from './paper-intake.js';
import {
  asSavedState,
  type ResearchOpenContext,
  type ResearchShellContext,
  type ResearchViewModule
} from './state.js';
import { WatchlistDrawer } from './watchlist-drawer.js';

type DeepSearchMode = 'scoping' | 'telemetry' | 'results';
interface SavedDeepSearchState {
  mode: DeepSearchMode;
  query: string;
  rounds: number;
  hardFilters?: DeepSearchHardFilters;
  questions: DeepSearchQuestion[];
  answers: Record<string, string>;
  result: DeepSearchResult | null;
  activeCat: string;
  selectedIds: string[];
  expandedAbs: string[];
  scrollTop: number;
}
interface TelemetryState {
  round: number;
  totalRounds: number;
  stage: DeepSearchStage;
  evaluated: number;
  matched: number;
  message: string;
  curve: DeepSearchRoundMetric[];
  degraded: string[];
  candidates: DeepSearchCandidate[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const svgEl = <K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
  text?: string
): SVGElementTagNameMap[K] => {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    n.setAttribute(k, String(v));
  }
  if (text !== undefined) {
    n.textContent = text;
  }
  return n;
};
const STARTER_EXAMPLE = () =>
  t(
    'How do serving engines eliminate KV-cache memory fragmentation in autoregressive generation?',
    '大语言模型推理引擎如何消除自回归生成中的 KV 缓存显存碎片？'
  );
const STAGE_LABELS: Record<DeepSearchStage, () => string> = {
  decompose: () => t('Decomposing', '拆解问题'),
  recall: () => t('Recalling', '多源召回'),
  score: () => t('Scoring', '相关性评估'),
  expand: () => t('Expanding', '扩词与引文滚雪球'),
  overview: () => t('Synthesizing', '生成综述')
};
const seedOf = (p: GraphPaper): string =>
  p.openAlexId || p.doi || (p.arxivId ? `arXiv:${p.arxivId}` : p.s2Id || p.title);
const matchTier = (score: number): { tier: 'high' | 'mid' | 'low'; mark: string } =>
  score >= 80
    ? { tier: 'high', mark: '★' }
    : score >= 60
      ? { tier: 'mid', mark: '●' }
      : { tier: 'low', mark: '○' };

function buildSaturationSvg(
  curve: readonly DeepSearchRoundMetric[],
  totalRounds: number,
  compact = false
): SVGSVGElement {
  const w = 460;
  const h = compact ? 112 : 148;
  const pl = 40;
  const pr = 22;
  const pt = 18;
  const pb = 28;
  const iw = w - pl - pr;
  const ih = h - pt - pb;
  const maxR = Math.max(totalRounds, ...curve.map(c => c.round), 2);
  const maxY = Math.max(4, ...curve.map(c => c.matched));
  const summary = curve.length
    ? curve.map(c => `R${c.round}: ${c.matched}`).join(', ')
    : t('Collecting Round 1', '正在收集第 1 轮');
  const svg = svgEl('svg', {
    class: `ds-curve-svg${compact ? ' is-compact' : ''}`,
    viewBox: `0 0 ${w} ${h}`,
    role: 'img',
    'aria-label': t(`Discovery saturation curve (${summary})`, `发现饱和度曲线（${summary}）`)
  });
  const xAt = (r: number) => pl + (r / maxR) * iw;
  const yAt = (v: number) => pt + ih - (v / maxY) * ih;
  for (const frac of [0, 0.5, 1]) {
    const y = pt + ih * (1 - frac);
    svg.append(
      svgEl('line', { class: 'ds-svg-grid', x1: pl, y1: y, x2: w - pr, y2: y }),
      svgEl(
        'text',
        { class: 'ds-svg-axis', x: pl - 6, y: y + 4, 'text-anchor': 'end' },
        String(Math.round(maxY * frac))
      )
    );
  }
  svg.append(
    svgEl('line', { class: 'ds-svg-axis-line', x1: pl, y1: pt, x2: pl, y2: pt + ih }),
    svgEl('line', { class: 'ds-svg-axis-line', x1: pl, y1: pt + ih, x2: w - pr, y2: pt + ih })
  );
  for (let r = 0; r <= maxR; r++) {
    svg.append(
      svgEl('text', { class: 'ds-svg-axis', x: xAt(r), y: h - 8, 'text-anchor': 'middle' }, `R${r}`)
    );
  }
  if (!curve.length) {
    svg.append(
      svgEl(
        'text',
        { class: 'ds-svg-empty', x: pl + iw / 2, y: pt + ih / 2 + 4, 'text-anchor': 'middle' },
        t('Evaluating Round 1 candidates…', '正在评估第 1 轮候选文献…')
      )
    );
    return svg;
  }
  const pts = [
    { r: 0, m: 0, n: 0 },
    ...curve.map(c => ({ r: c.round, m: c.matched, n: c.newMatches }))
  ];
  const poly = pts.map(p => `${xAt(p.r).toFixed(1)},${yAt(p.m).toFixed(1)}`).join(' ');
  svg.append(
    svgEl('polygon', {
      class: 'ds-svg-area',
      points: `${xAt(0).toFixed(1)},${(pt + ih).toFixed(1)} ${poly} ${xAt(pts.at(-1)!.r).toFixed(1)},${(pt + ih).toFixed(1)}`
    }),
    svgEl('polyline', { class: 'ds-svg-line', points: poly })
  );
  for (const p of pts.slice(1)) {
    const cx = xAt(p.r);
    const cy = yAt(p.m);
    svg.append(
      svgEl('circle', { class: 'ds-svg-dot', cx, cy, r: 4.5 }),
      svgEl(
        'text',
        { class: 'ds-svg-val', x: cx, y: Math.max(12, cy - 8), 'text-anchor': 'middle' },
        `${p.m} (+${p.n})`
      )
    );
  }
  return svg;
}

function linkOverviewCitations(
  body: HTMLElement,
  maxRank: number,
  onJump: (rank: number) => void
): void {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (
      n.textContent?.includes('[#') &&
      n.parentElement &&
      !n.parentElement.closest('code,pre,button,a')
    ) {
      nodes.push(n as Text);
    }
  }
  for (const node of nodes) {
    const text = node.textContent ?? '';
    const frag = document.createDocumentFragment();
    let last = 0;
    let changed = false;
    for (const m of text.matchAll(/\[#(\d+)\]/g)) {
      const rank = Number(m[1]);
      const idx = m.index ?? 0;
      if (rank < 1 || rank > maxRank) {
        continue;
      }
      changed = true;
      if (idx > last) {
        frag.append(text.slice(last, idx));
      }
      const b = mkBtn('ds-cite-ref', m[0], () => onJump(rank));
      b.dataset.rank = String(rank);
      b.ariaLabel = t(`Jump to result #${rank}`, `定位到第 ${rank} 条结果`);
      frag.append(b);
      last = idx + m[0].length;
    }
    if (changed) {
      if (last < text.length) {
        frag.append(text.slice(last));
      }
      node.replaceWith(frag);
    }
  }
}

export function createDeepSearchView(): ResearchViewModule {
  let mounted = false;
  let lastOpenCtx: ResearchOpenContext | undefined;
  let reqSeq = 0;
  let ctrl: AbortController | null = null;
  let shell: ResearchShellContext | undefined;
  let mode: DeepSearchMode = 'scoping';
  let query = '';
  let rounds = 2;
  let clarifying = false;
  let sendingReview = false;
  let batchSaving = false;
  let activeCat = '';
  let unreadCount = 0;
  let questions: DeepSearchQuestion[] = [];
  let answers: Record<string, string> = {};
  let hardFilters: DeepSearchHardFilters = {};
  let result: DeepSearchResult | null = null;
  let tel: TelemetryState = {
    round: 1,
    totalRounds: 2,
    stage: 'decompose',
    evaluated: 0,
    matched: 0,
    message: '',
    curve: [],
    degraded: [],
    candidates: []
  };
  const selectedIds = new Set<string>();
  const expandedAbs = new Set<string>();
  const savingIds = new Set<string>();
  const cardSlots = new Map<string, HTMLElement>();
  let bodyEl: HTMLElement | undefined;
  let headActionsEl: HTMLElement | undefined;
  let wlBadgeEl: HTMLElement | undefined;
  let wlBtnEl: HTMLButtonElement | undefined;
  let watchlist: WatchlistDrawer | undefined;

  const uiLocale = () => (isZhLocale() ? 'zh' : 'en');
  const activeFilters = (): DeepSearchHardFilters | undefined =>
    hardFilters.excludeSurveys || hardFilters.peerReviewedOnly
      ? {
          ...(hardFilters.excludeSurveys ? { excludeSurveys: true } : {}),
          ...(hardFilters.peerReviewedOnly ? { peerReviewedOnly: true } : {})
        }
      : undefined;
  const currentWatchScope = () =>
    buildWatchlistScope(
      (mode === 'results' && result?.query) || query,
      answers,
      (mode === 'results' && result?.appliedFilters) || activeFilters()
    );
  const abortActive = () => {
    ++reqSeq;
    ctrl?.abort();
    ctrl = null;
    clarifying = false;
  };
  const buildPartialResult = (): DeepSearchResult => {
    const cands = tel.candidates.slice();
    const cats = new Map<string, number>();
    for (const c of cands) {
      if (c.category) {
        cats.set(c.category, (cats.get(c.category) ?? 0) + 1);
      }
    }
    const overview = cands.length
      ? cands
          .slice(0, 5)
          .map((c, i) => `- [#${i + 1}] **${c.title}** — ${c.rationale}`)
          .join('\n')
      : t('No papers had finished scoring before stop.', '停止前尚未完成首批文献评分。');
    return {
      query,
      overview,
      categories: [...cats.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => k)
        .slice(0, 8),
      candidates: cands,
      roundsCompleted: tel.curve.length || tel.round,
      totalEvaluated: tel.evaluated,
      saturationCurve: tel.curve.map(m => ({ ...m })),
      degraded: [...tel.degraded],
      aborted: true,
      completionStatus: 'stopped',
      excludedByConstraints: 0
    };
  };
  const syncWatchlistBadge = () => {
    if (!wlBadgeEl) {
      return;
    }
    wlBadgeEl.hidden = unreadCount <= 0;
    wlBadgeEl.textContent = String(unreadCount);
  };
  const renderHeaderActions = () => {
    if (!headActionsEl || !wlBtnEl) {
      return;
    }
    headActionsEl.replaceChildren();
    if (mode === 'results') {
      headActionsEl.append(
        mkBtn('btn ds-edit-scope-btn', t('Edit scope', '修改范围'), () => {
          mode = 'scoping';
          render();
        }),
        mkBtn('btn ds-new-search-btn', t('New search', '新建检索'), () => {
          query = '';
          questions = [];
          answers = {};
          hardFilters = {};
          result = null;
          activeCat = '';
          selectedIds.clear();
          expandedAbs.clear();
          mode = 'scoping';
          render();
        })
      );
    }
    headActionsEl.append(wlBtnEl);
    syncWatchlistBadge();
  };
  const syncBatchSaveBtn = () => {
    const btn = bodyEl?.querySelector<HTMLButtonElement>('.ds-batch-save-btn');
    if (btn) {
      btn.disabled =
        batchSaving || !result?.candidates.some(c => selectedIds.has(c.id) && !c.inLibrary);
    }
  };
  const syncCandidateInLibrary = (paperId: string, inLib: boolean, docId?: string) => {
    if (!result) {
      return;
    }
    for (const c of result.candidates) {
      if ((paperId && c.id === paperId) || (docId && c.docId === docId)) {
        c.inLibrary = inLib;
        c.docId = inLib ? docId : undefined;
        const slot = cardSlots.get(c.id);
        if (mounted && slot) {
          renderCardSlot(slot, c);
        }
      }
    }
    syncBatchSaveBtn();
  };
  const renderCardSlot = (slot: HTMLElement, cand: DeepSearchCandidate) =>
    renderPaperActions(slot, cand, {
      prefix: 'ds',
      busy: savingIds.has(cand.id),
      openLabel: t('Open in Reader', '打开精读'),
      arxivFormat: shell?.arxivFormat?.(),
      onOpen: docId => {
        void shell?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e)));
      },
      onSave: arxivFormat => {
        void saveCandidateInPlace(cand, arxivFormat);
      }
    });
  const saveCandidateInPlace = async (
    cand: DeepSearchCandidate,
    arxivFormat?: ArxivFormat
  ): Promise<string | undefined> => {
    if (savingIds.has(cand.id)) {
      return cand.docId;
    }
    const prevIn = Boolean(cand.inLibrary);
    const prevDoc = cand.docId;
    savingIds.add(cand.id);
    syncCandidateInLibrary(cand.id, true, prevDoc);
    try {
      const doc = await saveGraphPaper(cand, { mode: 'auto', arxivFormat }, shell);
      savingIds.delete(cand.id);
      syncCandidateInLibrary(cand.id, true, doc.id);
      watchlist?.syncPaperInLibrary(cand.id, true, doc.id);
      return doc.id;
    } catch (err) {
      savingIds.delete(cand.id);
      syncCandidateInLibrary(cand.id, prevIn, prevDoc);
      toast(message(err));
      return undefined;
    }
  };
  const runClarify = async () => {
    const q = query.trim();
    if (!q) {
      toast(t('Enter a research question first.', '请先输入研究问题。'));
      return;
    }
    abortActive();
    const seq = reqSeq;
    ctrl = new AbortController();
    clarifying = true;
    render();
    try {
      const res = await api(
        'deepSearch.clarify',
        { query: q, locale: uiLocale() },
        false,
        ctrl.signal
      );
      if (!mounted || seq !== reqSeq) {
        return;
      }
      questions = res.questions;
      answers = {};
      clarifying = false;
      render();
    } catch (err) {
      if (mounted && seq === reqSeq && !isAbortError(err)) {
        clarifying = false;
        render();
        toast(message(err));
      }
    } finally {
      if (seq === reqSeq) {
        ctrl = null;
      }
    }
  };
  const startSearch = async (skipAnswers = false) => {
    const q = query.trim();
    if (!q) {
      toast(t('Enter a research question first.', '请先输入研究问题。'));
      return;
    }
    abortActive();
    const seq = reqSeq;
    ctrl = new AbortController();
    tel = {
      round: 1,
      totalRounds: rounds,
      stage: 'decompose',
      evaluated: 0,
      matched: 0,
      message: t('Decomposing research question…', '正在拆解研究问题…'),
      curve: [],
      degraded: [],
      candidates: []
    };
    mode = 'telemetry';
    activeCat = '';
    selectedIds.clear();
    expandedAbs.clear();
    render();
    const cleanAnswers: Record<string, string> = {};
    const filters = activeFilters();
    if (!skipAnswers) {
      for (const [k, v] of Object.entries(answers)) {
        if (v.trim()) {
          cleanAnswers[k] = v.trim();
        }
      }
    }
    try {
      const res = await apiStream(
        'deepSearch.run',
        {
          query: q,
          locale: uiLocale(),
          ...(Object.keys(cleanAnswers).length ? { answers: cleanAnswers } : {}),
          ...(filters ? { hardFilters: filters } : {}),
          rounds,
          maxResults: 25
        },
        raw => {
          if (!mounted || seq !== reqSeq) {
            return;
          }
          try {
            const ev = JSON.parse(raw) as DeepSearchProgressEvent;
            if (ev.type !== 'progress') {
              return;
            }
            tel = {
              round: ev.round,
              totalRounds: ev.totalRounds,
              stage: ev.stage,
              evaluated: ev.evaluatedCount,
              matched: ev.matchedCount,
              message: ev.message,
              curve: ev.saturationCurve ?? tel.curve,
              degraded: ev.degraded ?? tel.degraded,
              candidates: ev.candidates ?? tel.candidates
            };
            if (mode === 'telemetry') {
              renderTelemetry();
            }
          } catch {}
        },
        ctrl.signal
      );
      if (!mounted || seq !== reqSeq) {
        return;
      }
      result = res;
      mode = 'results';
      render();
    } catch (err) {
      if (!mounted || seq !== reqSeq) {
        return;
      }
      if (isAbortError(err)) {
        if (mode !== 'results') {
          result = buildPartialResult();
          mode = 'results';
          render();
        }
        return;
      }
      mode = 'scoping';
      render();
      toast(message(err));
    } finally {
      if (seq === reqSeq) {
        ctrl = null;
      }
    }
  };
  const stopAndKeepPartial = () => {
    if (mode !== 'telemetry') {
      return;
    }
    const partial = buildPartialResult();
    abortActive();
    result = partial;
    mode = 'results';
    render();
  };
  const sendToReviewTable = async () => {
    if (!result || !shell || sendingReview) {
      return;
    }
    const chosen = result.candidates.filter(c => selectedIds.has(c.id));
    if (!chosen.length) {
      return;
    }
    sendingReview = true;
    renderResults();
    try {
      const topic = shell.activeTopic();
      const docs = topic ? (await api('library.list', {}).catch(() => ({ docs: [] }))).docs : [];
      const byId = new Map(docs.map(d => [d.id, d]));
      const savedDocIds: string[] = [];
      const failedIds: string[] = [];
      for (const c of chosen) {
        const wasIn = Boolean(c.inLibrary && c.docId);
        const docId = wasIn ? c.docId : await saveCandidateInPlace(c);
        if (!docId) {
          failedIds.push(c.id);
          continue;
        }
        savedDocIds.push(docId);
        if (wasIn && topic) {
          const tags = byId.get(docId)?.meta?.tags ?? [];
          if (!tags.includes(topic)) {
            await api('library.triage', { docId, tags: [...tags, topic] }).catch(() => undefined);
          }
        }
      }
      if (failedIds.length) {
        selectedIds.clear();
        for (const id of failedIds) {
          selectedIds.add(id);
        }
        toast(
          savedDocIds.length
            ? t(
                `Saved ${savedDocIds.length} paper(s); ${failedIds.length} failed and remain selected to retry.`,
                `已入库 ${savedDocIds.length} 篇；${failedIds.length} 篇失败并保持勾选，可直接重试。`
              )
            : t(
                'Could not save selected papers. They remain selected to retry.',
                '所选文献入库失败，已保持勾选以便重试。'
              )
        );
      } else if (mounted && savedDocIds.length) {
        shell.openView('review-table', { docIds: savedDocIds });
      }
    } finally {
      sendingReview = false;
      if (mounted && mode === 'results') {
        renderResults();
      }
    }
  };
  const openInCitationMap = (target?: DeepSearchCandidate) => {
    if (!result || !shell) {
      return;
    }
    const pick =
      target ??
      (selectedIds.size
        ? result.candidates.find(c => selectedIds.has(c.id))
        : result.candidates[0]);
    if (pick) {
      shell.openView(
        'citation-map',
        pick.inLibrary && pick.docId ? { seedDocId: pick.docId } : { query: seedOf(pick) }
      );
    }
  };
  const jumpToRank = (rank: number) => {
    if (!bodyEl || !result || !result.candidates[rank - 1]) {
      return;
    }
    if (activeCat && result.candidates[rank - 1].category !== activeCat) {
      activeCat = '';
      renderResults();
    }
    const card = bodyEl.querySelector<HTMLElement>(`.ds-card[data-rank="${rank}"]`);
    if (!card) {
      return;
    }
    card.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      block: 'center'
    });
    card.classList.remove('is-focused');
    void card.offsetWidth;
    card.classList.add('is-focused');
    card.tabIndex = -1;
    card.focus({ preventScroll: true });
  };

  const renderScoping = () => {
    if (!bodyEl) {
      return;
    }
    const wrap = el('div', 'ds-scoping');
    const form = el('form', 'ds-scope-form');
    const area = el('textarea', 'ds-query-input');
    const ctrls = el('div', 'ds-scope-controls');
    Object.assign(area, {
      rows: 4,
      maxLength: 1000,
      value: query,
      ariaLabel: t('Research question', '研究问题'),
      placeholder: t(
        'e.g., How do serving systems eliminate KV-cache memory fragmentation in autoregressive generation?',
        '例如：大语言模型推理系统如何消除自回归生成中的 KV 缓存显存碎片？'
      )
    });
    const rWrap = el('label', 'ds-rounds-wrap');
    const rSel = el('select', 'ds-rounds-select');
    rSel.ariaLabel = t('Search depth rounds', '深搜轮次');
    rSel.append(
      new Option(t('2 rounds (Standard)', '2 轮（标准）'), '2'),
      new Option(t('3 rounds (Thorough)', '3 轮（深入）'), '3')
    );
    rSel.value = String(rounds);
    rSel.addEventListener('change', () => {
      rounds = Number(rSel.value) === 3 ? 3 : 2;
    });
    rWrap.append(el('span', 'ds-rounds-lbl', t('Depth', '深度')), rSel);
    const clarifyBtn = el('button', 'btn primary ds-clarify-btn', t('Clarify', 'Clarify 澄清范围'));
    clarifyBtn.type = 'submit';
    const skipBtn = mkBtn('btn ds-skip-btn', t('Skip clarification', '跳过澄清直接搜'), () => {
      void startSearch(true);
    });
    const syncBtns = () => {
      clarifyBtn.disabled = !query.trim() || clarifying;
      skipBtn.disabled = !query.trim();
    };
    area.addEventListener('input', () => {
      query = area.value;
      syncBtns();
    });
    syncBtns();
    form.addEventListener('submit', e => {
      e.preventDefault();
      void runClarify();
    });
    const filterRow = el('div', 'ds-filter-row');
    for (const [key, label] of [
      ['excludeSurveys', t('Exclude surveys', '排除综述')],
      ['peerReviewedOnly', t('Peer-reviewed only', '仅同行评审')]
    ] as const) {
      const chip = mkBtn('btn ds-filter-chip', label, () => {
        hardFilters[key] = !hardFilters[key];
        chip.setAttribute('aria-pressed', String(Boolean(hardFilters[key])));
      });
      chip.dataset.filter = key;
      chip.setAttribute('aria-pressed', String(Boolean(hardFilters[key])));
      filterRow.append(chip);
    }
    ctrls.append(rWrap, clarifyBtn, skipBtn);
    form.append(area, filterRow, ctrls);
    wrap.append(form);
    if (!query.trim() && !questions.length && !clarifying) {
      const exBox = el('div', 'ds-examples');
      const exTxt = STARTER_EXAMPLE();
      exBox.append(
        el('span', 'ds-examples-lbl', t('Try an example', '示例问题')),
        mkBtn('btn ds-example-chip', exTxt, () => {
          query = exTxt;
          area.value = exTxt;
          syncBtns();
          area.focus();
        })
      );
      wrap.append(exBox);
    }
    if (clarifying || questions.length) {
      const panel = el('section', 'ds-clarify-panel');
      panel.setAttribute('aria-label', t('Clarifying questions', 'Clarify 澄清问题'));
      if (clarifying) {
        panel.append(
          el(
            'p',
            'ds-clarify-loading',
            t('Generating 2–4 focused clarifying questions…', '正在生成 2–4 个聚焦澄清问题…')
          )
        );
      } else {
        panel.append(el('h2', 'ds-clarify-title', t('Refine search scope', '确认检索范围')));
        for (const q of questions) {
          const card = el('div', 'ds-q-card');
          const opts = el('div', 'ds-q-options');
          card.append(el('p', 'ds-q-text', q.question));
          for (const opt of q.options) {
            const chip = mkBtn('btn ds-opt-chip', opt, () => {
              if (answers[q.id] === opt) {
                delete answers[q.id];
              } else {
                answers[q.id] = opt;
              }
              for (const b of opts.querySelectorAll<HTMLButtonElement>('.ds-opt-chip')) {
                b.setAttribute('aria-pressed', String(b === chip && answers[q.id] === opt));
              }
            });
            chip.setAttribute('aria-pressed', String(answers[q.id] === opt));
            opts.append(chip);
          }
          card.append(opts);
          panel.append(card);
        }
        const refine = el('input', 'search ds-refine-input');
        const actRow = el('div', 'ds-clarify-actions');
        Object.assign(refine, {
          type: 'text',
          maxLength: 400,
          value: answers._extra ?? '',
          ariaLabel: t('Additional scope constraints', '补充检索要求'),
          placeholder: t(
            'Optional extra constraints (e.g., exclude surveys, focus on recent benchmarks)…',
            '可选补充要求（如排除综述、聚焦最新评测）…'
          )
        });
        refine.addEventListener('input', () => {
          if (refine.value.trim()) {
            answers._extra = refine.value;
          } else {
            delete answers._extra;
          }
        });
        actRow.append(
          mkBtn('btn primary ds-start-btn', t('Start Deep Search', '开始深度检索'), () => {
            void startSearch(false);
          }),
          mkBtn('btn ds-reset-q-btn', t('Edit question', '重新澄清'), () => {
            questions = [];
            answers = {};
            renderScoping();
          })
        );
        panel.append(refine, actRow);
      }
      wrap.append(panel);
    }
    bodyEl.replaceChildren(wrap);
  };

  const renderTelemetry = () => {
    if (!bodyEl) {
      return;
    }
    const wrap = el('div', 'ds-telemetry');
    const banner = el('div', 'ds-tel-banner');
    const kpis = el('div', 'ds-kpi-grid');
    const curveCard = el('section', 'ds-curve-card');
    const foot = el('div', 'ds-tel-actions');
    banner.append(
      el(
        'span',
        'ds-round-pill',
        t(`Round ${tel.round} / ${tel.totalRounds}`, `第 ${tel.round} / ${tel.totalRounds} 轮`)
      ),
      el('p', 'ds-tel-query', query)
    );
    if (tel.degraded.length) {
      banner.append(
        createDegradedInfoButton(
          tel.degraded,
          shell?.openSettings ? () => shell!.openSettings!('academic') : undefined
        )
      );
    }
    const msg = el('div', 'ds-tel-msg', tel.message || STAGE_LABELS[tel.stage]());
    msg.setAttribute('role', 'status');
    for (const [key, lbl, val] of [
      ['evaluated', t('Papers evaluated', '已评估文献'), String(tel.evaluated)],
      ['matched', t('Matches found', '高相关命中'), String(tel.matched)],
      ['stage', t('Current stage', '当前阶段'), STAGE_LABELS[tel.stage]()]
    ] as const) {
      const c = el('div', 'ds-kpi');
      c.dataset.kpi = key;
      c.append(el('span', 'ds-kpi-lbl', lbl), el('strong', 'ds-kpi-val', val));
      kpis.append(c);
    }
    curveCard.append(
      el('h2', 'ds-curve-title', t('Discovery & Saturation Curve', '发现与饱和度曲线')),
      buildSaturationSvg(tel.curve, tel.totalRounds)
    );
    wrap.append(banner, msg, kpis, curveCard);
    foot.append(
      mkBtn(
        'btn ds-stop-btn',
        t('Stop & keep partial results', '停止并保留已有结果'),
        stopAndKeepPartial
      )
    );
    wrap.append(foot);
    bodyEl.replaceChildren(wrap);
  };

  const renderResults = (focusSel?: string) => {
    if (!bodyEl || !result) {
      return;
    }
    const prevTop = bodyEl.scrollTop;
    const res = result;
    cardSlots.clear();
    const wrap = el('div', 'ds-results');
    const mkDegraded = () =>
      res.degraded.length
        ? [
            createDegradedInfoButton(
              res.degraded,
              shell?.openSettings ? () => shell!.openSettings!('academic') : undefined
            )
          ]
        : [];
    const status: DeepSearchCompletionStatus =
      res.completionStatus ??
      (res.aborted ? 'stopped' : res.degraded.length ? 'partial_failure' : 'complete');
    const retryBtn = () =>
      mkBtn('btn primary ds-retry-btn', researchText.reviewDraftRetry(), () => {
        void startSearch(false);
      });
    if (!res.candidates.length) {
      const empty = el('div', 'ds-empty');
      const acts = el('div', 'ds-empty-actions');
      if (status === 'complete') {
        const exN = res.excludedByConstraints ?? 0;
        const desc =
          exN > 0
            ? t(
                `${exN} paper(s) were excluded by hard constraints. Adjust constraints or broaden your question.`,
                `有 ${exN} 篇文献因不满足硬性约束被排除，可调整约束或放宽研究问题。`
              )
            : t(
                'Try broadening your question or removing restrictive criteria.',
                '可尝试放宽研究问题描述或减少限定条件。'
              );
        acts.append(
          mkBtn('btn primary ds-broaden-btn', t('Broaden scope', '放宽检索范围'), () => {
            mode = 'scoping';
            render();
          })
        );
        empty.append(
          el('h2', 'ds-empty-title', t('No matching papers found', '未找到匹配文献')),
          el('p', 'ds-empty-desc', desc),
          acts
        );
      } else {
        const title =
          status === 'stopped'
            ? t('Search stopped before results were ready', '在结果生成前已停止检索')
            : status === 'all_failed'
              ? t('All search sources failed', '所有检索源均请求失败')
              : t('No matches from available sources', '可用检索源未返回匹配文献');
        const desc =
          status === 'stopped'
            ? t(
                'Your query and constraints are preserved. Retry to run again.',
                '已保留原研究问题与约束条件，可随时重试。'
              )
            : status === 'all_failed'
              ? t(
                  'Could not reach academic providers. Your query and constraints are preserved — retry when ready.',
                  '未能连接到学术检索源。已保留原查询与约束条件，请检查配置后重试。'
                )
              : t(
                  `Some search sources failed (${res.degraded.join(', ')}). Your query and constraints are preserved — retry when sources recover.`,
                  `部分检索源失败（${res.degraded.join('、')}）。已保留原查询与约束条件，建议重试。`
                );
        acts.append(
          retryBtn(),
          mkBtn('btn', t('Edit scope', '修改范围'), () => {
            mode = 'scoping';
            render();
          })
        );
        empty.append(
          el('h2', 'ds-empty-title', title),
          el('p', 'ds-empty-desc', desc),
          ...mkDegraded(),
          acts
        );
      }
      wrap.append(empty);
      bodyEl.replaceChildren(wrap);
      return;
    }
    if (status === 'stopped' || status === 'partial_failure') {
      const pBar = el('div', 'ds-partial-banner');
      const btns = el('div', 'ds-partial-actions');
      pBar.setAttribute('role', 'status');
      const txt =
        status === 'stopped'
          ? t(
              `Stopped early: showing ${res.candidates.length} partial matches.`,
              `已提前停止，保留 ${res.candidates.length} 篇部分命中结果。`
            )
          : t(
              `Partial source failure (${res.degraded.join(', ')}); results may be incomplete.`,
              `部分检索源失败（${res.degraded.join('、')}），结果可能不完整。`
            );
      btns.append(
        ...(status === 'stopped'
          ? [
              mkBtn('btn', t('Back to scope', '返回修改范围'), () => {
                mode = 'scoping';
                render();
              })
            ]
          : mkDegraded()),
        retryBtn()
      );
      pBar.append(el('span', '', txt), btns);
      wrap.append(pBar);
    }
    const ovCard = el('section', 'ds-overview-card');
    const ovHead = el('div', 'ds-ov-head');
    const ovMeta = el('div', 'ds-ov-meta');
    const ovBody = el('div', 'ds-overview-body');
    const exNote =
      (res.excludedByConstraints ?? 0) > 0
        ? t(` · ${res.excludedByConstraints} excluded`, ` · 排除 ${res.excludedByConstraints} 篇`)
        : '';
    ovMeta.append(
      el(
        'span',
        'ds-sat-pill',
        t(
          `${res.roundsCompleted} rounds · ${res.totalEvaluated} evaluated · ${res.candidates.length} matches`,
          `${res.roundsCompleted} 轮 · 评估 ${res.totalEvaluated} 篇 · 命中 ${res.candidates.length} 篇`
        ) + exNote
      ),
      ...(status === 'partial_failure' ? [] : mkDegraded()),
      mkBtn('btn ds-watch-search-btn', t('+ Watch this search', '+ 追踪此检索'), () => {
        void watchlist?.watchQuery(res.query, false, currentWatchScope());
      })
    );
    ovHead.append(el('h2', 'ds-ov-title', t('Executive Overview', '综述概览')), ovMeta);
    ovBody.dir = 'auto';
    ovBody.innerHTML = answerMarkdown(res.overview, 0);
    linkOverviewCitations(ovBody, res.candidates.length, jumpToRank);
    ovCard.append(
      ovHead,
      ovBody,
      ...(res.saturationCurve.length
        ? [buildSaturationSvg(res.saturationCurve, res.roundsCompleted, true)]
        : [])
    );
    const catBar = el('div', 'ds-cat-bar');
    catBar.setAttribute('role', 'group');
    catBar.ariaLabel = t('Filter by category', '按主题分类筛选');
    const allChip = mkBtn(
      'btn ds-cat-chip',
      t(`All (${res.candidates.length})`, `全部 (${res.candidates.length})`),
      () => {
        activeCat = '';
        renderResults('.ds-cat-chip[data-cat=""]');
      }
    );
    allChip.dataset.cat = '';
    allChip.setAttribute('aria-pressed', String(!activeCat));
    catBar.append(allChip);
    for (const cat of res.categories) {
      const cnt = res.candidates.filter(c => c.category === cat).length;
      if (!cnt) {
        continue;
      }
      const nth = catBar.children.length + 1;
      const chip = mkBtn('btn ds-cat-chip', `${cat} (${cnt})`, () => {
        activeCat = activeCat === cat ? '' : cat;
        renderResults(`.ds-cat-bar > :nth-child(${nth})`);
      });
      chip.dataset.cat = cat;
      chip.setAttribute('aria-pressed', String(activeCat === cat));
      catBar.append(chip);
    }
    const visible = res.candidates
      .map((cand, idx) => ({ cand, rank: idx + 1 }))
      .filter(x => !activeCat || x.cand.category === activeCat);
    const batch = el('div', 'ds-batch-bar');
    const selAllLbl = el('label', 'ds-sel-wrap');
    const selAllIn = el('input', 'ds-sel-check');
    selAllIn.type = 'checkbox';
    selAllIn.checked = visible.length > 0 && visible.every(x => selectedIds.has(x.cand.id));
    selAllIn.indeterminate = !selAllIn.checked && visible.some(x => selectedIds.has(x.cand.id));
    selAllIn.addEventListener('change', () => {
      for (const x of visible) {
        if (selAllIn.checked) {
          selectedIds.add(x.cand.id);
        } else {
          selectedIds.delete(x.cand.id);
        }
      }
      renderResults('.ds-batch-bar .ds-sel-check');
    });
    selAllLbl.append(
      selAllIn,
      el('span', 'ds-sel-count', t(`${selectedIds.size} selected`, `已选 ${selectedIds.size} 篇`))
    );
    const selTop = mkBtn('btn ds-select-top-btn', t('Select top 5', '选前 5 篇'), () => {
      selectedIds.clear();
      for (const x of visible.slice(0, 5)) {
        selectedIds.add(x.cand.id);
      }
      renderResults('.ds-select-top-btn');
    });
    selTop.disabled = sendingReview || !visible.length;
    const batchSave = mkBtn('btn ds-batch-save-btn', researchText.importSelected(), () => {
      if (batchSaving || !result) {
        return;
      }
      const toSave = result.candidates.filter(c => selectedIds.has(c.id) && !c.inLibrary);
      if (!toSave.length) {
        return;
      }
      batchSaving = true;
      batchSave.disabled = true;
      void (async () => {
        try {
          for (const c of toSave) {
            if (!c.inLibrary) {
              await saveCandidateInPlace(c);
            }
          }
        } finally {
          batchSaving = false;
          if (mounted && mode === 'results') {
            renderResults();
          }
        }
      })();
    });
    batchSave.disabled =
      batchSaving || !res.candidates.some(c => selectedIds.has(c.id) && !c.inLibrary);
    const toRev = mkBtn(
      'btn primary ds-to-review-btn',
      t('Send selected to Review', '将已选送入筛选表'),
      () => {
        void sendToReviewTable();
      }
    );
    toRev.disabled = sendingReview || !res.candidates.some(c => selectedIds.has(c.id));
    batch.append(
      selAllLbl,
      selTop,
      batchSave,
      toRev,
      mkBtn('btn ds-to-map-btn', t('Open in Citation Map', '在引文脉络中查看'), () =>
        openInCitationMap()
      )
    );
    const list = el('div', 'ds-cards');
    for (const { cand, rank } of visible) {
      const card = el('article', 'ds-card');
      const top = el('div', 'ds-card-top');
      const chkLbl = el('label', 'ds-sel-wrap');
      const chk = el('input', 'ds-sel-check');
      card.dataset.rank = String(rank);
      card.dataset.paperId = cand.id;
      chk.type = 'checkbox';
      chk.checked = selectedIds.has(cand.id);
      chk.ariaLabel = t(`Select result #${rank}`, `勾选第 ${rank} 条结果`);
      chk.addEventListener('change', () => {
        if (chk.checked) {
          selectedIds.add(cand.id);
        } else {
          selectedIds.delete(cand.id);
        }
        renderResults(`.ds-card[data-rank="${rank}"] .ds-sel-check`);
      });
      chkLbl.append(chk, el('span', 'ds-rank-num', `#${rank}`));
      const { tier, mark } = matchTier(cand.matchScore);
      const pill = el('span', 'ds-match-pill', `${mark} ${cand.matchScore}%`);
      pill.dataset.tier = tier;
      top.append(
        chkLbl,
        pill,
        ...(cand.constraintStatus === 'needs_check'
          ? [el('span', 'ds-check-pill', t('Needs check', '待核查'))]
          : []),
        ...(cand.category ? [el('span', 'ds-cat-tag', cand.category)] : []),
        el('span', 'ds-round-tag', t(`R${cand.foundRound}`, `第 ${cand.foundRound} 轮`))
      );
      const href =
        safeWeb(cand.url) ??
        (cand.doi ? safeWeb('https://doi.org/' + encodeURIComponent(cand.doi)) : undefined);
      let titleNode: HTMLElement;
      if (cand.inLibrary && cand.docId) {
        titleNode = mkBtn('ds-title-btn', cand.title, () => {
          void shell
            ?.inspectInReader({ docId: cand.docId!, page: 1 })
            .catch(e => toast(message(e)));
        });
      } else if (href) {
        const a = el('a', 'ds-title-link', cand.title);
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.addEventListener('click', e => {
          if (cand.inLibrary && cand.docId) {
            e.preventDefault();
            void shell
              ?.inspectInReader({ docId: cand.docId, page: 1 })
              .catch(err => toast(message(err)));
          }
        });
        titleNode = a;
      } else {
        titleNode = el('h3', 'ds-title-text', cand.title);
      }
      const auth =
        cand.authors.length > 4
          ? `${cand.authors.slice(0, 4).join(', ')} et al.`
          : cand.authors.join(', ');
      const meta = [
        auth,
        cand.year ? String(cand.year) : '',
        cand.venue ?? '',
        cand.citationCount !== undefined
          ? t(`${cand.citationCount} citations`, `${cand.citationCount} 次被引`)
          : ''
      ]
        .filter(Boolean)
        .join(' · ');
      const evRow = cand.matchEvidence?.length
        ? [
            (() => {
              const r = el('div', 'ds-evidence-list');
              for (const ev of cand.matchEvidence) {
                r.append(el('span', 'ds-evidence-item', ev));
              }
              return r;
            })()
          ]
        : [];
      card.append(
        top,
        titleNode,
        el('p', 'ds-rationale', cand.rationale),
        ...evRow,
        el('p', 'ds-card-meta', meta)
      );
      if (cand.abstract) {
        const exp = expandedAbs.has(cand.id);
        const absWrap = el('div', 'ds-abs-wrap');
        const absBtn = mkBtn(
          'text-btn ds-abs-toggle',
          exp ? t('Hide abstract', '收起摘要') : t('Show abstract', '展开摘要'),
          () => {
            if (exp) {
              expandedAbs.delete(cand.id);
            } else {
              expandedAbs.add(cand.id);
            }
            renderResults(`.ds-card[data-rank="${rank}"] .ds-abs-toggle`);
          }
        );
        absBtn.setAttribute('aria-expanded', String(exp));
        absWrap.append(absBtn, ...(exp ? [el('p', 'ds-abs-text', cand.abstract)] : []));
        card.append(absWrap);
      }
      const actions = el('div', 'ds-card-actions');
      const slot = el('div', 'ds-intake-slot');
      renderCardSlot(slot, cand);
      cardSlots.set(cand.id, slot);
      actions.append(
        slot,
        mkBtn('btn ds-card-map-btn', researchViewName('citation-map'), () =>
          openInCitationMap(cand)
        )
      );
      card.append(actions);
      list.append(card);
      shell?.paperFloatBar?.attach(card, {
        paper: cand,
        onSaved: doc => {
          syncCandidateInLibrary(cand.id, true, doc.id);
          watchlist?.syncPaperInLibrary(cand.id, true, doc.id);
        }
      });
    }
    wrap.append(ovCard, catBar, batch, list);
    bodyEl.replaceChildren(wrap);
    bodyEl.scrollTop = prevTop;
    if (focusSel) {
      bodyEl.querySelector<HTMLElement>(focusSel)?.focus({ preventScroll: true });
    }
  };

  const render = () => {
    renderHeaderActions();
    if (mode === 'scoping') {
      renderScoping();
    } else if (mode === 'telemetry') {
      renderTelemetry();
    } else {
      renderResults();
    }
  };
  return {
    id: 'deep-search',
    mount(host, ctx, initialState) {
      mounted = true;
      shell = ctx;
      const saved = asSavedState<SavedDeepSearchState>(initialState);
      if (saved) {
        abortActive();
        mode = saved.mode === 'results' && saved.result ? 'results' : 'scoping';
        query = saved.query ?? '';
        rounds = saved.rounds === 3 ? 3 : 2;
        hardFilters = saved.hardFilters ? { ...saved.hardFilters } : {};
        questions = Array.isArray(saved.questions) ? saved.questions : [];
        answers = saved.answers ? { ...saved.answers } : {};
        result = saved.result ?? null;
        activeCat = saved.activeCat ?? '';
        selectedIds.clear();
        for (const id of saved.selectedIds ?? []) {
          selectedIds.add(id);
        }
        expandedAbs.clear();
        for (const id of saved.expandedAbs ?? []) {
          expandedAbs.add(id);
        }
      } else {
        const openCtx = ctx.openContext();
        const startQ = openCtx?.query?.trim();
        if (startQ && openCtx !== lastOpenCtx) {
          lastOpenCtx = openCtx;
          query = startQ;
          questions = [];
          answers = {};
          mode = 'scoping';
        }
      }
      const view = el('section', 'ds-view');
      const top = el('header', 'ds-top');
      view.setAttribute('aria-label', researchViewName('deep-search'));
      headActionsEl = el('div', 'ds-head-actions');
      wlBtnEl = mkBtn('btn ds-wl-btn', t('Watchlist', 'Watchlist'), () => {
        if (watchlist?.isOpen()) {
          watchlist.close();
        } else {
          watchlist?.open();
          wlBtnEl?.setAttribute('aria-expanded', 'true');
        }
      });
      wlBadgeEl = el('span', 'ds-wl-badge');
      wlBadgeEl.hidden = true;
      wlBtnEl.append(wlBadgeEl);
      wlBtnEl.setAttribute('aria-expanded', 'false');
      const titleRow = el('div', 'ds-title-row');
      titleRow.append(
        el('h1', 'ds-title', researchViewName('deep-search')),
        infoTip(
          t(
            'Describe your research question in natural language to uncover relevant papers beyond exact keywords.',
            '用自然语言描述研究问题，突破字面关键词限制，多轮深挖相关文献。'
          ),
          researchViewName('deep-search')
        )
      );
      top.append(titleRow, headActionsEl);
      bodyEl = el('div', 'ds-body');
      watchlist = new WatchlistDrawer({
        shell: () => shell,
        currentQuery: () => (mode === 'results' && result?.query) || query,
        currentScope: currentWatchScope,
        onClose: () => wlBtnEl?.setAttribute('aria-expanded', 'false'),
        onUnreadChange: n => {
          unreadCount = n;
          syncWatchlistBadge();
        },
        onPaperSaved: (p, docId) => syncCandidateInLibrary(p.id, true, docId)
      });
      view.append(top, bodyEl, watchlist.backdrop, watchlist.root);
      host.replaceChildren(view);
      render();
      if (saved) {
        bodyEl.scrollTop = saved.scrollTop ?? 0;
      }
      void watchlist.refresh();
    },
    unmount() {
      mounted = false;
      abortActive();
      dismissDegradedPopover(false);
      if (mode === 'telemetry') {
        if (tel.candidates.length) {
          result = buildPartialResult();
          mode = 'results';
        } else {
          mode = 'scoping';
        }
      }
      watchlist?.unmount();
      watchlist = undefined;
      cardSlots.clear();
    },
    saveState: (): SavedDeepSearchState => ({
      mode: mode === 'telemetry' ? (tel.candidates.length ? 'results' : 'scoping') : mode,
      query,
      rounds,
      hardFilters: { ...hardFilters },
      questions: questions.map(q => ({ ...q, options: [...q.options] })),
      answers: { ...answers },
      result: mode === 'telemetry' && tel.candidates.length ? buildPartialResult() : result,
      activeCat,
      selectedIds: [...selectedIds],
      expandedAbs: [...expandedAbs],
      scrollTop: bodyEl?.scrollTop ?? 0
    }),
    handleEscape: () =>
      dismissDegradedPopover() || (watchlist?.isOpen() ? (watchlist.close(), true) : false),
    onDocumentMutated(docId, deleted) {
      if (deleted) {
        syncCandidateInLibrary('', false, docId);
        watchlist?.syncPaperInLibrary('', false, docId);
      }
    }
  };
}
