import {
  coverageFromTallies,
  formatCitationCoverageSummary,
  formatStanceCount
} from '../../shared/citation-coverage.js';
import type { CitationStance, CitationSummary } from '../../shared/citation-stance-types.js';
import type { DocumentInfo } from '../../shared/types.js';
import { api, el, isZhLocale, readerLabel as t, safeWeb, type ReaderPort } from '../ui.js';
import { researchViewName } from './labels.js';
import { mkBtn } from './paper-intake.js';

export const STANCE_ITEMS: readonly {
  key: CitationStance;
  icon: string;
  en: string;
  zh: string;
}[] = [
  { key: 'supporting', icon: '✓', en: 'Supporting', zh: '支持' },
  { key: 'extending', icon: '↗', en: 'Extending', zh: '拓展' },
  { key: 'contrasting', icon: '⊘', en: 'Contrasting', zh: '反驳' },
  { key: 'mentioning', icon: '💬', en: 'Mentioning', zh: '提及' },
  { key: 'unclassified', icon: '○', en: 'Unclassified', zh: '未分类' }
];

export const stanceText = (stance: CitationStance): string => {
  const m = STANCE_ITEMS.find(x => x.key === stance) ?? STANCE_ITEMS[4];
  return t(m.en, m.zh);
};

export const stanceBadge = (stance: CitationStance): string => {
  const m = STANCE_ITEMS.find(x => x.key === stance) ?? STANCE_ITEMS[4];
  return `${m.icon} ${t(m.en, m.zh)}`;
};

let summarySeq = 0;

export function mountReferenceCitations(
  app: ReaderPort,
  doc: DocumentInfo,
  parent: HTMLElement
): void {
  if (!app.openResearchWorkspace) {
    return;
  }
  const openCitations = (stance?: CitationStance) =>
    app.openResearchWorkspace?.('citations', { docId: doc.id, ...(stance ? { stance } : {}) });
  const section = el('section', 'ref-cit-box my-3 pt-2.5 border-0 border-t border-line');
  section.setAttribute('aria-label', researchViewName('citations'));
  const head = el('div', 'ref-cit-head flex items-center justify-between gap-1.5 mb-2');
  const heading = el('h3', 'text-xs font-[650] text-muted m-0', researchViewName('citations'));
  const localTag = el(
    'span',
    'ref-cit-local px-[7px] py-px rounded-pill text-[11px] font-[650] bg-[var(--cit-sup-bg)] text-[var(--cit-sup-ink)] border border-[var(--cit-sup-bd)] whitespace-nowrap'
  );
  localTag.hidden = true;
  head.append(heading, localTag);
  const body = el('div', 'ref-cit-body');
  const actions = el('div', 'ref-cit-actions flex flex-wrap gap-1.5');
  const allBtn = mkBtn(
    'btn ref-cit-all mobile:min-h-11 mobile:min-w-11',
    t('⤢ All citations', '⤢ 查看全部引用分析'),
    () => openCitations()
  );
  const sciteLink = el(
    'a',
    'btn ref-cit-scite inline-flex items-center justify-center no-underline whitespace-nowrap mobile:min-h-11 mobile:min-w-11',
    'Scite ↗'
  );
  sciteLink.target = '_blank';
  sciteLink.rel = 'noopener noreferrer';
  sciteLink.ariaLabel = t('Open Scite report', '打开 Scite 报告');
  sciteLink.hidden = true;
  actions.append(allBtn, sciteLink);
  body.append(
    el(
      'p',
      'ref-cit-loading m-0 mb-2 text-xs text-muted',
      t('Checking citations…', '正在检查引用…')
    )
  );
  section.append(head, body, actions);
  parent.append(section);

  const pillCls =
    'ref-cit-pill inline-flex items-center min-h-[26px] min-w-6 mobile:min-h-11 mobile:min-w-11 px-2 py-0.5 rounded-pill border data-[pending=true]:border-dashed text-xs font-semibold tabular-nums hover:border-purple motion-safe:transition-colors motion-safe:duration-150';
  const renderSummary = (summary: CitationSummary) => {
    const { tallies } = summary;
    const zh = isZhLocale();
    const cov = summary.coverage ?? coverageFromTallies(tallies, summary.hasCachedExternal);
    localTag.hidden = tallies.localBackCitations <= 0;
    if (!localTag.hidden) {
      localTag.textContent = t(
        `★ ${tallies.localBackCitations} local`,
        `★ ${tallies.localBackCitations} 本地反引`
      );
    }
    const href = safeWeb(summary.sciteUrl);
    sciteLink.hidden = !href;
    if (href) {
      sciteLink.href = href;
    }
    const row = el('div', 'ref-cit-tallies flex flex-wrap gap-1.5 mb-2');
    const totalBtn = mkBtn(
      pillCls,
      t(`Total ${tallies.citationStatements}`, `总计 ${tallies.citationStatements}`),
      () => openCitations()
    );
    totalBtn.dataset.stance = 'all';
    totalBtn.ariaLabel = totalBtn.title = formatCitationCoverageSummary(cov, zh);
    row.append(totalBtn);
    for (const item of STANCE_ITEMS) {
      if (item.key === 'unclassified') {
        continue;
      }
      const count = tallies[item.key];
      const disp = formatStanceCount(item.key, count, cov, zh);
      const btn = mkBtn(
        `${pillCls}${!disp.pending && count === 0 ? ' is-zero' : ''}`,
        `${item.icon} ${t(item.en, item.zh)} ${disp.text}`,
        () => openCitations(count > 0 ? item.key : undefined)
      );
      btn.dataset.stance = item.key;
      if (disp.pending) {
        btn.dataset.pending = 'true';
      }
      btn.ariaLabel = btn.title = `${t(item.en, item.zh)}: ${disp.detail}`;
      row.append(btn);
    }
    body.replaceChildren(row);
  };

  const seq = ++summarySeq;
  void api('citations.summary', { docId: doc.id })
    .then(summary => {
      if (seq !== summarySeq || !section.isConnected || app.doc.id !== doc.id) {
        return;
      }
      renderSummary(summary);
    })
    .catch(() => {
      if (seq !== summarySeq || !section.isConnected || app.doc.id !== doc.id) {
        return;
      }
      body.replaceChildren();
    });
}
