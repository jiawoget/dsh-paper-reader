import {
  computeCitationCoverage,
  coverageFromTallies,
  formatCitationCoverageNote,
  formatCitationCoverageSummary,
  formatStanceCount
} from '../../shared/citation-coverage.js';
import type {
  CitationDirection,
  CitationReport,
  CitationStance,
  CitationStatement
} from '../../shared/citation-stance-types.js';
import type { DocumentInfo } from '../../shared/types.js';
import { api, el, isZhLocale, message, readerLabel as t, safeWeb, toast } from '../ui.js';
import {
  citationAnalyzePayload,
  citationTargetTitle,
  CitationsWorkbench,
  emptyCitationTarget,
  hasCitationTarget,
  statementToGraphPaper,
  type CitationsTarget
} from './citations-workbench.js';
import { researchText, researchViewName } from './labels.js';
import {
  createRequestGuard,
  formatDegradedSources,
  isAbortError,
  mkBtn,
  renderPaperActions,
  saveGraphPaper
} from './paper-intake.js';
import { STANCE_ITEMS, stanceBadge, stanceText } from './reference-citations.js';
import type { ResearchShellContext, ResearchViewModule } from './state.js';

type SourceFilter = 'all' | 'local' | 'external';
type YearFilter = 'all' | '2y' | '5y';
type SortMode = 'local' | 'newest' | 'influential' | 'contrasting';
interface CitFilters {
  section: string;
  source: SourceFilter;
  excludeSelf: boolean;
  yearRange: YearFilter;
  search: string;
  sort: SortMode;
}
interface SavedCitationsState {
  report: CitationReport | null;
  otherCount: number | null;
  direction: CitationDirection;
  target: CitationsTarget;
  filters: CitFilters;
  stances: CitationStance[];
  expanded: string[];
  listScrollTop: number;
}

const SECTIONS = ['Introduction', 'Methods', 'Results', 'Discussion', 'Unknown'] as const;
const SNIPPET_CAP = 220;
const STANCE_PRIO: Record<CitationStance, number> = {
  contrasting: 0,
  extending: 1,
  supporting: 2,
  mentioning: 3,
  unclassified: 4
};
const SOURCE_LABEL: Record<CitationStatement['source'], () => string> = {
  local: () => t('★ Local', '★ 本地反引'),
  s2: () => 'Semantic Scholar',
  europepmc: () => 'Europe PMC',
  openalex: () => 'OpenAlex'
};
const isStance = (v?: string): v is CitationStance => STANCE_ITEMS.some(x => x.key === v);
const formatAuthors = (a: readonly string[]) =>
  a.length > 4 ? `${a.slice(0, 4).join(', ')} et al.` : a.join(', ');
const emptyTallies = () => ({
  citingPapers: 0,
  citationStatements: 0,
  supporting: 0,
  extending: 0,
  contrasting: 0,
  mentioning: 0,
  unclassified: 0,
  localBackCitations: 0
});
const defaultFilters = (): CitFilters => ({
  section: '',
  source: 'all',
  excludeSelf: false,
  yearRange: 'all',
  search: '',
  sort: 'local'
});
const mkSelect = (
  cls: string,
  opts: readonly (readonly [string, string])[],
  onChange: (v: string) => void
): HTMLSelectElement => {
  const s = el('select', cls);
  for (const [v, txt] of opts) {
    s.append(new Option(txt, v));
  }
  s.addEventListener('change', () => onChange(s.value));
  return s;
};

export function createCitationsView(): ResearchViewModule {
  let mounted = false;
  let restored = false;
  let shell: ResearchShellContext | undefined;
  const req = createRequestGuard();
  let docs: DocumentInfo[] = [];
  let report: CitationReport | null = null;
  let otherCount: number | null = null;
  let preselectedStance: CitationStance | null = null;
  let direction: CitationDirection = 'cited_by';
  let mobileFiltersOpen = false;
  let targetTitleHint = '';
  let target: CitationsTarget = emptyCitationTarget();
  let filters: CitFilters = defaultFilters();
  const stanceFilter = new Set<CitationStance>();
  const expandedKeys = new Set<string>();
  const savedMap = new Map<string, string>();
  const savingKeys = new Set<string>();
  const tallyBtns = new Map<CitationStance, { btn: HTMLButtonElement; count: HTMLElement }>();
  const facetChecks = new Map<CitationStance, { input: HTMLInputElement; count: HTMLElement }>();
  let viewEl: HTMLElement | undefined;
  let titleEl: HTMLElement | undefined;
  let bylineEl: HTMLElement | undefined;
  let workbench: CitationsWorkbench | undefined;
  let refreshBtn: HTMLButtonElement | undefined;
  let sciteLink: HTMLAnchorElement | undefined;
  let mobileFiltersBtn: HTMLButtonElement | undefined;
  let papersUnitEl: HTMLElement | undefined;
  let stmtsUnitEl: HTMLElement | undefined;
  let citedByBtn: HTMLButtonElement | undefined;
  let refsBtn: HTMLButtonElement | undefined;
  let bannerEl: HTMLElement | undefined;
  let coverageEl: HTMLElement | undefined;
  let coverageSummaryEl: HTMLElement | undefined;
  let coverageNoteEl: HTMLElement | undefined;
  let distBarEl: HTMLElement | undefined;
  let facetsBackdrop: HTMLElement | undefined;
  let sectionSelect: HTMLSelectElement | undefined;
  let sourceSelect: HTMLSelectElement | undefined;
  let selfCheck: HTMLInputElement | undefined;
  let yearSelect: HTMLSelectElement | undefined;
  let clearBtn: HTMLButtonElement | undefined;
  let searchInput: HTMLInputElement | undefined;
  let sortSelect: HTMLSelectElement | undefined;
  let matchCountEl: HTMLElement | undefined;
  let statusEl: HTMLElement | undefined;
  let listEl: HTMLElement | undefined;

  const activeFacetCount = () =>
    stanceFilter.size +
    (filters.section ? 1 : 0) +
    (filters.source !== 'all' ? 1 : 0) +
    (filters.excludeSelf ? 1 : 0) +
    (filters.yearRange !== 'all' ? 1 : 0);
  const hasFilters = () => activeFacetCount() > 0 || Boolean(filters.search.trim());
  const toGraphPaper = (s: CitationStatement) => statementToGraphPaper(s, docs, savedMap);
  const matchesFilters = (s: CitationStatement): boolean => {
    if (
      (stanceFilter.size > 0 && !stanceFilter.has(s.stance)) ||
      (filters.section && s.section !== filters.section)
    ) {
      return false;
    }
    if (
      (filters.source === 'local' && s.source !== 'local') ||
      (filters.source === 'external' && s.source === 'local') ||
      (filters.excludeSelf && s.isSelfCitation)
    ) {
      return false;
    }
    const nowY = new Date().getFullYear();
    if (
      (filters.yearRange === '2y' && (!s.citingYear || s.citingYear < nowY - 1)) ||
      (filters.yearRange === '5y' && (!s.citingYear || s.citingYear < nowY - 4))
    ) {
      return false;
    }
    const q = filters.search.trim().toLowerCase();
    return (
      !q ||
      `${s.citingTitle} ${s.citingAuthors.join(' ')} ${s.context} ${s.rationale}`
        .toLowerCase()
        .includes(q)
    );
  };
  const sortStatements = (items: CitationStatement[]): CitationStatement[] =>
    [...items].sort((a, b) => {
      const loc = (a.source === 'local' ? 0 : 1) - (b.source === 'local' ? 0 : 1);
      const yr = (b.citingYear ?? 0) - (a.citingYear ?? 0);
      if (filters.sort === 'newest') {
        return yr || loc;
      }
      if (filters.sort === 'influential') {
        return (b.isInfluential ? 1 : 0) - (a.isInfluential ? 1 : 0) || yr;
      }
      if (filters.sort === 'contrasting') {
        return STANCE_PRIO[a.stance] - STANCE_PRIO[b.stance] || yr;
      }
      return loc || yr;
    });

  const syncMobileFilters = () => {
    if (viewEl) {
      viewEl.dataset.filtersOpen = String(mobileFiltersOpen);
    }
    if (facetsBackdrop) {
      facetsBackdrop.hidden = !mobileFiltersOpen;
    }
    if (!mobileFiltersBtn) {
      return;
    }
    const n = activeFacetCount();
    mobileFiltersBtn.textContent =
      n > 0 ? t(`Filters (${n})`, `筛选 (${n})`) : t('Filters', '筛选');
    mobileFiltersBtn.setAttribute('aria-expanded', String(mobileFiltersOpen));
  };
  const syncFilterControls = () => {
    for (const item of STANCE_ITEMS) {
      const on = stanceFilter.has(item.key);
      tallyBtns.get(item.key)?.btn.setAttribute('aria-pressed', String(on));
      const fc = facetChecks.get(item.key);
      if (fc) {
        fc.input.checked = on;
      }
    }
    if (sectionSelect) {
      sectionSelect.value = filters.section;
    }
    if (sourceSelect) {
      sourceSelect.value = filters.source;
    }
    if (selfCheck) {
      selfCheck.checked = filters.excludeSelf;
    }
    if (yearSelect) {
      yearSelect.value = filters.yearRange;
    }
    if (clearBtn) {
      clearBtn.hidden = !hasFilters();
    }
    syncMobileFilters();
  };
  const currentTargetTitle = () => citationTargetTitle(target, report, docs, targetTitleHint);
  const syncHeader = () => {
    const tgt = report?.target;
    const doc = target.docId ? docs.find(d => d.id === target.docId) : undefined;
    if (titleEl) {
      titleEl.textContent = currentTargetTitle() || researchViewName('citations');
    }
    const meta = [
      tgt?.authors.length ? formatAuthors(tgt.authors) : (doc?.authors ?? ''),
      tgt?.year ? String(tgt.year) : (doc?.year ?? ''),
      tgt?.doi ? `DOI: ${tgt.doi}` : tgt?.arxivId ? `arXiv:${tgt.arxivId}` : ''
    ]
      .filter(Boolean)
      .join(' · ');
    if (bylineEl) {
      bylineEl.textContent = meta;
      bylineEl.hidden = !meta;
    }
    if (sciteLink) {
      const href = safeWeb(report?.sciteUrl);
      sciteLink.hidden = !href;
      if (href) {
        sciteLink.href = href;
      }
    }
    workbench?.sync();
    if (!bannerEl) {
      return;
    }
    const llmMsg = report?.degraded.includes('llm')
      ? t(
          'AI stance classification unavailable; showing existing stances and raw contexts.',
          '立场分类服务暂不可用，当前保留已有分类与原文语境。'
        )
      : '';
    if (report?.offline) {
      bannerEl.hidden = false;
      bannerEl.dataset.kind = 'offline';
      bannerEl.textContent = [
        t(
          'Offline mode — showing local library back-citations only. External sources are unavailable.',
          '离线模式 — 当前展示本地文献库反向引用，外部引文数据源暂不可用。'
        ),
        llmMsg
      ]
        .filter(Boolean)
        .join(' ');
      return;
    }
    const msg = report?.degraded.length
      ? [formatDegradedSources(report.degraded.filter(d => d !== 'llm')), llmMsg]
          .filter(Boolean)
          .join(' ')
      : '';
    bannerEl.hidden = !msg;
    bannerEl.dataset.kind = msg ? 'degraded' : '';
    bannerEl.textContent = msg;
  };
  const syncTallies = () => {
    const tl = report?.tallies ?? emptyTallies();
    const cov = report
      ? (report.coverage ??
        computeCitationCoverage(report.statements, {
          offline: report.offline,
          fromCache: report.fromCache
        }))
      : coverageFromTallies(emptyTallies(), false);
    const zh = isZhLocale();
    if (papersUnitEl) {
      papersUnitEl.textContent =
        direction === 'references'
          ? t(`Referenced Papers (${tl.citingPapers})`, `引文文献 (${tl.citingPapers})`)
          : t(`Citing Papers (${tl.citingPapers})`, `施引论文 (${tl.citingPapers})`);
    }
    if (stmtsUnitEl) {
      stmtsUnitEl.textContent = t(
        `Citation Statements (${tl.citationStatements})`,
        `引文语句 (${tl.citationStatements})`
      );
    }
    const citedN = direction === 'cited_by' ? (report ? tl.citationStatements : null) : otherCount;
    const refN = direction === 'references' ? (report ? tl.citationStatements : null) : otherCount;
    if (citedByBtn) {
      citedByBtn.textContent =
        citedN !== null ? t(`Cited by (${citedN})`, `被引 (${citedN})`) : t('Cited by', '被引');
      citedByBtn.setAttribute('aria-pressed', String(direction === 'cited_by'));
    }
    if (refsBtn) {
      refsBtn.textContent =
        refN !== null
          ? t(`References (${refN})`, `参考文献 (${refN})`)
          : t('References', '参考文献');
      refsBtn.setAttribute('aria-pressed', String(direction === 'references'));
    }
    if (coverageEl && coverageSummaryEl && coverageNoteEl) {
      coverageEl.hidden = !report;
      coverageEl.dataset.state = cov.coverageState;
      coverageEl.dataset.scope = cov.scope;
      coverageSummaryEl.textContent = formatCitationCoverageSummary(cov, zh, direction);
      const note = report ? formatCitationCoverageNote(cov, report.degraded, zh) : '';
      coverageNoteEl.textContent = note;
      coverageNoteEl.hidden = !note;
    }
    for (const item of STANCE_ITEMS) {
      const disp = formatStanceCount(item.key, tl[item.key], cov, zh);
      const label = `${stanceText(item.key)}: ${disp.detail}`;
      const tb = tallyBtns.get(item.key);
      const fc = facetChecks.get(item.key);
      if (tb) {
        tb.count.textContent = disp.text;
        tb.btn.dataset.pending = String(disp.pending);
        tb.btn.title = label;
        tb.btn.setAttribute('aria-label', label);
      }
      if (fc) {
        fc.count.textContent = disp.text;
        fc.count.dataset.pending = String(disp.pending);
        fc.count.title = label;
      }
    }
    if (!distBarEl) {
      return;
    }
    distBarEl.replaceChildren();
    distBarEl.setAttribute(
      'aria-label',
      t(
        `Stance distribution: ${STANCE_ITEMS.map(i => `${i.en} ${formatStanceCount(i.key, tl[i.key], cov, false).text}`).join(', ')}`,
        `引用立场分布：${STANCE_ITEMS.map(i => `${i.zh} ${formatStanceCount(i.key, tl[i.key], cov, true).text}`).join('，')}`
      )
    );
    for (const item of STANCE_ITEMS) {
      const n = tl[item.key];
      if (!n || !tl.citationStatements) {
        continue;
      }
      const seg = el('span', 'cit-dist-seg');
      seg.dataset.stance = item.key;
      seg.style.flex = `${n} 0 0`;
      seg.title = `${stanceText(item.key)}: ${n} (${Math.round((n / tl.citationStatements) * 100)}%)`;
      distBarEl.append(seg);
    }
  };
  const renderExternalActions = (slot: HTMLElement, stmt: CitationStatement) => {
    const paper = toGraphPaper(stmt);
    renderPaperActions(slot, paper, {
      prefix: 'cit',
      busy: savingKeys.has(stmt.citingKey),
      openLabel: researchText.open(),
      arxivFormat: shell?.arxivFormat?.(),
      onOpen: docId => {
        void shell?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e)));
      },
      onSave: arxivFormat => {
        if (savingKeys.has(stmt.citingKey)) {
          return;
        }
        savingKeys.add(stmt.citingKey);
        renderExternalActions(slot, stmt);
        void saveGraphPaper(paper, { mode: 'auto', arxivFormat }, shell)
          .then(doc => {
            savingKeys.delete(stmt.citingKey);
            savedMap.set(stmt.citingKey, doc.id);
            if (!docs.some(d => d.id === doc.id)) {
              docs = [doc, ...docs];
            }
            if (mounted) {
              workbench?.refresh();
              syncExternalSlots();
            }
          })
          .catch(err => {
            savingKeys.delete(stmt.citingKey);
            if (mounted) {
              syncExternalSlots();
            }
            toast(message(err));
          });
      }
    });
  };
  const attachFloatCard = (card: HTMLElement, stmt: CitationStatement) =>
    shell?.paperFloatBar?.attach(card, {
      paper: toGraphPaper(stmt),
      onSaved: doc => {
        savedMap.set(stmt.citingKey, doc.id);
        if (!docs.some(d => d.id === doc.id)) {
          docs = [doc, ...docs];
        }
        if (mounted) {
          workbench?.refresh();
          syncExternalSlots();
        }
      }
    });
  const syncExternalSlots = () => {
    if (!listEl || !report) {
      return;
    }
    for (const card of listEl.querySelectorAll<HTMLElement>('.cit-card')) {
      const s = report.statements.find(x => x.citingKey === card.dataset.citingKey);
      if (!s) {
        continue;
      }
      attachFloatCard(card, s);
      const slot = card.querySelector<HTMLElement>('.cit-save-slot');
      if (slot) {
        renderExternalActions(slot, s);
      }
    }
  };
  const buildCard = (stmt: CitationStatement): HTMLElement => {
    const card = el('article', 'cit-card');
    card.dataset.citingKey = stmt.citingKey;
    card.dataset.stance = stmt.stance;
    card.dataset.source = stmt.source;
    const head = el('div', 'cit-card-head');
    const meta = el('div', 'cit-card-meta');
    const by = [formatAuthors(stmt.citingAuthors), stmt.citingYear ? String(stmt.citingYear) : '']
      .filter(Boolean)
      .join(' · ');
    if (by) {
      meta.append(el('span', 'cit-meta-text', by));
    }
    meta.append(
      el(
        'span',
        `cit-pill${stmt.source === 'local' ? ' is-local' : ''}`,
        SOURCE_LABEL[stmt.source]()
      )
    );
    if (stmt.section !== 'Unknown') {
      meta.append(el('span', 'cit-pill is-sec', stmt.section));
    }
    if (stmt.isSelfCitation) {
      meta.append(el('span', 'cit-pill is-self', t('Self-citation', '自引')));
    }
    if (stmt.isInfluential) {
      meta.append(el('span', 'cit-pill is-infl', t('Influential', '高影响')));
    }
    head.append(el('h3', 'cit-card-title', stmt.citingTitle), meta);
    const stanceRow = el('div', 'cit-card-stance');
    const badge = el('span', 'cit-stance-badge', stanceBadge(stmt.stance));
    badge.dataset.stance = stmt.stance;
    const manualTag = el('span', 'cit-manual-tag', t('✎ Manual', '✎ 已人工确认'));
    const rationale = el('span', 'cit-rationale', stmt.rationale);
    manualTag.hidden = !stmt.manualOverride;
    rationale.hidden = !stmt.rationale;
    stanceRow.append(badge, manualTag, rationale);
    const ctxBox = el('div', 'cit-card-ctx');
    const cleanCtx = stmt.context.trim();
    if (!cleanCtx) {
      ctxBox.append(el('p', 'cit-no-ctx', t('Context unavailable', '上游未提供引文语境')));
    } else {
      const long = cleanCtx.length > SNIPPET_CAP;
      const isExp = expandedKeys.has(stmt.citingKey);
      const clip = () => cleanCtx.slice(0, SNIPPET_CAP).trimEnd() + '…';
      const ctxP = el('p', 'cit-ctx-text', long && !isExp ? clip() : cleanCtx);
      ctxBox.append(ctxP);
      if (long) {
        const expBtn = mkBtn(
          'text-btn cit-expand-btn',
          isExp ? t('Show less', '收起上下文') : t('Show more context', '展开更多上下文'),
          () => {
            const next = !expandedKeys.has(stmt.citingKey);
            if (next) {
              expandedKeys.add(stmt.citingKey);
            } else {
              expandedKeys.delete(stmt.citingKey);
            }
            ctxP.textContent = next ? cleanCtx : clip();
            expBtn.textContent = next
              ? t('Show less', '收起上下文')
              : t('Show more context', '展开更多上下文');
            expBtn.setAttribute('aria-expanded', String(next));
          }
        );
        expBtn.setAttribute('aria-expanded', String(isExp));
        ctxBox.append(expBtn);
      }
    }
    const actions = el('div', 'cit-card-actions');
    const jumpDocId =
      stmt.source === 'local'
        ? stmt.direction === 'references'
          ? stmt.docId || report?.target.docId
          : stmt.citingDocId
        : undefined;
    if (jumpDocId && stmt.citingPage) {
      actions.append(
        mkBtn(
          'btn primary cit-jump-btn',
          t(`Jump to p. ${stmt.citingPage} ↗`, `跳转至第 ${stmt.citingPage} 页 ↗`),
          () => {
            void shell
              ?.inspectInReader({
                docId: jumpDocId,
                page: stmt.citingPage!,
                quote: cleanCtx.slice(0, 120)
              })
              .catch(err => toast(message(err)));
          }
        )
      );
    }
    const reclass = mkSelect(
      'cit-reclass-select',
      STANCE_ITEMS.map(i => [i.key, `${i.icon} ${t(i.en, i.zh)}`] as const),
      async nextVal => {
        const prev = stmt.stance;
        const next = nextVal as CitationStance;
        const snap = report;
        if (next === prev) {
          return;
        }
        let removed = false;
        reclass.disabled = true;
        try {
          const res = await api('citations.reclassify', {
            targetKey: stmt.targetKey,
            direction: stmt.direction,
            citingKey: stmt.citingKey,
            stance: next
          });
          if (
            !mounted ||
            !report ||
            report.target.targetKey !== stmt.targetKey ||
            report.direction !== stmt.direction
          ) {
            return;
          }
          if (report !== snap || !card.isConnected) {
            void loadReport(false);
            return;
          }
          const idx = report.statements.findIndex(x => x.citingKey === stmt.citingKey);
          if (idx >= 0) {
            report.statements[idx] = res.statement;
          }
          stmt = res.statement;
          report.tallies = res.tallies;
          report.coverage = res.coverage
            ? { ...res.coverage, scope: report.coverage?.scope ?? res.coverage.scope }
            : computeCitationCoverage(report.statements, {
                offline: report.offline,
                fromCache: report.fromCache
              });
          syncTallies();
          if (!matchesFilters(stmt)) {
            removed = true;
            const scroll = listEl?.scrollTop ?? 0;
            renderList();
            if (listEl) {
              listEl.scrollTop = scroll;
            }
          } else {
            card.dataset.stance = badge.dataset.stance = stmt.stance;
            badge.textContent = stanceBadge(stmt.stance);
            manualTag.hidden = !stmt.manualOverride;
            rationale.textContent = stmt.rationale;
            rationale.hidden = !stmt.rationale;
          }
        } catch (err) {
          if (!mounted || report !== snap) {
            return;
          }
          reclass.value = prev;
          toast(message(err));
        } finally {
          reclass.disabled = false;
          if (mounted) {
            if (reclass.isConnected) {
              reclass.focus({ preventScroll: true });
            } else if (removed && report === snap) {
              (
                listEl?.querySelector<HTMLElement>('.cit-reclass-select') ??
                (clearBtn && !clearBtn.hidden && clearBtn.offsetParent ? clearBtn : searchInput)
              )?.focus({ preventScroll: true });
            }
          }
        }
      }
    );
    reclass.ariaLabel = t('Reclassify citation stance', '重新分类引用立场');
    reclass.dataset.citingKey = stmt.citingKey;
    reclass.value = stmt.stance;
    actions.append(reclass);
    if (stmt.source !== 'local') {
      const slot = el('span', 'cit-save-slot');
      slot.dataset.citingKey = stmt.citingKey;
      renderExternalActions(slot, stmt);
      actions.append(slot);
    } else if (stmt.citingUrl && safeWeb(stmt.citingUrl)) {
      const ext = el('a', 'external cit-ext-link', t('Source ↗', '来源 ↗'));
      ext.href = safeWeb(stmt.citingUrl)!;
      ext.target = '_blank';
      ext.rel = 'noopener noreferrer';
      actions.append(ext);
    }
    card.append(head, stanceRow, ctxBox, actions);
    attachFloatCard(card, stmt);
    return card;
  };
  const renderList = () => {
    if (!listEl || !matchCountEl) {
      return;
    }
    listEl.replaceChildren();
    if (!report) {
      matchCountEl.textContent = '';
      return;
    }
    const filtered = sortStatements(report.statements.filter(matchesFilters));
    matchCountEl.textContent = t(
      `Showing ${filtered.length} / ${report.statements.length}`,
      `显示 ${filtered.length} / ${report.statements.length} 条`
    );
    if (!filtered.length) {
      const box = el('div', 'cit-empty');
      box.append(
        el(
          'p',
          '',
          report.statements.length
            ? t(
                'No citation statements match the active filters.',
                '没有符合当前筛选条件的引用语句。'
              )
            : t('No citations found for this paper yet.', '暂未找到该文献的引用记录。')
        ),
        ...(report.statements.length && hasFilters()
          ? [mkBtn('btn cit-show-all-btn', t('Show all', '显示全部'), resetFilters)]
          : [])
      );
      listEl.append(box);
      return;
    }
    for (const s of filtered) {
      listEl.append(buildCard(s));
    }
  };
  const renderAll = () => {
    syncHeader();
    syncTallies();
    syncFilterControls();
    renderList();
  };
  const clearFiltersOnly = () => {
    stanceFilter.clear();
    preselectedStance = null;
    filters = { ...defaultFilters(), sort: filters.sort };
    if (searchInput) {
      searchInput.value = '';
    }
  };
  const resetFilters = () => {
    clearFiltersOnly();
    if (statusEl) {
      statusEl.textContent = '';
    }
    syncFilterControls();
    renderList();
  };
  const toggleStance = (s: CitationStance) => {
    preselectedStance = null;
    if (stanceFilter.has(s)) {
      stanceFilter.delete(s);
    } else {
      stanceFilter.add(s);
    }
    syncFilterControls();
    renderList();
  };
  const refreshDocs = () => {
    void api('library.list', {})
      .then(({ docs: listed }) => {
        docs = listed;
        if (mounted) {
          workbench?.refresh();
          syncHeader();
          syncExternalSlots();
        }
      })
      .catch(() => undefined);
  };
  const loadReport = async (forceRefresh = false) => {
    const payload = citationAnalyzePayload(target, direction, forceRefresh);
    if (!hasCitationTarget(target)) {
      if (statusEl) {
        statusEl.textContent = researchText.citationsPromptSelect();
      }
      return;
    }
    const { seq, signal } = req.begin();
    if (refreshBtn) {
      refreshBtn.disabled = true;
    }
    if (statusEl) {
      statusEl.textContent = t('Analyzing citations…', '正在分析引用立场…');
    }
    try {
      const res = await api('citations.analyze', payload, false, signal);
      if (!mounted || !req.isCurrent(seq)) {
        return;
      }
      report = res;
      targetTitleHint = '';
      const docId = target.docId || res.target.docId || '';
      const doi = target.doi || res.target.doi || '';
      const arxivId = target.arxivId || res.target.arxivId || '';
      target = {
        docId,
        doi,
        arxivId,
        query:
          docId || doi || arxivId
            ? ''
            : res.target.pmid
              ? `PMID:${res.target.pmid}`
              : res.target.title || target.query
      };
      let notice = '';
      if (preselectedStance && res.statements.length > 0 && !res.statements.some(matchesFilters)) {
        const st = stanceText(preselectedStance);
        stanceFilter.clear();
        notice = t(
          `No ${st} citations found — showing all ${res.statements.length}.`,
          `未找到「${st}」类引用 — 已显示全部 ${res.statements.length} 条。`
        );
      }
      preselectedStance = null;
      if (statusEl) {
        statusEl.textContent = notice;
      }
      workbench?.recordAnalyzed(res.target);
      renderAll();
    } catch (err) {
      if (mounted && req.isCurrent(seq) && !isAbortError(err)) {
        if (statusEl) {
          statusEl.textContent = message(err);
        }
        toast(message(err));
      }
    } finally {
      if (mounted && req.isCurrent(seq) && refreshBtn) {
        refreshBtn.disabled = false;
      }
    }
  };

  return {
    id: 'citations',
    mount(host, ctx) {
      mounted = true;
      restored = false;
      shell = ctx;
      mobileFiltersOpen = false;
      tallyBtns.clear();
      facetChecks.clear();
      const startCtx = ctx.openContext();
      if (startCtx) {
        target = {
          docId: startCtx.docId ?? '',
          doi: startCtx.doi ?? '',
          arxivId: startCtx.arxivId ?? '',
          query: startCtx.query ?? ''
        };
        targetTitleHint = '';
        direction = startCtx.direction === 'references' ? 'references' : 'cited_by';
        clearFiltersOnly();
        const initStance = startCtx.stance ?? startCtx.filter;
        if (isStance(initStance)) {
          preselectedStance = initStance;
          stanceFilter.add(initStance);
        }
        expandedKeys.clear();
        otherCount = null;
        report = null;
      } else if (!hasCitationTarget(target)) {
        target.docId = ctx.activeDocId();
      }

      viewEl = el('section', 'cit-view');
      viewEl.setAttribute('aria-label', researchViewName('citations'));
      const topEl = el('header', 'cit-top');
      const headRow = el('div', 'cit-head');
      const titleWrap = el('div', 'cit-title-wrap');
      const controls = el('div', 'cit-head-controls');
      titleEl = el('h1', 'cit-title', researchViewName('citations'));
      bylineEl = el('p', 'cit-byline');
      bylineEl.hidden = true;
      titleWrap.append(titleEl, bylineEl);
      workbench = new CitationsWorkbench({
        docs: () => docs,
        target: () => target,
        currentTitle: currentTargetTitle,
        currentReadingDocId: () => shell?.activeDocId() || '',
        onSelectTarget: (next, hint) => {
          target = next;
          targetTitleHint = hint?.title ?? '';
          clearFiltersOnly();
          otherCount = null;
          report = null;
          expandedKeys.clear();
          renderAll();
          void loadReport(false);
        }
      });
      refreshBtn = mkBtn('btn cit-refresh-btn', t('Refresh', '刷新'), () => {
        void loadReport(true);
      });
      sciteLink = el('a', 'btn cit-scite-link', 'Scite ↗');
      sciteLink.target = '_blank';
      sciteLink.rel = 'noopener noreferrer';
      sciteLink.ariaLabel = t('Open Scite report', '打开 Scite 报告');
      sciteLink.hidden = true;
      mobileFiltersBtn = mkBtn('btn cit-filters-toggle', t('Filters', '筛选'), () => {
        mobileFiltersOpen = !mobileFiltersOpen;
        syncMobileFilters();
      });
      controls.append(workbench.pickerWrap, refreshBtn, sciteLink, mobileFiltersBtn);
      headRow.append(titleWrap, controls);
      const subRow = el('div', 'cit-subbar');
      const unitsEl = el('div', 'cit-units');
      const dirTabs = el('div', 'cit-dir-tabs');
      papersUnitEl = el('span', 'cit-unit');
      papersUnitEl.dataset.unit = 'papers';
      stmtsUnitEl = el('span', 'cit-unit');
      stmtsUnitEl.dataset.unit = 'statements';
      unitsEl.append(papersUnitEl, stmtsUnitEl);
      const switchDir = (next: CitationDirection) => {
        if (direction === next) {
          return;
        }
        otherCount = report ? report.tallies.citationStatements : null;
        direction = next;
        report = null;
        clearFiltersOnly();
        expandedKeys.clear();
        renderAll();
        void loadReport(false);
      };
      citedByBtn = mkBtn('btn cit-dir-btn', t('Cited by', '被引'), () => switchDir('cited_by'));
      citedByBtn.dataset.dir = 'cited_by';
      refsBtn = mkBtn('btn cit-dir-btn', t('References', '参考文献'), () =>
        switchDir('references')
      );
      refsBtn.dataset.dir = 'references';
      dirTabs.append(citedByBtn, refsBtn);
      subRow.append(unitsEl, dirTabs);
      bannerEl = el('div', 'cit-banner');
      bannerEl.setAttribute('role', 'status');
      bannerEl.hidden = true;
      topEl.append(headRow);

      const bodyEl = el('div', 'cit-body');
      const talliesWrap = el('div', 'cit-tallies-wrap');
      const talliesRow = el('div', 'cit-tallies');
      coverageEl = el('div', 'cit-coverage');
      coverageEl.hidden = true;
      coverageSummaryEl = el('span', 'cit-coverage-summary');
      coverageNoteEl = el('span', 'cit-coverage-note');
      coverageNoteEl.hidden = true;
      coverageEl.append(coverageSummaryEl, coverageNoteEl);
      for (const item of STANCE_ITEMS) {
        const btn = mkBtn('cit-tally-btn', '', () => toggleStance(item.key));
        const cnt = el('strong', 'cit-tally-count', '0');
        btn.dataset.stance = item.key;
        btn.append(
          el('span', 'cit-tally-ico', item.icon),
          el('span', 'cit-tally-name', t(item.en, item.zh)),
          cnt
        );
        tallyBtns.set(item.key, { btn, count: cnt });
        talliesRow.append(btn);
      }
      distBarEl = el('div', 'cit-dist-bar');
      distBarEl.setAttribute('role', 'img');
      talliesWrap.append(coverageEl, talliesRow, distBarEl);

      const splitEl = el('div', 'cit-split');
      const facetsEl = el('aside', 'cit-facets');
      const closeMobile = () => {
        mobileFiltersOpen = false;
        syncMobileFilters();
      };
      facetsBackdrop = el('div', 'cit-facets-backdrop');
      facetsBackdrop.hidden = true;
      facetsBackdrop.addEventListener('click', closeMobile);
      facetsEl.setAttribute('aria-label', t('Citation filters', '引用筛选'));
      facetsEl.addEventListener('keydown', e => {
        if (e.key === 'Escape' && mobileFiltersOpen && window.innerWidth <= 700) {
          e.preventDefault();
          e.stopPropagation();
          closeMobile();
          mobileFiltersBtn?.focus({ preventScroll: true });
        }
      });
      const fHead = el('div', 'cit-facets-head');
      const fClose = mkBtn('icon-btn cit-facets-close', '×', closeMobile);
      fClose.ariaLabel = t('Close filters', '关闭筛选');
      fHead.append(el('strong', '', t('Filters', '筛选条件')), fClose);
      const typeGroup = el('div', 'cit-facet-group');
      typeGroup.append(el('div', 'cit-facet-title', t('Citation Type', '引用立场')));
      for (const item of STANCE_ITEMS) {
        const row = el('label', 'cit-check-row');
        const cb = el('input', 'cit-check');
        const cnt = el('span', 'cit-facet-count', '0');
        cb.type = 'checkbox';
        cb.dataset.stance = item.key;
        cb.addEventListener('change', () => toggleStance(item.key));
        row.append(cb, el('span', 'cit-check-label', `${item.icon} ${t(item.en, item.zh)}`), cnt);
        facetChecks.set(item.key, { input: cb, count: cnt });
        typeGroup.append(row);
      }
      const mkFacet = (
        labelText: string,
        facet: string,
        opts: readonly (readonly [string, string])[],
        onChange: (v: string) => void
      ) => {
        const grp = el('label', 'cit-facet-group');
        const sel = mkSelect('cit-facet-select', opts, v => {
          onChange(v);
          syncFilterControls();
          renderList();
        });
        sel.dataset.facet = facet;
        grp.append(el('span', 'cit-facet-title', labelText), sel);
        return { grp, sel };
      };
      const secF = mkFacet(
        t('Section', '章节'),
        'section',
        [
          ['', researchText.all()],
          ...SECTIONS.map(s => [s, s === 'Unknown' ? t('Unknown', '未知') : s] as const)
        ],
        v => {
          filters.section = v;
        }
      );
      const srcF = mkFacet(
        t('Source', '来源'),
        'source',
        [
          ['all', researchText.all()],
          ['local', t('★ Local Offline Back-Citations', '★ 本地离线反引')],
          ['external', t('External', '外部来源')]
        ],
        v => {
          filters.source = v as SourceFilter;
        }
      );
      const selfRow = el('label', 'cit-check-row cit-self-row');
      selfCheck = el('input', 'cit-check');
      selfCheck.type = 'checkbox';
      selfCheck.dataset.facet = 'excludeSelf';
      selfCheck.addEventListener('change', () => {
        filters.excludeSelf = selfCheck!.checked;
        syncFilterControls();
        renderList();
      });
      selfRow.append(
        selfCheck,
        el('span', 'cit-check-label', t('Exclude self-citations', '排除自引'))
      );
      const yrF = mkFacet(
        t('Year', '年份'),
        'year',
        [
          ['all', researchText.all()],
          ['2y', t('Last 2Y', '近 2 年')],
          ['5y', t('Last 5Y', '近 5 年')]
        ],
        v => {
          filters.yearRange = v as YearFilter;
        }
      );
      sectionSelect = secF.sel;
      sourceSelect = srcF.sel;
      yearSelect = yrF.sel;
      clearBtn = mkBtn('btn cit-clear-btn', t('Clear filters', '重置筛选'), resetFilters);
      clearBtn.hidden = true;
      facetsEl.append(fHead, typeGroup, secF.grp, srcF.grp, selfRow, yrF.grp, clearBtn);

      const feedPane = el('div', 'cit-feed-pane');
      const toolbar = el('div', 'cit-toolbar');
      searchInput = el('input', 'search cit-search-input');
      searchInput.type = 'search';
      searchInput.value = filters.search;
      searchInput.ariaLabel = t('Search citation snippets', '搜索引用片段');
      searchInput.placeholder = t('Search snippets or titles…', '搜索引句内容或论文标题…');
      searchInput.addEventListener('input', () => {
        filters.search = searchInput!.value;
        syncFilterControls();
        renderList();
      });
      sortSelect = mkSelect(
        'cit-sort-select',
        [
          ['local', t('Local first', '本地反引优先')],
          ['newest', t('Newest', '最新优先')],
          ['influential', t('Influential', '高影响力优先')],
          ['contrasting', t('Contrasting first', '反驳优先')]
        ],
        v => {
          filters.sort = v as SortMode;
          renderList();
        }
      );
      sortSelect.ariaLabel = t('Sort citations', '排序方式');
      sortSelect.value = filters.sort;
      matchCountEl = el('span', 'cit-match-count');
      toolbar.append(searchInput, sortSelect, matchCountEl);
      statusEl = el('p', 'cit-status');
      statusEl.setAttribute('role', 'status');
      listEl = el('div', 'cit-list');
      feedPane.append(toolbar, statusEl, listEl);
      splitEl.append(facetsBackdrop, facetsEl, feedPane);
      bodyEl.append(workbench.recentStrip, subRow, bannerEl, talliesWrap, splitEl);
      viewEl.append(topEl, bodyEl);
      host.append(viewEl);
      renderAll();
      refreshDocs();
      void Promise.resolve()
        .then(() => Promise.resolve())
        .then(() => {
          if (mounted && !restored && !report) {
            void loadReport(false);
          }
        });
    },
    unmount() {
      mounted = false;
      req.abort();
      workbench?.dispose();
      workbench = undefined;
      tallyBtns.clear();
      facetChecks.clear();
    },
    saveState: (): SavedCitationsState => ({
      report,
      otherCount,
      direction,
      target: { ...target },
      filters: { ...filters },
      stances: [...stanceFilter],
      expanded: [...expandedKeys],
      listScrollTop: listEl?.scrollTop ?? 0
    }),
    restoreState(raw) {
      if (!raw || typeof raw !== 'object') {
        return;
      }
      const s = raw as SavedCitationsState;
      restored = true;
      req.abort();
      report = s.report ?? null;
      otherCount = s.otherCount ?? null;
      direction = s.direction === 'references' ? 'references' : 'cited_by';
      target = { ...emptyCitationTarget(), ...(s.target ?? {}) };
      filters = { ...defaultFilters(), ...(s.filters ?? {}) };
      stanceFilter.clear();
      for (const st of s.stances ?? []) {
        if (isStance(st)) {
          stanceFilter.add(st);
        }
      }
      expandedKeys.clear();
      for (const k of s.expanded ?? []) {
        expandedKeys.add(k);
      }
      if (searchInput) {
        searchInput.value = filters.search;
      }
      if (sortSelect) {
        sortSelect.value = filters.sort;
      }
      workbench?.sync();
      renderAll();
      if (listEl) {
        listEl.scrollTop = s.listScrollTop ?? 0;
      }
    },
    handleEscape() {
      if (workbench?.isOpen()) {
        workbench.close(true);
        return true;
      }
      if (!mobileFiltersOpen || window.innerWidth > 700) {
        return false;
      }
      mobileFiltersOpen = false;
      syncMobileFilters();
      mobileFiltersBtn?.focus({ preventScroll: true });
      return true;
    },
    onDocumentMutated(docId, deleted) {
      if (!deleted) {
        refreshDocs();
        return;
      }
      docs = docs.filter(d => d.id !== docId);
      for (const [k, id] of savedMap) {
        if (id === docId) {
          savedMap.delete(k);
        }
      }
      if (target.docId === docId) {
        target = emptyCitationTarget(docs[0]?.id ?? '');
        targetTitleHint = '';
        clearFiltersOnly();
        report = null;
        otherCount = null;
      }
      workbench?.onDocDeleted(docId);
      if (mounted) {
        renderAll();
      }
    }
  };
}
