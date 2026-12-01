import { useLayoutEffect, useRef } from 'preact/hooks';
import type { CitationStance, CitationStatement } from '../../shared/citation-stance-types.js';
import { message, readerLabel as t, safeWeb, toast } from '../ui.js';
import { CIT_SELECT_CLS } from './citations-facets.js';
import { activeFacetCount, formatAuthors, SNIPPET_CAP } from './citations-model.js';
import type { CitationsStore } from './citations-state.js';
import { researchText } from './labels.js';
import { renderPaperActions } from './paper-intake.js';
import { STANCE_ITEMS, stanceBadge } from './reference-citations.js';

const SRC_LABEL: Record<CitationStatement['source'], () => string> = {
  local: () => t('★ Local', '★ 本地反引'),
  s2: () => 'Semantic Scholar',
  europepmc: () => 'Europe PMC',
  openalex: () => 'OpenAlex'
};
const PILL =
  'inline-flex items-center px-2 py-0.5 rounded-pill text-xs font-semibold whitespace-nowrap';
const ROW = 'flex items-center flex-wrap gap-2';
const PILL_DEF = `cit-pill ${PILL} border border-line bg-surface-sunken text-muted`;
const PILL_LOC = `cit-pill is-local ${PILL} border border-[var(--cit-sup-bd)] bg-[var(--cit-sup-bg)] text-[var(--cit-sup-ink)]`;
const PILL_PURP = `${PILL} border border-[var(--quote-border)] bg-lavender text-purple`;

const jumpDocOf = (stmt: CitationStatement, targetDocId?: string) => {
  if (stmt.source !== 'local') {
    return undefined;
  }
  return stmt.direction === 'references' ? stmt.docId || targetDocId : stmt.citingDocId;
};

function CitationCard({ stmt, store }: { stmt: CitationStatement; store: CitationsStore }) {
  const s = store.ui.value;
  const { citingKey: key, citingTitle, citingAuthors, citingYear, stance, source, section } = stmt;
  const paper = store.toGraphPaper(stmt);
  const saving = s.savingKeys.includes(key);
  const expanded = s.expanded.includes(key);
  const cardRef = useRef<HTMLElement>(null);
  const slotRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const sh = store.shell;
    if (cardRef.current) {
      sh?.paperFloatBar?.attach(cardRef.current, {
        paper,
        onSaved: doc => store.onPaperSaved(key, doc)
      });
    }
    if (slotRef.current && source !== 'local') {
      renderPaperActions(slotRef.current, paper, {
        prefix: 'cit',
        busy: saving,
        openLabel: researchText.open(),
        arxivFormat: sh?.arxivFormat?.(),
        onOpen: docId => void sh?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e))),
        onSave: fmt => void store.saveStatementPaper(stmt, fmt)
      });
    }
  }, [stmt, key, source, paper.inLibrary, paper.docId, saving, store]);

  const by = [formatAuthors(citingAuthors), citingYear ? String(citingYear) : '']
    .filter(Boolean)
    .join(' · ');
  const cleanCtx = stmt.context.trim();
  const isLong = cleanCtx.length > SNIPPET_CAP;
  const shownCtx = isLong && !expanded ? `${cleanCtx.slice(0, SNIPPET_CAP).trimEnd()}…` : cleanCtx;
  const jumpDocId = jumpDocOf(stmt, s.report?.target.docId);
  const extHref = source === 'local' ? safeWeb(stmt.citingUrl) : undefined;
  const onJump = () =>
    void store.shell
      ?.inspectInReader({
        docId: jumpDocId!,
        page: stmt.citingPage!,
        quote: cleanCtx.slice(0, 120)
      })
      .catch(err => toast(message(err)));

  return (
    <article
      ref={cardRef}
      class="cit-card grid gap-3 px-3 py-5 border-0 border-b border-line rounded-md bg-transparent text-desk-ink hover:bg-surface-sunken motion-safe:transition-colors motion-safe:duration-150"
      data-citing-key={key}
      data-stance={stance}
      data-source={source}
    >
      <div class="cit-card-head grid gap-1">
        <h3 class="cit-card-title m-0 text-base font-semibold leading-[1.38] [overflow-wrap:anywhere]">
          {citingTitle}
        </h3>
        <div class={`cit-card-meta ${ROW}`}>
          {by && <span class="cit-meta-text text-xs text-muted">{by}</span>}
          <span class={source === 'local' ? PILL_LOC : PILL_DEF}>{SRC_LABEL[source]()}</span>
          {section !== 'Unknown' && <span class={`${PILL_DEF} is-sec`}>{section}</span>}
          {stmt.isSelfCitation && (
            <span class={`cit-pill is-self ${PILL} border border-warn-border bg-warn-bg text-warn`}>
              {t('Self-citation', '自引')}
            </span>
          )}
          {stmt.isInfluential && (
            <span class={`cit-pill is-infl ${PILL_PURP}`}>{t('Influential', '高影响')}</span>
          )}
        </div>
      </div>
      <div class={`cit-card-stance ${ROW}`}>
        <span class={`cit-stance-badge ${PILL} border`} data-stance={stance}>
          {stanceBadge(stance)}
        </span>
        <span class={`cit-manual-tag ${PILL_PURP}`} hidden={!stmt.manualOverride}>
          {t('✎ Manual', '✎ 已人工确认')}
        </span>
        <span
          class="cit-rationale text-[13px] text-muted leading-[1.5] [overflow-wrap:anywhere]"
          hidden={!stmt.rationale}
        >
          {stmt.rationale}
        </span>
      </div>
      <div class="cit-card-ctx grid gap-1 py-1 ps-3 pe-0 border-0 border-s-2 border-line rounded-none bg-transparent">
        {!cleanCtx ? (
          <p class="cit-no-ctx m-0 text-[13px] text-muted italic">
            {t('Context unavailable', '上游未提供引文语境')}
          </p>
        ) : (
          <>
            <p class="cit-ctx-text m-0 text-sm leading-[1.6] [overflow-wrap:anywhere]">
              {shownCtx}
            </p>
            {isLong && (
              <button
                type="button"
                class="text-btn cit-expand-btn justify-self-start min-h-6 p-1 text-xs"
                aria-expanded={expanded ? 'true' : 'false'}
                onClick={() => store.toggle('expanded', key)}
              >
                {expanded ? t('Show less', '收起上下文') : t('Show more context', '展开更多上下文')}
              </button>
            )}
          </>
        )}
      </div>
      <div class={`cit-card-actions ${ROW} pt-1`}>
        {jumpDocId && stmt.citingPage && (
          <button type="button" class="btn primary cit-jump-btn" onClick={onJump}>
            {t(`Jump to p. ${stmt.citingPage} ↗`, `跳转至第 ${stmt.citingPage} 页 ↗`)}
          </button>
        )}
        <select
          class={`cit-reclass-select ${CIT_SELECT_CLS}`}
          aria-label={t('Reclassify citation stance', '重新分类引用立场')}
          data-citing-key={key}
          value={stance}
          disabled={s.reclassifyingKeys.includes(key)}
          onChange={e => void store.reclassify(stmt, e.currentTarget.value as CitationStance)}
        >
          {STANCE_ITEMS.map(item => (
            <option key={item.key} value={item.key}>{`${item.icon} ${t(item.en, item.zh)}`}</option>
          ))}
        </select>
        {source !== 'local' && (
          <span ref={slotRef} class={`cit-save-slot ${ROW}`} data-citing-key={key} />
        )}
        {extHref && (
          <a
            class="external cit-ext-link inline-flex items-center min-h-6 min-w-6 text-xs"
            href={extHref}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('Source ↗', '来源 ↗')}
          </a>
        )}
      </div>
    </article>
  );
}

export function CitationsFeed(p: {
  store: CitationsStore;
  statements: readonly CitationStatement[];
}) {
  const s = p.store.ui.value;
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    p.store.setListEl(listRef.current);
    return () => p.store.setListEl(null);
  }, [p.store]);

  useLayoutEffect(() => {
    const hint = s.focusHint;
    const list = listRef.current;
    if (!hint || !list) {
      return;
    }
    if (hint.removed) {
      list.scrollTop = hint.scrollTop;
      const clearBtn = p.store.refs.clear;
      const fb =
        clearBtn && !clearBtn.hidden && clearBtn.offsetParent ? clearBtn : p.store.refs.search;
      (list.querySelector<HTMLElement>('.cit-reclass-select') ?? fb)?.focus({
        preventScroll: true
      });
      return;
    }
    const sel = `.cit-reclass-select[data-citing-key="${CSS.escape(hint.key)}"]`;
    list.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
  }, [s.focusHint, p.store]);

  const hasFilters = activeFacetCount(s.filters, s.stances) > 0 || Boolean(s.filters.search.trim());
  const total = s.report?.statements.length ?? 0;
  const emptyMsg = total
    ? t('No citation statements match the active filters.', '没有符合当前筛选条件的引用语句。')
    : t('No citations found for this paper yet.', '暂未找到该文献的引用记录。');

  return (
    <>
      <p
        class="cit-status m-0 px-3.5 pt-1.5 text-xs text-muted flex-none empty:hidden"
        role="status"
      >
        {s.statusMsg}
      </p>
      <div
        ref={listRef}
        class="cit-list flex-1 min-h-0 overflow-auto overscroll-contain px-5 pt-4 pb-6 flex flex-col gap-1 bg-paper max-[700px]:overflow-visible max-[700px]:px-2.5 max-[700px]:pt-2 max-[700px]:pb-[calc(140px+env(safe-area-inset-bottom))]"
      >
        {s.report && !p.statements.length && (
          <div class="cit-empty mx-auto my-8 max-w-[440px] text-center text-sm text-muted grid justify-items-center gap-3">
            <p class="m-0">{emptyMsg}</p>
            {total > 0 && hasFilters && (
              <button type="button" class="btn cit-show-all-btn" onClick={p.store.resetFilters}>
                {t('Show all', '显示全部')}
              </button>
            )}
          </div>
        )}
        {p.statements.map(stmt => (
          <CitationCard key={stmt.citingKey} stmt={stmt} store={p.store} />
        ))}
      </div>
    </>
  );
}
