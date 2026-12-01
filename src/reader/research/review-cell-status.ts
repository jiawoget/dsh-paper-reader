import {
  isHumanVerified,
  resolveCellState,
  resolveQuoteStatus,
  type ExtractionCell,
  type ExtractionCellState,
  type ReviewColumn,
  type ReviewDecision
} from '../../shared/review-types.js';
import { quoteLocator } from '../../shared/source-link.js';
import type { DocumentInfo } from '../../shared/types.js';
import { abstractOnlyLabel } from '../abstract-attach.js';
import { el, readerLabel as t } from '../ui.js';
import { researchText } from './labels.js';

type CellBadgeKind = 'human-verified' | 'located' | 'manual' | 'unverified' | 'error' | 'empty';
interface CellBadgeInfo {
  kind: CellBadgeKind;
  short: string;
  full: string;
}
interface CellDisplayInfo {
  state: ExtractionCellState;
  text: string;
  isStatePill: boolean;
  badge: CellBadgeInfo;
}
export interface EvidenceLinkInfo {
  href: string;
  label: string;
  page: number;
  quote?: string;
  hasLocatedPage: boolean;
  quoteLocated: boolean;
}

const COL_ZH: Readonly<Record<string, string>> = {
  research_question: '研究问题',
  method: '方法',
  key_findings: '核心发现',
  datasets: '数据集',
  key_metrics: '核心指标',
  main_result: '主要结果',
  limitations: '局限性',
  population: '研究人群 (P)',
  intervention: '干预措施 (I)',
  comparator: '对照组 (C)',
  outcome: '结局指标 (O)',
  study_design: '研究设计',
  sample_size: '样本量',
  code_repo: '代码仓库',
  primary_endpoint: '主要终点',
  adverse_events: '不良事件'
};

export const reviewColLabel = (col: Pick<ReviewColumn, 'id' | 'name'>): string =>
  Object.hasOwn(COL_ZH, col.id) ? t(col.name, COL_ZH[col.id]) : col.name;
export const coverageLabel = (kind: DocumentInfo['kind']): string =>
  kind === 'abstract' ? abstractOnlyLabel() : t('Full text', '全文');
export const sourceCoverageBadge = (doc: Pick<DocumentInfo, 'kind'>): HTMLElement =>
  el(
    'span',
    `rt-src-badge ${doc.kind === 'abstract' ? 'is-abstract' : 'is-pdf'}`,
    coverageLabel(doc.kind)
  );
export const decisionLabel = (d: ReviewDecision): string =>
  d === 'yes' ? t('Yes', '纳入') : d === 'no' ? t('No', '排除') : t('Maybe', '待定');

export function miniCellBadge(b: CellBadgeInfo): HTMLElement {
  const s = el('span', `rt-cell-badge is-${b.kind}`, b.short);
  s.title = b.full;
  return s;
}

export function renderCellContent(
  target: HTMLElement,
  valCls: string,
  info: CellDisplayInfo,
  prefix?: HTMLElement
): void {
  const valWrap = el('span', valCls);
  if (info.isStatePill) {
    valWrap.append(el('span', `rt-state-pill is-${info.state}`, info.text));
  } else {
    valWrap.textContent = info.text;
  }
  target.dataset.cellState = info.state;
  target.append(
    ...(prefix ? [prefix] : []),
    valWrap,
    ...(info.badge.short ? [miniCellBadge(info.badge)] : [])
  );
}

export function canHumanVerify(
  cell: ExtractionCell | undefined,
  docKind: DocumentInfo['kind']
): boolean {
  const st = resolveCellState(cell, docKind);
  return Boolean(cell && (st === 'extracted' || st === 'not_reported'));
}

export function cellDisplayInfo(
  cell: ExtractionCell | undefined,
  docKind: DocumentInfo['kind'],
  isScreening = false
): CellDisplayInfo {
  const state = resolveCellState(cell, docKind);
  if (state === 'failed') {
    return {
      state,
      text: researchText.reviewStateFailed(),
      isStatePill: true,
      badge: { kind: 'error', short: '', full: t('! Failed', '! 提取失败') }
    };
  }
  if (state === 'not_run') {
    return {
      state,
      text: isScreening ? '—' : researchText.reviewStateNotRun(),
      isStatePill: !isScreening,
      badge: { kind: 'empty', short: '', full: researchText.reviewStateNotRun() }
    };
  }
  if (state === 'insufficient_source') {
    return {
      state,
      text: researchText.reviewStateAbstractOnly(),
      isStatePill: true,
      badge: {
        kind: 'empty',
        short: '',
        full: t('Insufficient source (abstract only)', '信息不足（仅摘要）')
      }
    };
  }
  const human = isHumanVerified(cell);
  if (state === 'not_reported') {
    const badge: CellBadgeInfo = human
      ? {
          kind: 'human-verified',
          short: '✓',
          full: t('✓ Human verified · Not reported', '✓ 已人工核实 · 未报告')
        }
      : { kind: 'empty', short: '', full: t('Not reported in paper', '原文未报告') };
    return { state, text: researchText.reviewStateNotReported(), isStatePill: true, badge };
  }
  const text =
    isScreening && cell?.value ? decisionLabel(cell.value as ReviewDecision) : (cell?.value ?? '');
  if (cell?.manualOverride) {
    return {
      state,
      text,
      isStatePill: false,
      badge: {
        kind: 'manual',
        short: '✎',
        full: human
          ? researchText.reviewHumanVerifiedManual()
          : t('✎ Manual override', '✎ 人工覆写')
      }
    };
  }
  if (human) {
    return {
      state,
      text,
      isStatePill: false,
      badge: {
        kind: 'human-verified',
        short: '✓',
        full: t('✓ Human verified (value & conditions)', '✓ 已人工核实（数值与条件）')
      }
    };
  }
  if (resolveQuoteStatus(cell) === 'located') {
    return {
      state,
      text,
      isStatePill: false,
      badge: {
        kind: 'located',
        short: '◇',
        full: t('◇ Quote located · Awaiting human verification', '◇ 引句已定位 · 待人工核实')
      }
    };
  }
  return {
    state,
    text,
    isStatePill: false,
    badge: {
      kind: 'unverified',
      short: '⚠',
      full: t('⚠ Quote not located · Awaiting human verification', '⚠ 引句未定位 · 待人工核实')
    }
  };
}

export function quoteStatusInfo(
  cell: ExtractionCell | undefined,
  docKind: DocumentInfo['kind']
): { kind: CellBadgeKind; text: string } {
  const state = resolveCellState(cell, docKind);
  if (state === 'failed') {
    return { kind: 'error', text: t('! Extraction failed', '! 提取失败') };
  }
  if (state === 'not_run') {
    return { kind: 'empty', text: t('Not extracted yet', '尚未提取') };
  }
  if (state === 'insufficient_source') {
    return { kind: 'empty', text: t('Insufficient source (abstract only)', '信息不足（仅摘要）') };
  }
  if (state === 'not_reported') {
    return { kind: 'empty', text: t('Not reported in source', '原文未报告') };
  }
  const qs = resolveQuoteStatus(cell);
  if (qs === 'located') {
    if (docKind !== 'abstract' && cell?.page) {
      return { kind: 'located', text: researchText.reviewQuoteLocatedPage(cell.page) };
    }
    if (docKind === 'abstract' || cell?.sourceKind === 'abstract') {
      return { kind: 'located', text: researchText.reviewQuoteLocatedAbstract() };
    }
    return { kind: 'located', text: researchText.reviewQuoteLocated() };
  }
  return {
    kind: 'unverified',
    text: qs === 'unlocated' ? researchText.reviewQuoteUnlocated() : researchText.reviewQuoteNone()
  };
}

export function humanStatusInfo(cell: ExtractionCell | undefined): {
  verified: boolean;
  text: string;
} {
  const verified = isHumanVerified(cell);
  return {
    verified,
    text: verified
      ? cell?.manualOverride
        ? researchText.reviewHumanVerifiedManual()
        : researchText.reviewHumanVerified()
      : researchText.reviewHumanPending()
  };
}

export function evidenceLinkInfo(doc: DocumentInfo, cell?: ExtractionCell): EvidenceLinkInfo {
  const quoteLocated = resolveQuoteStatus(cell) === 'located';
  const locatedPage =
    doc.kind !== 'abstract' &&
    quoteLocated &&
    typeof cell?.page === 'number' &&
    Number.isSafeInteger(cell.page) &&
    cell.page >= 1
      ? cell.page
      : null;
  const quote = quoteLocated && cell?.quote?.trim() ? cell.quote.trim() : undefined;
  const url = new URL('index.html', location.href);
  url.searchParams.set('doc', doc.id);
  if (locatedPage) {
    url.searchParams.set('page', String(locatedPage));
  }
  if (quote) {
    url.searchParams.set('quote', quoteLocator(quote));
  }
  const label =
    doc.kind === 'abstract'
      ? researchText.reviewOpenAbstract()
      : locatedPage
        ? researchText.reviewJumpPage(locatedPage)
        : researchText.reviewOpenPaper();
  return {
    href: url.href,
    label,
    page: locatedPage ?? 1,
    quote,
    hasLocatedPage: Boolean(locatedPage),
    quoteLocated
  };
}
