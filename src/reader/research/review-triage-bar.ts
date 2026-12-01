import {
  LIBRARY_PAGE_SIZE,
  rankDocsByRelevance,
  slicePage
} from '../../shared/library-relevance.js';
import {
  resolveReviewScope,
  type ResolvedReviewScope,
  type ReviewExtractScope,
  type ReviewScopeCounts,
  type ReviewScreeningFilter
} from '../../shared/review-scope.js';
import type {
  ExtractionCell,
  ReviewDecision,
  ReviewExportFormat,
  ReviewRerankResult,
  ReviewTable
} from '../../shared/review-types.js';
import { collectLibraryTags } from '../../shared/tags.js';
import type { DocumentInfo, TopicRecord } from '../../shared/types.js';
import { el, message, toast } from '../ui.js';
import { researchText } from './labels.js';
import { isAbortError, mkBtn } from './paper-intake.js';
import type { ReviewTriageStep } from './view-types.js';
export type { ReviewTriageStep } from './view-types.js';
export interface SavedTriageState {
  topicQuery: string;
  tagFilter: string;
  topicScope: 'matches' | 'all';
  screenFilter?: ReviewScreeningFilter;
  extractScope: ReviewExtractScope;
  batchDocIds?: string[];
}
interface TriageViewResult {
  pageItems: DocumentInfo[];
  filtered: DocumentInfo[];
  scope: ResolvedReviewScope;
  screenFilter: ReviewScreeningFilter;
  extractScope: ReviewExtractScope;
  totalCount: number;
  matchedCount: number;
  hasQuery: boolean;
  hasMore: boolean;
}
interface TriageCallbacks {
  onChange: () => void;
  onBulkDecision: (docIds: string[], decision: ReviewDecision) => Promise<void>;
  onBulkScreen: (docIds: string[]) => Promise<void>;
  onBulkExtract: (docIds: string[]) => Promise<void>;
  onBulkExport: (docIds: string[], format: ReviewExportFormat) => void;
  onRerank: (topic: string, docIds: string[], signal: AbortSignal) => Promise<ReviewRerankResult>;
  onGoScreening?: () => void;
}
const TOP_INCLUDE_CAP = 10;
const SCREEN_FILTERS: readonly ReviewScreeningFilter[] = [
  'all',
  'unscreened',
  'maybe',
  'yes',
  'no'
];
const EXTRACT_SCOPES: readonly ReviewExtractScope[] = ['included', 'non_excluded', 'all'];

export class ReviewTriageBar {
  readonly barEl = el('div', 'rt-triage-bar');
  readonly bulkEl = el('div', 'rt-bulk-bar');
  readonly pagerEl = el('div', 'rt-pager');
  private readonly batchEl = el('div', 'rt-batch-pill');
  private readonly batchLabel = el('span', 'rt-batch-label');
  private readonly batchClearBtn: HTMLButtonElement;
  private readonly topicIn = el('input', 'search rt-topic-in');
  private readonly tagSel = el('select', 'rt-select rt-tag-filter');
  private readonly topicSeg = el('div', 'rt-seg rt-topic-seg');
  private readonly screenSeg = el('div', 'rt-seg rt-screen-seg');
  private readonly extractSeg = el('div', 'rt-seg rt-extract-seg');
  private readonly pagerCount = el('span', 'rt-pager-count');
  private readonly matchesBtn: HTMLButtonElement;
  private readonly allLibBtn: HTMLButtonElement;
  private readonly screenBtns = new Map<ReviewScreeningFilter, HTMLButtonElement>();
  private readonly extractBtns = new Map<ReviewExtractScope, HTMLButtonElement>();
  private readonly rerankBtn: HTMLButtonElement;
  private readonly rerankStopBtn: HTMLButtonElement;
  private readonly includeTopBtn: HTMLButtonElement;
  private readonly selVisBtn: HTMLButtonElement;
  private readonly selMatchedBtn: HTMLButtonElement;
  private readonly showMoreBtn: HTMLButtonElement;
  private topicQuery = '';
  private tagFilter = '';
  private aiTopic = '';
  private batchIds: Set<string> | null = null;
  private batchCount = 0;
  private topicScope: 'matches' | 'all' = 'matches';
  private screenFilter: ReviewScreeningFilter = 'all';
  private extractScope: ReviewExtractScope = 'included';
  private pageLimit = LIBRARY_PAGE_SIZE;
  private step: ReviewTriageStep = 'screening';
  private busy = false;
  private reranking = false;
  private rerankAbort: AbortController | null = null;
  private aiScores = new Map<string, { score: number; rationale?: string }>();
  private scores = new Map<string, { score: number; ai: boolean; rationale?: string }>();
  private selectedIds = new Set<string>();
  private lastClickedId: string | null = null;
  private visibleOrder: string[] = [];
  private matchedIds: string[] = [];
  private selectableMatchedIds: string[] = [];
  private rerankCandidateIds: string[] = [];
  private domHost: HTMLElement | null = null;

  constructor(private readonly cb: TriageCallbacks) {
    this.batchEl.hidden = true;
    this.batchEl.setAttribute('role', 'group');
    this.batchEl.ariaLabel = researchText.triageBatchScopeLabel();
    this.batchClearBtn = mkBtn('text-btn rt-batch-clear', researchText.triageBatchShowAll(), () =>
      this.clearBatch()
    );
    this.batchClearBtn.ariaLabel = this.batchClearBtn.title = researchText.triageBatchShowAllTip();
    this.batchEl.append(this.batchLabel, this.batchClearBtn);
    Object.assign(this.topicIn, {
      type: 'search',
      maxLength: 300,
      placeholder: researchText.triageTopicPlaceholder(),
      ariaLabel: researchText.triageTopicLabel()
    });
    this.topicIn.addEventListener('input', () => {
      this.abort();
      this.topicQuery = this.topicIn.value;
      this.pageLimit = LIBRARY_PAGE_SIZE;
      if (this.aiTopic !== this.topicQuery.trim()) {
        this.aiTopic = '';
        this.aiScores.clear();
      }
      this.cb.onChange();
    });
    this.tagSel.ariaLabel = researchText.triageTagLabel();
    this.tagSel.addEventListener('change', () => {
      this.abort();
      this.tagFilter = this.tagSel.value;
      this.pageLimit = LIBRARY_PAGE_SIZE;
      this.cb.onChange();
    });
    const segBtn = (
      attr: 'scope' | 'screenFilter' | 'extractScope',
      val: string,
      fn: () => void
    ) => {
      const b = mkBtn('btn rt-seg-btn', '', fn);
      b.dataset[attr] = val;
      return b;
    };
    this.matchesBtn = segBtn('scope', 'matches', () => {
      if (this.topicScope !== 'matches') {
        this.topicScope = 'matches';
        this.pageLimit = LIBRARY_PAGE_SIZE;
        this.cb.onChange();
      }
    });
    this.allLibBtn = segBtn('scope', 'all', () => {
      if (this.topicScope !== 'all') {
        this.topicScope = 'all';
        this.pageLimit = LIBRARY_PAGE_SIZE;
        this.cb.onChange();
      }
    });
    this.topicSeg.setAttribute('role', 'group');
    this.topicSeg.append(this.matchesBtn, this.allLibBtn);
    this.screenSeg.setAttribute('role', 'group');
    for (const f of SCREEN_FILTERS) {
      const b = segBtn('screenFilter', f, () => {
        if (this.screenFilter !== f) {
          this.screenFilter = f;
          this.pageLimit = LIBRARY_PAGE_SIZE;
          this.cb.onChange();
        }
      });
      this.screenBtns.set(f, b);
      this.screenSeg.append(b);
    }
    this.extractSeg.setAttribute('role', 'group');
    for (const s of EXTRACT_SCOPES) {
      const b = segBtn('extractScope', s, () => {
        if (this.extractScope !== s) {
          this.extractScope = s;
          this.pageLimit = LIBRARY_PAGE_SIZE;
          this.cb.onChange();
        }
      });
      this.extractBtns.set(s, b);
      this.extractSeg.append(b);
    }
    this.rerankBtn = mkBtn('btn rt-rerank-btn', researchText.triageAiRerank(), () => {
      void this.runRerank();
    });
    this.rerankStopBtn = mkBtn('btn rt-rerank-stop', researchText.stop(), () =>
      this.rerankAbort?.abort()
    );
    this.rerankStopBtn.hidden = true;
    this.includeTopBtn = mkBtn('btn rt-include-top-btn', '', () => {
      const t = this.matchedIds.slice(0, TOP_INCLUDE_CAP);
      if (t.length) {
        void this.cb.onBulkDecision(t, 'yes');
      }
    });
    this.selVisBtn = mkBtn('btn rt-sel-vis-btn', researchText.triageSelectVisible(), () =>
      this.toggleVisibleSelection()
    );
    this.selMatchedBtn = mkBtn('btn rt-sel-matched-btn', '', () => {
      for (const id of this.selectableMatchedIds) {
        this.selectedIds.add(id);
      }
      this.syncSelectionUi();
    });
    this.barEl.append(
      this.batchEl,
      this.topicIn,
      this.tagSel,
      this.topicSeg,
      this.screenSeg,
      this.extractSeg,
      this.rerankBtn,
      this.rerankStopBtn,
      this.includeTopBtn,
      this.selVisBtn,
      this.selMatchedBtn
    );
    this.bulkEl.hidden = true;
    this.bulkEl.setAttribute('role', 'region');
    this.bulkEl.ariaLabel = researchText.paperActions();
    this.showMoreBtn = mkBtn(
      'btn rt-show-more-btn',
      researchText.triageShowMore(LIBRARY_PAGE_SIZE),
      () => {
        this.pageLimit += LIBRARY_PAGE_SIZE;
        this.cb.onChange();
      }
    );
    this.pagerEl.append(this.pagerCount, this.showMoreBtn);
    this.pagerEl.hidden = true;
  }

  bindHost(host: HTMLElement): void {
    this.domHost = host;
  }
  hasBatch(): boolean {
    return this.batchIds !== null;
  }
  setBatchDocIds(docIds?: readonly string[]): void {
    this.batchIds = docIds?.length ? new Set(docIds) : null;
    this.pageLimit = LIBRARY_PAGE_SIZE;
  }
  clearBatch(): void {
    if (!this.batchIds) {
      return;
    }
    this.abort();
    this.batchIds = null;
    this.pageLimit = LIBRARY_PAGE_SIZE;
    this.cb.onChange();
  }
  setVisibleOrder(ids: string[]): void {
    this.visibleOrder = ids;
    this.syncSelectionUi();
  }
  setBusy(busy: boolean): void {
    this.busy = busy;
    this.syncControlsDisabled();
  }
  abort(): void {
    this.rerankAbort?.abort();
    this.rerankAbort = null;
    this.reranking = false;
    this.rerankStopBtn.hidden = true;
    this.rerankBtn.textContent = researchText.triageAiRerank();
    this.syncControlsDisabled();
  }
  clearSelection(): void {
    this.selectedIds.clear();
    this.lastClickedId = null;
    this.syncSelectionUi();
  }
  emptyMessage(total: number): string {
    const scopeTotal = this.batchIds ? this.batchCount : total;
    if (this.batchIds && this.batchCount === 0) {
      return researchText.triageBatchEmpty();
    }
    if (this.topicQuery.trim() || this.tagFilter) {
      return researchText.triageNoMatches();
    }
    if (this.step === 'extraction' && this.extractScope === 'included') {
      return researchText.triageNoIncluded(scopeTotal);
    }
    if (this.step === 'extraction' && this.extractScope === 'non_excluded') {
      return researchText.triageNoNonExcluded(scopeTotal);
    }
    if (this.step === 'screening' && this.screenFilter !== 'all') {
      return researchText.triageNoScreenFilter(scopeTotal);
    }
    return researchText.triageNoMatches();
  }
  makeEmptyNode(total: number): HTMLElement {
    const box = el('div', 'rt-empty');
    const acts = el('div', 'rt-empty-actions');
    if (
      this.step === 'extraction' &&
      !this.topicQuery.trim() &&
      !this.tagFilter &&
      (!this.batchIds || this.batchCount > 0) &&
      this.cb.onGoScreening
    ) {
      acts.append(
        mkBtn('btn primary rt-go-screen-btn', researchText.triageGoScreening(), () =>
          this.cb.onGoScreening!()
        )
      );
    }
    acts.append(
      mkBtn('btn rt-show-all-btn', researchText.triageShowAll(), () => this.resetFilters())
    );
    box.append(el('p', '', this.emptyMessage(total)), acts);
    return box;
  }
  resetFilters(): void {
    this.abort();
    this.topicQuery = this.topicIn.value = this.tagFilter = this.tagSel.value = this.aiTopic = '';
    this.batchIds = null;
    this.topicScope = 'matches';
    if (this.step === 'screening') {
      this.screenFilter = 'all';
    } else {
      this.extractScope = 'all';
    }
    this.pageLimit = LIBRARY_PAGE_SIZE;
    this.aiScores.clear();
    this.cb.onChange();
  }
  saveState(): SavedTriageState {
    return {
      topicQuery: this.topicQuery,
      tagFilter: this.tagFilter,
      topicScope: this.topicScope,
      screenFilter: this.screenFilter,
      extractScope: this.extractScope,
      ...(this.batchIds ? { batchDocIds: [...this.batchIds] } : {})
    };
  }
  restoreState(s?: SavedTriageState): void {
    if (!s) {
      return;
    }
    this.topicQuery = this.topicIn.value = s.topicQuery ?? '';
    this.tagFilter = s.tagFilter ?? '';
    this.topicScope = s.topicScope ?? 'matches';
    this.screenFilter =
      s.screenFilter && SCREEN_FILTERS.includes(s.screenFilter) ? s.screenFilter : 'all';
    this.extractScope =
      s.extractScope && EXTRACT_SCOPES.includes(s.extractScope) ? s.extractScope : 'included';
    this.batchIds = s.batchDocIds?.length ? new Set(s.batchDocIds) : null;
  }
  syncTags(docs: readonly DocumentInfo[], topics: readonly TopicRecord[]): void {
    const sorted = [...collectLibraryTags(docs, topics)].sort((a, b) =>
      (a.label ?? a.tag).localeCompare(b.label ?? b.tag)
    );
    const match = this.tagFilter
      ? sorted.find(s => s.tag.toLocaleLowerCase() === this.tagFilter.toLocaleLowerCase())
      : undefined;
    this.tagFilter = match ? match.tag : '';
    this.tagSel.replaceChildren(
      new Option(researchText.triageTagAll(), ''),
      ...sorted.map(s => new Option(s.label ?? s.tag, s.tag))
    );
    this.tagSel.value = this.tagFilter;
  }
  computeView(
    docs: readonly DocumentInfo[],
    step: ReviewTriageStep,
    table: ReviewTable,
    cellsByDoc: ReadonlyMap<string, ReadonlyMap<string, ExtractionCell>>,
    extraTextByDocId?: ReadonlyMap<string, string>
  ): TriageViewResult {
    this.step = step;
    const baseDocs = this.batchIds ? docs.filter(d => this.batchIds!.has(d.id)) : docs;
    this.batchCount = baseDocs.length;
    const validIds = new Set(baseDocs.map(d => d.id));
    for (const id of [...this.selectedIds]) {
      if (!validIds.has(id)) {
        this.selectedIds.delete(id);
      }
    }
    const tf = this.tagFilter.toLocaleLowerCase();
    const tagged = tf
      ? baseDocs.filter(d => d.meta?.tags?.some(tag => tag.toLocaleLowerCase() === tf))
      : [...baseDocs];
    const q = this.topicQuery.trim();
    const hasQuery = q.length > 0;
    this.scores.clear();
    let ordered = tagged;
    let matchedCount = 0;
    if (hasQuery) {
      const bm25Map = new Map(
        rankDocsByRelevance(q, tagged, extraTextByDocId).map((m, idx) => [
          m.docId,
          { score: m.score, idx }
        ])
      );
      const useAi = this.aiTopic === q && this.aiScores.size > 0;
      for (const d of tagged) {
        const ai = useAi ? this.aiScores.get(d.id) : undefined;
        const score = ai ? ai.score : (bm25Map.get(d.id)?.score ?? 0);
        if (score > 0 || ai) {
          this.scores.set(d.id, { score, ai: Boolean(ai), rationale: ai?.rationale });
        }
      }
      ordered = [...tagged].sort(
        (a, b) =>
          (this.scores.get(b.id)?.score ?? 0) - (this.scores.get(a.id)?.score ?? 0) ||
          (bm25Map.get(b.id)?.score ?? 0) - (bm25Map.get(a.id)?.score ?? 0) ||
          (bm25Map.get(a.id)?.idx ?? 0) - (bm25Map.get(b.id)?.idx ?? 0)
      );
      this.matchedIds = ordered.filter(d => (this.scores.get(d.id)?.score ?? 0) > 0).map(d => d.id);
      matchedCount = this.matchedIds.length;
      this.rerankCandidateIds = (matchedCount ? this.matchedIds : ordered.map(d => d.id)).slice(
        0,
        40
      );
      if (this.topicScope === 'matches') {
        ordered = ordered.filter(d => (this.scores.get(d.id)?.score ?? 0) > 0);
      }
    } else {
      this.matchedIds = [];
      this.rerankCandidateIds = [];
    }
    const scope = resolveReviewScope(ordered, table, cellsByDoc, {
      screenFilter: this.screenFilter,
      extractScope: this.extractScope
    });
    const filtered = (step === 'screening' ? scope.screeningDocs : scope.authorizedDocs).map(
      x => x.doc
    );
    const page = slicePage(filtered, this.pageLimit);
    this.selectableMatchedIds = hasQuery
      ? filtered.filter(d => (this.scores.get(d.id)?.score ?? 0) > 0).map(d => d.id)
      : [];
    this.visibleOrder = page.items.map(d => d.id);
    this.syncBarUi(
      baseDocs.length,
      tagged.length,
      matchedCount,
      scope.counts,
      page.shown,
      filtered.length,
      page.hasMore,
      hasQuery
    );
    this.syncSelectionUi();
    return {
      pageItems: page.items,
      filtered,
      scope,
      screenFilter: this.screenFilter,
      extractScope: this.extractScope,
      totalCount: baseDocs.length,
      matchedCount,
      hasQuery,
      hasMore: page.hasMore
    };
  }
  makeRelevancePill(docId: string): HTMLElement | null {
    const entry = this.scores.get(docId);
    if (!entry) {
      return null;
    }
    const pill = el('span', 'rt-rel-pill', `${entry.ai ? '★ ' : ''}${entry.score}%`);
    pill.dataset.tier = entry.score >= 70 ? 'high' : entry.score >= 35 ? 'mid' : 'low';
    pill.dataset.ai = String(entry.ai);
    pill.title = researchText.triageRelTitle(entry.score, entry.ai, entry.rationale);
    return pill;
  }
  makeCheckbox(docId: string): HTMLLabelElement {
    const wrap = el('label', 'rt-check-wrap');
    const input = el('input', 'rt-check');
    input.type = 'checkbox';
    input.dataset.docId = docId;
    input.checked = this.selectedIds.has(docId);
    input.ariaLabel = researchText.selectPaper();
    input.addEventListener('click', e => {
      e.stopPropagation();
      const checked = input.checked;
      const a =
        e.shiftKey && this.lastClickedId && this.lastClickedId !== docId
          ? this.visibleOrder.indexOf(this.lastClickedId)
          : -1;
      const b = a >= 0 ? this.visibleOrder.indexOf(docId) : -1;
      if (a >= 0 && b >= 0) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
          if (checked) {
            this.selectedIds.add(this.visibleOrder[i]);
          } else {
            this.selectedIds.delete(this.visibleOrder[i]);
          }
        }
      } else if (checked) {
        this.selectedIds.add(docId);
      } else {
        this.selectedIds.delete(docId);
      }
      this.lastClickedId = docId;
      this.syncSelectionUi();
    });
    wrap.append(input);
    return wrap;
  }
  makeHeaderCheckbox(): HTMLLabelElement {
    const wrap = el('label', 'rt-check-wrap rt-head-check-wrap');
    const input = el('input', 'rt-check rt-head-check');
    input.type = 'checkbox';
    input.ariaLabel = researchText.triageSelectVisible();
    input.addEventListener('click', e => {
      e.stopPropagation();
      this.toggleVisibleSelection();
    });
    wrap.append(input);
    this.syncHeadCheckbox(input);
    return wrap;
  }

  private toggleVisibleSelection(): void {
    const allSel =
      this.visibleOrder.length > 0 && this.visibleOrder.every(id => this.selectedIds.has(id));
    for (const id of this.visibleOrder) {
      if (allSel) {
        this.selectedIds.delete(id);
      } else {
        this.selectedIds.add(id);
      }
    }
    this.syncSelectionUi();
  }
  private syncHeadCheckbox(input: HTMLInputElement): void {
    const sel = this.visibleOrder.filter(id => this.selectedIds.has(id)).length;
    input.checked = this.visibleOrder.length > 0 && sel === this.visibleOrder.length;
    input.indeterminate = sel > 0 && sel < this.visibleOrder.length;
  }
  private syncBarUi(
    total: number,
    tagged: number,
    matched: number,
    counts: ReviewScopeCounts,
    shown: number,
    filtered: number,
    hasMore: boolean,
    hasQuery: boolean
  ): void {
    this.batchEl.hidden = !this.batchIds;
    if (this.batchIds) {
      this.batchLabel.textContent = researchText.triageSelectedBatch(total);
    }
    this.topicSeg.hidden = !hasQuery;
    this.matchesBtn.textContent = researchText.triageMatches(matched);
    this.matchesBtn.setAttribute('aria-pressed', String(this.topicScope === 'matches'));
    this.allLibBtn.textContent = researchText.triageAllLibrary(tagged);
    this.allLibBtn.setAttribute('aria-pressed', String(this.topicScope === 'all'));
    this.screenSeg.hidden = this.step !== 'screening';
    const scrLabels: Record<ReviewScreeningFilter, string> = {
      all: researchText.triageAllToggle(counts.all),
      unscreened: researchText.triageUnscreenedToggle(counts.unscreened),
      maybe: researchText.triageMaybeToggle(counts.maybe),
      yes: researchText.triageIncludedToggle(counts.yes),
      no: researchText.triageExcludedToggle(counts.no)
    };
    for (const [k, b] of this.screenBtns) {
      b.textContent = scrLabels[k];
      b.setAttribute('aria-pressed', String(this.screenFilter === k));
    }
    this.extractSeg.hidden = this.step !== 'extraction';
    const extLabels: Record<ReviewExtractScope, string> = {
      included: researchText.triageIncludedToggle(counts.yes),
      non_excluded: researchText.triageNonExcludedToggle(counts.nonExcluded),
      all: researchText.triageAllToggle(counts.all)
    };
    for (const [k, b] of this.extractBtns) {
      b.textContent = extLabels[k];
      b.setAttribute('aria-pressed', String(this.extractScope === k));
    }
    this.rerankBtn.hidden = !hasQuery;
    this.rerankBtn.textContent = this.reranking
      ? researchText.triageReranking()
      : researchText.triageAiRerank();
    this.rerankStopBtn.hidden = !this.reranking;
    this.includeTopBtn.hidden = this.step !== 'screening' || !hasQuery || matched === 0;
    this.includeTopBtn.textContent =
      matched > TOP_INCLUDE_CAP
        ? researchText.triageIncludeTop(TOP_INCLUDE_CAP)
        : researchText.triageIncludeMatches(matched);
    this.selMatchedBtn.hidden = !hasQuery || !this.selectableMatchedIds.length;
    this.selMatchedBtn.textContent = researchText.triageSelectMatched(
      this.selectableMatchedIds.length
    );
    this.selVisBtn.disabled = shown === 0;
    this.pagerEl.hidden = total === 0;
    this.pagerCount.textContent = researchText.triageShowing(shown, filtered, total);
    this.showMoreBtn.hidden = !hasMore;
    this.syncControlsDisabled();
  }
  private syncSelectionUi(): void {
    const n = this.selectedIds.size;
    this.bulkEl.hidden = n === 0;
    if (this.domHost) {
      for (const cb of this.domHost.querySelectorAll<HTMLInputElement>('.rt-check[data-doc-id]')) {
        cb.checked = this.selectedIds.has(cb.dataset.docId!);
      }
      for (const h of this.domHost.querySelectorAll<HTMLInputElement>('.rt-head-check')) {
        this.syncHeadCheckbox(h);
      }
    }
    if (!n) {
      this.bulkEl.replaceChildren();
      return;
    }
    const ids = [...this.selectedIds];
    const act = (cls: string, lbl: string, key: string, fn: () => void) => {
      const b = mkBtn(cls, lbl, fn);
      b.dataset.bulk = key;
      return b;
    };
    const btns =
      this.step === 'screening'
        ? [
            act('btn primary rt-bulk-inc', researchText.triageIncludeN(n), 'yes', () => {
              void this.cb.onBulkDecision(ids, 'yes');
            }),
            act('btn rt-bulk-maybe', researchText.triageMaybeN(n), 'maybe', () => {
              void this.cb.onBulkDecision(ids, 'maybe');
            }),
            act('btn rt-bulk-exc', researchText.triageExcludeN(n), 'no', () => {
              void this.cb.onBulkDecision(ids, 'no');
            }),
            act('btn rt-bulk-screen', researchText.triageAiScreenN(n), 'screen', () => {
              void this.cb.onBulkScreen(ids);
            })
          ]
        : [
            act('btn primary rt-bulk-extract', researchText.triageExtractN(n), 'extract', () => {
              void this.cb.onBulkExtract(ids);
            }),
            act('btn rt-bulk-export', researchText.triageExportMdN(n), 'export-md', () =>
              this.cb.onBulkExport(ids, 'markdown')
            ),
            act('btn rt-bulk-export-csv', researchText.triageExportCsvN(n), 'export-csv', () =>
              this.cb.onBulkExport(ids, 'csv')
            ),
            act('btn rt-bulk-exclude', researchText.triageMoveExcluded(), 'no', () => {
              void this.cb.onBulkDecision(ids, 'no');
            })
          ];
    this.bulkEl.replaceChildren(
      el('span', 'rt-bulk-count', researchText.triageSelectedCount(n)),
      ...btns,
      mkBtn('btn rt-bulk-clear', researchText.triageClearSel(), () => this.clearSelection())
    );
    this.syncControlsDisabled();
  }
  private syncControlsDisabled(): void {
    const dis = this.busy || this.reranking;
    this.batchClearBtn.disabled = dis;
    this.rerankBtn.disabled = dis || !this.rerankCandidateIds.length;
    this.includeTopBtn.disabled = dis;
    for (const b of this.bulkEl.querySelectorAll<HTMLButtonElement>('button:not(.rt-bulk-clear)')) {
      b.disabled = dis;
    }
  }
  private async runRerank(): Promise<void> {
    const topic = this.topicQuery.trim();
    if (!topic || !this.rerankCandidateIds.length || this.reranking || this.busy) {
      return;
    }
    const ctrl = new AbortController();
    this.reranking = true;
    this.rerankAbort = ctrl;
    this.rerankStopBtn.hidden = false;
    this.rerankBtn.textContent = researchText.triageReranking();
    this.syncControlsDisabled();
    try {
      const res = await this.cb.onRerank(topic, this.rerankCandidateIds, ctrl.signal);
      if (this.rerankAbort !== ctrl || this.topicQuery.trim() !== topic) {
        return;
      }
      if (res.scores.length) {
        this.aiTopic = topic;
        this.aiScores = new Map(
          res.scores.map(s => [s.docId, { score: s.score, rationale: s.rationale }])
        );
        toast(researchText.triageRerankDone(res.scores.length));
      }
      if (res.degraded) {
        toast(researchText.triageRerankDegraded());
      }
      this.cb.onChange();
    } catch (err) {
      if (this.rerankAbort === ctrl && !isAbortError(err)) {
        toast(message(err));
      }
    } finally {
      if (this.rerankAbort === ctrl) {
        this.rerankAbort = null;
        this.reranking = false;
        this.rerankStopBtn.hidden = true;
        this.rerankBtn.textContent = researchText.triageAiRerank();
        this.syncControlsDisabled();
      }
    }
  }
}
