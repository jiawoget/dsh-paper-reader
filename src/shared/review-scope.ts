import {
  computeScreeningStatus,
  indexCellsByDoc,
  type ExtractionCell,
  type ReviewScreeningStatus,
  type ReviewTable,
  type ScreeningStatusResult
} from './review-types.js';
import type { DocumentInfo } from './types.js';

export type ReviewScreeningFilter = 'all' | ReviewScreeningStatus;
export type ReviewExtractScope = 'included' | 'non_excluded' | 'all';
export const REVIEW_PILOT_LIMIT = 3;
export interface ReviewScopeCounts {
  all: number;
  unscreened: number;
  maybe: number;
  yes: number;
  no: number;
  nonExcluded: number;
}
interface ScopedReviewDoc {
  doc: DocumentInfo;
  status: ScreeningStatusResult;
}
export interface ResolvedReviewScope {
  counts: ReviewScopeCounts;
  byStatus: Record<ReviewScreeningStatus, ScopedReviewDoc[]>;
  screeningDocs: ScopedReviewDoc[];
  screeningIds: string[];
  authorizedDocs: ScopedReviewDoc[];
  authorizedIds: string[];
  pilotIds: string[];
}

const EMPTY_CELLS: ReadonlyMap<string, ExtractionCell> = new Map();
const isCellMap = (
  v: ReadonlyMap<string, ReadonlyMap<string, ExtractionCell>> | readonly ExtractionCell[]
): v is ReadonlyMap<string, ReadonlyMap<string, ExtractionCell>> => v instanceof Map;
const isAuthorized = (status: ReviewScreeningStatus, scope: ReviewExtractScope): boolean =>
  scope === 'all'
    ? true
    : scope === 'non_excluded'
      ? status === 'yes' || status === 'maybe'
      : status === 'yes';

export function resolveReviewScope(
  docs: readonly DocumentInfo[],
  table: Pick<ReviewTable, 'criteria' | 'strictCriterion' | 'threshold'> & {
    columns?: readonly { id: string }[];
  },
  cells: ReadonlyMap<string, ReadonlyMap<string, ExtractionCell>> | readonly ExtractionCell[],
  opts: {
    screenFilter?: ReviewScreeningFilter;
    extractScope?: ReviewExtractScope;
    pilotLimit?: number;
  } = {}
): ResolvedReviewScope {
  const byDoc = isCellMap(cells) ? cells : indexCellsByDoc(cells);
  const screenFilter = opts.screenFilter ?? 'all';
  const extractScope = opts.extractScope ?? 'included';
  const pilotLimit = Math.max(0, Math.floor(opts.pilotLimit ?? REVIEW_PILOT_LIMIT));
  const byStatus: Record<ReviewScreeningStatus, ScopedReviewDoc[]> = {
    yes: [],
    maybe: [],
    unscreened: [],
    no: []
  };
  const authorizedDocs: ScopedReviewDoc[] = [];
  for (const doc of docs) {
    const status = computeScreeningStatus(
      table.criteria,
      byDoc.get(doc.id) ?? EMPTY_CELLS,
      table.strictCriterion,
      table.threshold
    );
    const item: ScopedReviewDoc = { doc, status };
    byStatus[status.status].push(item);
    if (isAuthorized(status.status, extractScope)) {
      authorizedDocs.push(item);
    }
  }
  const screeningDocs =
    screenFilter === 'all'
      ? [...byStatus.yes, ...byStatus.maybe, ...byStatus.unscreened, ...byStatus.no]
      : byStatus[screenFilter];
  const authorizedIds = authorizedDocs.map(x => x.doc.id);
  const cols = table.columns ?? [];
  const pendingIds = cols.length
    ? authorizedIds.filter(id => {
        const m = byDoc.get(id) ?? EMPTY_CELLS;
        return cols.some(c => {
          const cell = m.get(c.id);
          return !cell?.manualOverride && (!cell || cell.status === 'error');
        });
      })
    : authorizedIds;
  const pilotIds = (pendingIds.length ? pendingIds : authorizedIds).slice(0, pilotLimit);
  return {
    counts: {
      all: docs.length,
      unscreened: byStatus.unscreened.length,
      maybe: byStatus.maybe.length,
      yes: byStatus.yes.length,
      no: byStatus.no.length,
      nonExcluded: byStatus.yes.length + byStatus.maybe.length
    },
    byStatus,
    screeningDocs,
    screeningIds: screeningDocs.map(x => x.doc.id),
    authorizedDocs,
    authorizedIds,
    pilotIds
  };
}
