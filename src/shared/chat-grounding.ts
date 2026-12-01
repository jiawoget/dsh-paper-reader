import { extendStopwords, STOPWORDS_EN } from './academic-utils.js';
import type { ChatExchange, ChatSource, EvidenceScope, PaperEvidence } from './core-types.js';
export type { EvidenceScope } from './core-types.js';
export interface ClaimEvidenceMeta {
  scope: EvidenceScope;
  inspectedPages: number[];
  pageCount?: number;
  figureLabel?: string;
  uninspectedPages: boolean;
}

const scopes = new Set<string>(['crop_only', 'selection_only', 'current_page', 'retrieved_pages']);
const STOP_WORDS = extendStopwords(STOPWORDS_EN, ['what', 'does', 'how', 'paper']);
const figureQueryRe =
  /\b(?:fig(?:ure)?s?|tables?|charts?|plots?|graphs?|benchmarks?|metrics?)\b|图(?:表|像|示)?|表(?:格)?|指标/iu;
const figureCaptionRe = /(?:^|[\n.])\s*(?:fig(?:ure)?\.?|table|图|表)\s*\d+/imu;
const figureLabelRe = /^(?:Fig(?:ure)?\.?|Table|图|表)\s*\d+(?:\([a-z0-9]+\)|[a-z])?$/iu;

export const isEvidenceScope = (value: unknown): value is EvidenceScope =>
  typeof value === 'string' && scopes.has(value);
export const figureLabelFromText = (label: string): string | undefined => {
  const name = label.split(' · ').at(-1)?.trim() ?? '';
  return figureLabelRe.test(name) ? name : undefined;
};
const uniqueSortedPages = (pages: readonly (number | undefined)[]): number[] =>
  [
    ...new Set(
      pages.filter((p): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1)
    )
  ].sort((a, b) => a - b);

export function selectionEvidenceScope(opts: {
  isCrop: boolean;
  isolated: boolean;
  page?: number;
  priorPages?: readonly number[];
}): EvidenceScope {
  if (opts.isolated) {
    return opts.isCrop ? 'crop_only' : 'selection_only';
  }
  return opts.priorPages?.some(page => page !== opts.page) ? 'retrieved_pages' : 'current_page';
}

export function paperEvidenceMeta(paper: PaperEvidence): ClaimEvidenceMeta {
  const inspectedPages = uniqueSortedPages(paper.excerpts.map(e => e.page));
  return {
    scope: 'retrieved_pages',
    inspectedPages,
    pageCount: paper.pageCount,
    uninspectedPages: paper.partial || inspectedPages.length < paper.pageCount
  };
}

export function passageEvidenceMeta(opts: {
  scope?: EvidenceScope;
  page?: number;
  label?: string;
  hasImage: boolean;
  priorPages?: readonly number[];
  priorLabels?: readonly string[];
}): ClaimEvidenceMeta {
  const priorPages = uniqueSortedPages([
    ...(opts.priorPages ?? []),
    ...(opts.priorLabels ?? []).map(t => Number(/(?:page|p[.]|第)\s*(\d+)/iu.exec(t)?.[1] ?? 0))
  ]);
  const scope =
    opts.scope ??
    selectionEvidenceScope({ isCrop: opts.hasImage, isolated: false, page: opts.page, priorPages });
  const isolated = scope === 'crop_only' || scope === 'selection_only';
  return {
    scope,
    inspectedPages: uniqueSortedPages(isolated ? [opts.page] : [opts.page, ...priorPages]),
    figureLabel: opts.label ? figureLabelFromText(opts.label) : undefined,
    uninspectedPages: true
  };
}

export function formatInspectedPages(pages: readonly number[], zh = false): string {
  const sorted = uniqueSortedPages(pages);
  if (!sorted.length) {
    return '';
  }
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) {
      j++;
    }
    const span =
      j - i >= 2
        ? `${sorted[i]}–${sorted[j]}`
        : sorted
            .slice(i, j + 1)
            .map(String)
            .join(zh ? '、' : ', p. ');
    ranges.push(zh ? span : 'p. ' + span);
    i = j + 1;
  }
  const compact = ranges.length > 6 ? [...ranges.slice(0, 5), '…', ranges.at(-1)!] : ranges;
  return zh ? `第 ${compact.join('、')} 页` : compact.join(', ');
}

function scopeDescription(
  meta: ClaimEvidenceMeta,
  detail: string,
  pages: string,
  pDetail: string
): string {
  if (meta.scope === 'crop_only') {
    return `Evidence scope: current crop only${detail}; prior conversation history and other pages were excluded.`;
  }
  if (meta.scope === 'selection_only') {
    return `Evidence scope: current selection only${detail}; prior conversation history and other pages were excluded.`;
  }
  if (meta.scope === 'current_page') {
    return `Evidence scope: current crop/selection${detail}; other pages were not inspected.`;
  }
  if (meta.uninspectedPages) {
    const total = meta.pageCount
      ? `; ${meta.inspectedPages.length} of ${meta.pageCount} pages`
      : '';
    const range = pages ? ` (${pages}${total})` : '';
    return `Evidence scope: partial page excerpts${range}; uninspected pages exist.`;
  }
  return `Evidence scope: extracted text from inspected pages${pDetail}; figure visuals not captured in text may be unseen.`;
}

export function groundingPrompt(meta: ClaimEvidenceMeta): string {
  const pages = formatInspectedPages(meta.inspectedPages);
  const anchor = [meta.figureLabel, pages].filter(Boolean).join(', ');
  const detail = anchor ? ` (${anchor})` : '';
  const pDetail = pages ? ` (${pages})` : '';
  const scopeLine = scopeDescription(meta, detail, pages, pDetail);
  const citeRule =
    'Ground every factual, numeric, and figure/table claim by citing its exact inspected source—(p. N), figure/table label, or "current crop".';
  const negRule = meta.uninspectedPages
    ? `Never make a whole-paper negative claim (such as "the paper has no figure/metric X") about uninspected pages. If a requested figure, table, or metric is absent from what you received, state: "Not shown in the inspected pages/crop${pDetail}; other pages were not checked."`
    : `Do not claim a figure or metric does not exist anywhere in the paper unless verified across the supplied pages; if absent from extracted text, state it was not found in the inspected text excerpts${pDetail}.`;
  return `${scopeLine} ${citeRule} ${negRule}`;
}

export function createPageScorer(query: string): (page: number, text: string) => number {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(
    t => !STOP_WORDS.has(t)
  );
  const unitTerms = [
    ...new Set(
      (query.toLowerCase().match(/[a-z]+\s*\/\s*[a-z]+/g) ?? []).map(u => u.replace(/\s+/g, ''))
    )
  ];
  const mentionedPages = new Set(
    [...query.matchAll(/(?:page|p[.]|第)\s*(\d+)/giu)].map(m => Number(m[1]))
  );
  const figPatterns = [
    ...new Set(
      [...query.matchAll(/(?:fig(?:ure)?\.?|table|图|表)\s*(\d+)/giu)].map(m => Number(m[1]))
    )
  ].map(n => new RegExp(`(?:fig(?:ure)?\\.?|table|图|表)\\s*${n}(?!\\d)`, 'iu'));
  const asksFigure = figureQueryRe.test(query);
  return (page: number, text: string): number => {
    const lower = text.toLowerCase();
    let score =
      terms.reduce((sum, term) => sum + (lower.includes(term) ? 1 : 0), 0) +
      (mentionedPages.has(page) ? 4 : 0);
    for (const unit of unitTerms) {
      if (lower.replace(/\s+/g, '').includes(unit) || lower.includes(unit.replace('/s', 's/s'))) {
        score += 2;
      }
    }
    for (const pattern of figPatterns) {
      if (pattern.test(text)) {
        score += 5;
      }
    }
    if (asksFigure && figureCaptionRe.test(text)) {
      score += 2;
    }
    return score;
  };
}

function partialPaperNotice(
  pageCount: number,
  pagesUsed: number,
  pages: string,
  zh: boolean
): string {
  if (pages) {
    return zh
      ? `已检阅：${pages}（全篇 ${pageCount} 页中的 ${pagesUsed} 页）`
      : `Inspected: ${pages} (${pagesUsed} of ${pageCount} pages)`;
  }
  return zh
    ? `依据全篇 ${pageCount} 页中的 ${pagesUsed} 页摘录作答。`
    : `Based on excerpts from ${pagesUsed} of ${pageCount} pages.`;
}

export function paperEvidenceNotice(
  coverage: ChatExchange['coverage'],
  isBook: boolean,
  zh: boolean
): string | undefined {
  if (!coverage) {
    return;
  }
  if (isBook) {
    if (!coverage.partial) {
      return undefined;
    }
    return zh ? '依据书中小节作答。' : 'Based on a section of this book.';
  }
  const pages = coverage.inspectedPages?.length
    ? formatInspectedPages(coverage.inspectedPages, zh)
    : '';
  if (coverage.partial) {
    return partialPaperNotice(coverage.pageCount, coverage.pagesUsed, pages, zh);
  }
  if (!pages) {
    return undefined;
  }
  return zh ? `已检阅：${pages}` : `Inspected: ${pages}`;
}

function formatSelectionPlace(source: ChatSource | undefined, isWeb: boolean, zh: boolean): string {
  if (!source) {
    return '';
  }
  if (isWeb) {
    return source.label || (zh ? '文章' : 'Article');
  }
  return zh ? `第 ${source.page} 页` : `p. ${source.page}`;
}

function isolatedSelectionNotice(kind: 'crop' | 'selection', loc: string, zh: boolean): string {
  const detail = loc ? `${loc}${zh ? '，' : ', '}` : '';
  if (kind === 'crop') {
    return zh
      ? `依据：仅此截图（${detail}未带历史）`
      : `Source: This crop only (${detail}no history)`;
  }
  return zh
    ? `依据：仅此选段（${detail}未带历史）`
    : `Source: Selection only (${detail}no history)`;
}

export function selectionEvidenceNotice(opts: {
  scope?: EvidenceScope;
  source?: ChatSource;
  isCrop: boolean;
  isWeb?: boolean;
  zh: boolean;
}): string | undefined {
  const fig = opts.source && opts.isCrop ? figureLabelFromText(opts.source.label) : undefined;
  const place = formatSelectionPlace(opts.source, Boolean(opts.isWeb), opts.zh);
  const loc = [place, fig].filter(Boolean).join(' · ');
  if (opts.scope === 'crop_only') {
    return isolatedSelectionNotice('crop', loc, opts.zh);
  }
  if (opts.scope === 'selection_only' && !opts.isCrop) {
    return isolatedSelectionNotice('selection', loc, opts.zh);
  }
  if (opts.isCrop) {
    if (loc) {
      return opts.zh ? `依据：截图（${loc}）` : `Source: Crop on ${loc}`;
    }
    return opts.zh ? '依据：当前截图' : 'Source: Current crop';
  }
  if (!loc) {
    return undefined;
  }
  return opts.zh ? `依据：选段（${loc}）` : `Source: Selection on ${loc}`;
}

export function noteSourceAnchor(
  source: ChatSource,
  opts: { isScreenshot: boolean; bookSection?: string; isWeb?: boolean; zh: boolean }
): { place: number | string; caption: string } {
  const fallbackCaption = opts.zh ? '截图选区' : 'Screenshot';
  const caption = opts.isScreenshot
    ? (figureLabelFromText(source.label) ?? fallbackCaption)
    : source.selected;
  const webPlace = source.label || (opts.zh ? '文章' : 'Article');
  return {
    place: opts.bookSection ?? (opts.isWeb ? webPlace : source.page),
    caption
  };
}
