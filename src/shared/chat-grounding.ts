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
  /\b(?:fig(?:ure)?s?|tables?|charts?|plots?|graphs?|throughput|latency|tokens?\s*\/\s*s|req(?:uests?)?\s*\/\s*s|speedup|benchmark)\b|图(?:表|像|示)?|表(?:格)?|吞吐|延迟|指标|速度/iu;
const figureCaptionRe = /(?:^|[\n.])\s*(?:fig(?:ure)?\.?|table|图|表)\s*\d+/imu;
const page1MetricRe = /throughput|tokens?\s*\/\s*s|speedup|fig(?:ure)?\.?\s*1(?!\d)|图\s*1(?!\d)/iu;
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

export function groundingPrompt(meta: ClaimEvidenceMeta): string {
  const pages = formatInspectedPages(meta.inspectedPages);
  const anchor = [meta.figureLabel, pages].filter(Boolean).join(', ');
  const detail = anchor ? ` (${anchor})` : '';
  const pDetail = pages ? ` (${pages})` : '';
  const scopeLine =
    meta.scope === 'crop_only'
      ? `Evidence scope: current crop only${detail}; prior conversation history and other pages were excluded.`
      : meta.scope === 'selection_only'
        ? `Evidence scope: current selection only${detail}; prior conversation history and other pages were excluded.`
        : meta.scope === 'current_page'
          ? `Evidence scope: current crop/selection${detail}; other pages were not inspected.`
          : meta.uninspectedPages
            ? `Evidence scope: partial page excerpts${pages ? ` (${pages}${meta.pageCount ? `; ${meta.inspectedPages.length} of ${meta.pageCount} pages` : ''})` : ''}; uninspected pages exist.`
            : `Evidence scope: extracted text from inspected pages${pDetail}; figure visuals not captured in text may be unseen.`;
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
    if (asksFigure) {
      const hasCaption = figureCaptionRe.test(text);
      if (hasCaption) {
        score += 2;
      }
      if (page === 1 && (hasCaption || page1MetricRe.test(text))) {
        score += 3;
      }
    }
    return score;
  };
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
    return coverage.partial
      ? zh
        ? '依据书中小节作答。'
        : 'Based on a section of this book.'
      : undefined;
  }
  const pages = coverage.inspectedPages?.length
    ? formatInspectedPages(coverage.inspectedPages, zh)
    : '';
  if (coverage.partial) {
    return pages
      ? zh
        ? `已检阅：${pages}（全篇 ${coverage.pageCount} 页中的 ${coverage.pagesUsed} 页）`
        : `Inspected: ${pages} (${coverage.pagesUsed} of ${coverage.pageCount} pages)`
      : zh
        ? `依据全篇 ${coverage.pageCount} 页中的 ${coverage.pagesUsed} 页摘录作答。`
        : `Based on excerpts from ${coverage.pagesUsed} of ${coverage.pageCount} pages.`;
  }
  return pages ? (zh ? `已检阅：${pages}` : `Inspected: ${pages}`) : undefined;
}

export function selectionEvidenceNotice(opts: {
  scope?: EvidenceScope;
  source?: ChatSource;
  isCrop: boolean;
  isWeb?: boolean;
  zh: boolean;
}): string | undefined {
  const fig = opts.source && opts.isCrop ? figureLabelFromText(opts.source.label) : undefined;
  const place = opts.source
    ? opts.isWeb
      ? opts.source.label || (opts.zh ? '文章' : 'Article')
      : opts.zh
        ? `第 ${opts.source.page} 页`
        : `p. ${opts.source.page}`
    : '';
  const loc = [place, fig].filter(Boolean).join(' · ');
  if (opts.scope === 'crop_only') {
    return opts.zh
      ? `依据：仅此截图（${loc ? `${loc}，` : ''}未带历史）`
      : `Source: This crop only (${loc ? `${loc}, ` : ''}no history)`;
  }
  if (opts.scope === 'selection_only' && !opts.isCrop) {
    return opts.zh
      ? `依据：仅此选段（${loc ? `${loc}，` : ''}未带历史）`
      : `Source: Selection only (${loc ? `${loc}, ` : ''}no history)`;
  }
  if (opts.isCrop) {
    return opts.zh
      ? loc
        ? `依据：截图（${loc}）`
        : '依据：当前截图'
      : loc
        ? `Source: Crop on ${loc}`
        : 'Source: Current crop';
  }
  return loc ? (opts.zh ? `依据：选段（${loc}）` : `Source: Selection on ${loc}`) : undefined;
}

export function noteSourceAnchor(
  source: ChatSource,
  opts: { isScreenshot: boolean; bookSection?: string; isWeb?: boolean; zh: boolean }
): { place: number | string; caption: string } {
  const caption = opts.isScreenshot
    ? (figureLabelFromText(source.label) ?? (opts.zh ? '截图选区' : 'Screenshot'))
    : source.selected;
  return {
    place:
      opts.bookSection ??
      (opts.isWeb ? source.label || (opts.zh ? '文章' : 'Article') : source.page),
    caption
  };
}
