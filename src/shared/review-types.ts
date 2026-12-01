import { csvCell } from './citation-bulk.js';
import type { DocMeta, DocPageRecord, DocumentInfo, QuestionModel } from './core-types.js';

export type ReviewPresetId = 'general' | 'cs_ai' | 'pico' | 'custom';
export const REVIEW_PRESET_IDS: readonly ReviewPresetId[] = ['general', 'cs_ai', 'pico', 'custom'];
export type ReviewColumnType = 'text' | 'boolean' | 'number' | 'list';
export type ReviewDecision = 'yes' | 'no' | 'maybe';
export type ReviewScreeningStatus = 'unscreened' | ReviewDecision;
export interface ScreeningStatusResult {
  status: ReviewScreeningStatus;
  decision: ReviewDecision | null;
  score: number;
  manualOverride: boolean;
  included: boolean;
  evaluatedCount: number;
}
export type ReviewExtractMode = 'pilot' | 'all' | 'cell' | 'reextract';
export type ReviewExportFormat = 'csv' | 'markdown';
export interface ReviewColumn {
  id: string;
  name: string;
  prompt: string;
  type: ReviewColumnType;
}
export interface ScreeningCriterion {
  id: string;
  label: string;
  required?: boolean;
}
export type QuoteStatus = 'located' | 'unlocated' | 'none';
export type ExtractionCellState =
  'not_run' | 'insufficient_source' | 'not_reported' | 'extracted' | 'failed';
export type ExtractionCellStatus = 'done' | 'error' | 'not_reported' | 'insufficient_source';
export interface ExtractionCell {
  tableId: string;
  docId: string;
  colId: string;
  value: string;
  quote: string;
  page: number | null;
  reasoning: string;
  verified: boolean;
  quoteStatus?: QuoteStatus;
  humanVerified?: boolean;
  humanVerifiedAt?: number;
  cellState?: ExtractionCellState;
  manualOverride: boolean;
  sourceKind: 'pdf' | 'abstract';
  status: ExtractionCellStatus;
  updatedAt: number;
}
export interface ReviewTable {
  id: string;
  name: string;
  preset: ReviewPresetId;
  criteria: ScreeningCriterion[];
  columns: ReviewColumn[];
  strictCriterion: boolean;
  threshold: number;
  updatedAt: number;
}
export interface ReviewGetInput {
  tableId?: string;
}
export interface ReviewGetResult {
  table: ReviewTable;
  cells: ExtractionCell[];
  tables: ReviewTable[];
  snippets?: Record<string, string>;
}
export interface ReviewSaveTableInput {
  id?: string;
  name?: string;
  preset?: ReviewPresetId;
  columns?: ReviewColumn[];
  criteria?: ScreeningCriterion[];
  strictCriterion?: boolean;
  threshold?: number;
}
export interface ReviewSaveTableResult {
  table: ReviewTable;
}
export interface ReviewScreenInput {
  tableId?: string;
  docIds: string[];
  force?: boolean;
  questionModel?: QuestionModel | null;
}
export interface ReviewExtractInput {
  tableId?: string;
  docIds?: string[];
  mode?: ReviewExtractMode;
  docId?: string;
  colId?: string;
  force?: boolean;
  questionModel?: QuestionModel | null;
}
export interface ReviewBatchResult {
  tableId: string;
  cells: ExtractionCell[];
  processedDocs: number;
  skippedDocs: number;
  failedDocs: number;
  aborted: boolean;
}
export interface ReviewSetCellInput {
  tableId?: string;
  docId: string;
  colId: string;
  value?: string;
  quote?: string;
  page?: number | null;
  reasoning?: string;
  humanVerified?: boolean;
}
export interface ReviewSetCellResult {
  cell: ExtractionCell;
  meta?: DocMeta;
}
export interface ReviewBulkSetCellInput {
  tableId?: string;
  docIds: string[];
  colId: string;
  value: string;
  reasoning?: string;
}
export interface ReviewBulkSetCellResult {
  cells: ExtractionCell[];
  updatedCount: number;
}
export interface ReviewRerankInput {
  topic: string;
  docIds: string[];
  questionModel?: QuestionModel | null;
}
export interface ReviewRerankScore {
  docId: string;
  score: number;
  rationale?: string;
}
export interface ReviewRerankResult {
  scores: ReviewRerankScore[];
  degraded?: boolean;
}
export interface ReviewExportInput {
  tableId?: string;
  format: ReviewExportFormat;
  docIds?: string[];
}
export interface ReviewExportResult {
  filename: string;
  mime: string;
  content: string;
}

const col = (
  id: string,
  name: string,
  prompt: string,
  type: ReviewColumnType = 'text'
): ReviewColumn => ({
  id,
  name,
  prompt,
  type
});
const GENERAL_COLUMNS: readonly ReviewColumn[] = [
  col(
    'research_question',
    'Research Question',
    'Core research question, hypothesis, or problem addressed.'
  ),
  col('method', 'Method', 'Methodology, experimental design, model, or analytical approach.'),
  col(
    'key_findings',
    'Key Findings',
    'Headline quantitative or qualitative findings and evidence.'
  ),
  col('limitations', 'Limitations', 'Stated limitations, failure modes, or scope boundaries.')
];
export const REVIEW_PRESETS: Readonly<
  Record<ReviewPresetId, { name: string; columns: readonly ReviewColumn[] }>
> = {
  general: { name: 'General Research', columns: GENERAL_COLUMNS },
  cs_ai: {
    name: 'CS / AI Review',
    columns: [
      col('method', 'Method', 'Core algorithm, architecture, or system design proposed.'),
      col('datasets', 'Datasets', 'Benchmarks, datasets, or workloads evaluated.', 'list'),
      col(
        'key_metrics',
        'Key Metrics',
        'Primary quantitative evaluation metrics reported.',
        'list'
      ),
      col(
        'main_result',
        'Main Result',
        'Headline quantitative improvement or experimental finding.'
      ),
      col('limitations', 'Limitations', 'Stated limitations, failure modes, or scope boundaries.')
    ]
  },
  pico: {
    name: 'Clinical PICO',
    columns: [
      col(
        'population',
        'Population',
        'Study participants, condition, sample size, and eligibility.'
      ),
      col(
        'intervention',
        'Intervention',
        'Active drug, dosage, regimen, or clinical intervention.'
      ),
      col('comparator', 'Comparator', 'Control arm, placebo, or standard-of-care comparator.'),
      col('outcome', 'Outcome', 'Primary clinical outcome and effect size.'),
      col('study_design', 'Study Design', 'Trial design, blinding, randomization, and duration.')
    ]
  },
  custom: { name: 'Custom Review', columns: GENERAL_COLUMNS }
};
export const SUGGESTED_REVIEW_COLUMNS: readonly ReviewColumn[] = [
  col('sample_size', 'Sample Size', 'Total number of participants or evaluated samples.', 'number'),
  col('code_repo', 'Code / Repo', 'Public code repository or artifact availability.'),
  col(
    'primary_endpoint',
    'Primary Endpoint',
    'Pre-specified primary clinical or experimental endpoint.'
  ),
  col('adverse_events', 'Adverse Events', 'Reported safety profile and major adverse events.')
];

const dehyphen = (text: string): string =>
  text
    .normalize('NFKC')
    .replace(/\u00ad/g, '')
    .replace(/([A-Za-z])-\s+([A-Za-z])/g, '$1$2');
const normWords = (text: string): string =>
  dehyphen(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const normCompact = (text: string): string =>
  dehyphen(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
const matchesQuote = (haystack: string, quote: string): boolean => {
  const needle = normWords(quote);
  const compact = normCompact(quote);
  return (
    quote.replace(/\s+/g, '').length >= 8 &&
    compact.length >= 8 &&
    (normWords(haystack).includes(needle) ||
      (compact.length >= 10 && normCompact(haystack).includes(compact)))
  );
};
export function verifyQuote(input: {
  quote: string;
  page?: number | null;
  sourceKind: 'pdf' | 'abstract';
  pages?: readonly DocPageRecord[];
  abstract?: string;
}): { verified: boolean; page: number | null } {
  const quote = input.quote.trim();
  if (input.sourceKind === 'abstract') {
    return {
      verified: Boolean(
        quote && matchesQuote(input.abstract || input.pages?.[0]?.text || '', quote)
      ),
      page: null
    };
  }
  const pages = input.pages ?? [];
  const pageMap = new Map(pages.map(p => [p.page, p.text]));
  const claimed =
    typeof input.page === 'number' && Number.isSafeInteger(input.page) && pageMap.has(input.page)
      ? input.page
      : null;
  if (!quote) {
    return { verified: false, page: claimed };
  }
  if (claimed !== null && matchesQuote(pageMap.get(claimed) ?? '', quote)) {
    return { verified: true, page: claimed };
  }
  for (const p of pages) {
    if (matchesQuote(p.text, quote)) {
      return { verified: true, page: p.page };
    }
  }
  return { verified: false, page: claimed };
}

const asDecision = (raw: string): ReviewDecision | undefined => {
  const v = raw.trim().toLowerCase();
  return v === 'yes' || v === 'no' || v === 'maybe' ? v : undefined;
};
export function computeScreeningStatus(
  criteria: readonly ScreeningCriterion[],
  cells: ReadonlyMap<string, ExtractionCell> | readonly ExtractionCell[],
  strictCriterion: boolean,
  threshold: number
): ScreeningStatusResult {
  const map =
    cells instanceof Map
      ? cells
      : new Map((cells as readonly ExtractionCell[]).map(c => [c.colId, c]));
  const evaluated = criteria
    .map(c => asDecision(map.get(`screen:${c.id}`)?.value ?? ''))
    .filter((d): d is ReviewDecision => Boolean(d));
  const evaluatedCount = evaluated.length;
  const score = evaluatedCount
    ? evaluated.reduce((s, d) => s + (d === 'yes' ? 1 : d === 'maybe' ? 0.5 : 0), 0) /
      evaluatedCount
    : 0;
  const sum = map.get('__screen__');
  const sumVal = sum ? asDecision(sum.value) : undefined;
  if (sum?.manualOverride && sumVal) {
    return {
      status: sumVal,
      decision: sumVal,
      score,
      manualOverride: true,
      included: sumVal === 'yes',
      evaluatedCount
    };
  }
  if (!evaluatedCount) {
    if (sumVal) {
      return {
        status: sumVal,
        decision: sumVal,
        score: 0,
        manualOverride: false,
        included: sumVal === 'yes',
        evaluatedCount: 0
      };
    }
    return {
      status: 'unscreened',
      decision: null,
      score: 0,
      manualOverride: false,
      included: false,
      evaluatedCount: 0
    };
  }
  const t = Math.max(0.1, Math.min(1, Number.isFinite(threshold) ? threshold : 0.6));
  const reqNo = criteria.some(
    c => c.required && asDecision(map.get(`screen:${c.id}`)?.value ?? '') === 'no'
  );
  const decision: ReviewDecision =
    (strictCriterion && evaluated.includes('no')) || reqNo || evaluated.every(d => d === 'no')
      ? 'no'
      : score >= t
        ? 'yes'
        : evaluated.includes('maybe') && score >= t * 0.5
          ? 'maybe'
          : 'no';
  return {
    status: decision,
    decision,
    score,
    manualOverride: false,
    included: decision === 'yes',
    evaluatedCount
  };
}

export function indexCellsByDoc(
  cells: readonly ExtractionCell[]
): Map<string, Map<string, ExtractionCell>> {
  const byDoc = new Map<string, Map<string, ExtractionCell>>();
  for (const c of cells) {
    const m = byDoc.get(c.docId) ?? new Map<string, ExtractionCell>();
    m.set(c.colId, c);
    byDoc.set(c.docId, m);
  }
  return byDoc;
}
const NOT_REPORTED_RE =
  /^(?:not reported|n\/a|none reported|not specified|not mentioned|not stated|unknown|unreported|未报告|未提及|未说明)\.?$/i;
const INSUFFICIENT_SRC_RE =
  /^(?:insufficient source|abstract only|not in abstract|not reported in abstract|full text required|信息不足|仅摘要|摘要未提及)\.?$/i;

export function resolveQuoteStatus(
  cell?: Pick<ExtractionCell, 'quoteStatus' | 'verified' | 'quote'>
): QuoteStatus {
  if (!cell) {
    return 'none';
  }
  if (
    cell.quoteStatus === 'located' ||
    cell.quoteStatus === 'unlocated' ||
    cell.quoteStatus === 'none'
  ) {
    return cell.quoteStatus;
  }
  if (cell.verified) {
    return 'located';
  }
  return cell.quote?.trim() ? 'unlocated' : 'none';
}
export const isHumanVerified = (cell?: Pick<ExtractionCell, 'humanVerified'>): boolean =>
  cell?.humanVerified === true;
export function deriveExtractionStatus(
  value: string,
  sourceKind: 'pdf' | 'abstract'
): ExtractionCellStatus {
  const v = value.trim();
  if (!v || INSUFFICIENT_SRC_RE.test(v) || NOT_REPORTED_RE.test(v)) {
    return sourceKind === 'abstract' ? 'insufficient_source' : 'not_reported';
  }
  return 'done';
}
export function resolveCellState(
  cell?: Pick<ExtractionCell, 'status' | 'value' | 'sourceKind' | 'cellState' | 'manualOverride'>,
  docKind?: DocumentInfo['kind']
): ExtractionCellState {
  if (!cell) {
    return 'not_run';
  }
  if (cell.status === 'error') {
    return 'failed';
  }
  if (cell.status === 'insufficient_source') {
    return 'insufficient_source';
  }
  if (cell.status === 'not_reported') {
    return 'not_reported';
  }
  if (cell.cellState && cell.cellState !== 'not_run') {
    return cell.cellState;
  }
  const v = cell.value.trim();
  const isAbs = cell.sourceKind === 'abstract' || (!cell.sourceKind && docKind === 'abstract');
  if (!cell.manualOverride && INSUFFICIENT_SRC_RE.test(v)) {
    return isAbs ? 'insufficient_source' : 'not_reported';
  }
  if (!v) {
    return isAbs ? 'insufficient_source' : 'not_reported';
  }
  if (!cell.manualOverride && NOT_REPORTED_RE.test(v)) {
    return isAbs ? 'insufficient_source' : 'not_reported';
  }
  return 'extracted';
}
function exportCellPair(
  cell: ExtractionCell | undefined,
  docKind: DocumentInfo['kind']
): [string, string] {
  const state = resolveCellState(cell, docKind);
  if (state === 'not_run') {
    return ['Not run', 'Not run'];
  }
  if (state === 'insufficient_source') {
    return ['Insufficient source (abstract only)', 'Insufficient source (abstract only)'];
  }
  if (state === 'failed') {
    return ['Failed', 'Failed'];
  }
  const human = isHumanVerified(cell);
  if (state === 'not_reported') {
    return ['Not reported', human ? 'Human verified · Not reported' : 'Not reported'];
  }
  const qs = resolveQuoteStatus(cell);
  const qPart =
    qs === 'located'
      ? cell?.page
        ? `Quote located (p. ${cell.page})`
        : 'Quote located'
      : qs === 'unlocated'
        ? 'Quote unlocated'
        : 'No quote';
  const hPart = cell?.manualOverride
    ? human
      ? 'Manual override · Human verified'
      : 'Manual override · Awaiting human verification'
    : human
      ? 'Human verified'
      : 'Awaiting human verification';
  return [cell?.value ?? '', `${qPart} · ${hPart}`];
}
function buildExportRows(
  table: ReviewTable,
  docs: readonly DocumentInfo[],
  cells: readonly ExtractionCell[]
): string[][] {
  const byDoc = indexCellsByDoc(cells);
  return [
    [
      'Paper',
      'Authors',
      'Year',
      'Source',
      'Screening',
      ...table.columns.flatMap(c => [c.name, `${c.name} (Verification)`])
    ],
    ...docs.map(doc => {
      const m = byDoc.get(doc.id) ?? new Map<string, ExtractionCell>();
      const screen =
        computeScreeningStatus(table.criteria, m, table.strictCriterion, table.threshold)
          .decision ?? '';
      return [
        doc.paperTitle || doc.title,
        doc.authors ?? '',
        doc.year ?? '',
        doc.kind === 'abstract' ? 'Abstract only' : 'Full text',
        screen,
        ...table.columns.flatMap(c => exportCellPair(m.get(c.id), doc.kind))
      ];
    })
  ];
}
export function exportReviewCsv(
  table: ReviewTable,
  docs: readonly DocumentInfo[],
  cells: readonly ExtractionCell[]
): string {
  return (
    buildExportRows(table, docs, cells)
      .map(row => row.map(csvCell).join(','))
      .join('\n') + '\n'
  );
}
const mdCell = (v: string): string =>
  v
    .replace(/\r?\n|\r/g, ' ')
    .replace(/(?<!\\)\|/g, '\\|')
    .replace(/\s+/g, ' ')
    .trim();
export function exportReviewMarkdown(
  table: ReviewTable,
  docs: readonly DocumentInfo[],
  cells: readonly ExtractionCell[]
): string {
  const [header, ...rows] = buildExportRows(table, docs, cells);
  const line = (cols: string[]) => '| ' + cols.map(mdCell).join(' | ') + ' |';
  return (
    [line(header), '| ' + header.map(() => '---').join(' | ') + ' |', ...rows.map(line)].join(
      '\n'
    ) + '\n'
  );
}
