import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import {
  resolveCellState,
  resolveQuoteStatus,
  REVIEW_PRESET_IDS,
  REVIEW_PRESETS,
  type ExtractionCell,
  type ExtractionCellStatus,
  type QuoteStatus,
  type ReviewColumn,
  type ReviewPresetId,
  type ReviewTable,
  type ScreeningCriterion
} from '../shared/review-types.js';
import { activeDocSql } from './doc-catalog.js';

type Row = Record<string, SQLOutputValue>;
export const DEFAULT_REVIEW_TABLE_ID = 'default';
const SQL_IN_CHUNK = 900;
export const isReviewPreset = (v: unknown): v is ReviewPresetId =>
  typeof v === 'string' && REVIEW_PRESET_IDS.includes(v as ReviewPresetId);
const decodeStatus = (raw: unknown): ExtractionCellStatus =>
  raw === 'error' || raw === 'not_reported' || raw === 'insufficient_source' ? raw : 'done';

export function decodeReviewTable(row: Row): ReviewTable {
  const preset: ReviewPresetId = isReviewPreset(row.preset) ? row.preset : 'general';
  let criteria: ScreeningCriterion[] = [];
  let columns: ReviewColumn[] = REVIEW_PRESETS[preset].columns.map(c => ({ ...c }));
  try {
    const c: unknown = JSON.parse(String(row.criteria_json ?? '[]'));
    if (Array.isArray(c)) {
      criteria = c as ScreeningCriterion[];
    }
  } catch {}
  try {
    const c: unknown = JSON.parse(String(row.columns_json ?? '[]'));
    if (Array.isArray(c) && c.length) {
      columns = c as ReviewColumn[];
    }
  } catch {}
  return {
    id: String(row.id ?? DEFAULT_REVIEW_TABLE_ID),
    name: String(row.name ?? REVIEW_PRESETS[preset].name),
    preset,
    criteria,
    columns,
    strictCriterion: row.strict_criterion === 1,
    threshold: Number(row.threshold ?? 0.6),
    updatedAt: Number(row.updated_at ?? 0)
  };
}

function decodeReviewCell(r: Row): ExtractionCell {
  const value = String(r.value ?? '');
  const quote = String(r.quote ?? '');
  const sourceKind = r.source_kind === 'abstract' ? 'abstract' : 'pdf';
  const status = decodeStatus(r.status);
  const manualOverride = r.manual_override === 1;
  const quoteStatus = resolveQuoteStatus({
    quoteStatus: r.quote_status as QuoteStatus | undefined,
    verified: r.verified === 1,
    quote
  });
  const humanVerified = r.human_verified === 1;
  const humanVerifiedAt =
    humanVerified && typeof r.human_verified_at === 'number' ? r.human_verified_at : undefined;
  return {
    tableId: String(r.table_id ?? DEFAULT_REVIEW_TABLE_ID),
    docId: String(r.doc_id ?? ''),
    colId: String(r.col_id ?? ''),
    value,
    quote,
    page: typeof r.page === 'number' ? r.page : null,
    reasoning: String(r.reasoning ?? ''),
    verified: quoteStatus === 'located',
    quoteStatus,
    humanVerified,
    ...(humanVerifiedAt !== undefined ? { humanVerifiedAt } : {}),
    cellState: resolveCellState({ status, value, sourceKind, manualOverride }),
    manualOverride,
    sourceKind,
    status,
    updatedAt: Number(r.updated_at ?? 0)
  };
}

export function listReviewTables(db: DatabaseSync): ReviewTable[] {
  return db
    .prepare('SELECT * FROM extraction_tables ORDER BY updated_at DESC, id ASC')
    .all()
    .map(decodeReviewTable);
}

export function upsertReviewTable(db: DatabaseSync, t: ReviewTable): ReviewTable {
  db.prepare(
    'INSERT INTO extraction_tables(id,name,preset,criteria_json,columns_json,strict_criterion,threshold,updated_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,preset=excluded.preset,criteria_json=excluded.criteria_json,columns_json=excluded.columns_json,strict_criterion=excluded.strict_criterion,threshold=excluded.threshold,updated_at=excluded.updated_at'
  ).run(
    t.id,
    t.name,
    t.preset,
    JSON.stringify(t.criteria),
    JSON.stringify(t.columns),
    t.strictCriterion ? 1 : 0,
    t.threshold,
    t.updatedAt
  );
  return t;
}

export function getReviewCell(
  db: DatabaseSync,
  tableId: string,
  docId: string,
  colId: string
): ExtractionCell | undefined {
  const row = db
    .prepare(
      `SELECT * FROM extraction_cells WHERE table_id=? AND doc_id=? AND col_id=?${activeDocSql(db, 'doc_id')}`
    )
    .get(tableId, docId, colId);
  return row ? decodeReviewCell(row) : undefined;
}

export function listReviewCells(
  db: DatabaseSync,
  tableId: string,
  docIds?: readonly string[]
): ExtractionCell[] {
  if (docIds && !docIds.length) {
    return [];
  }
  const active = activeDocSql(db, 'doc_id');
  if (!docIds?.length) {
    return db
      .prepare(`SELECT * FROM extraction_cells WHERE table_id=?${active} ORDER BY updated_at DESC`)
      .all(tableId)
      .map(decodeReviewCell);
  }
  if (docIds.length <= SQL_IN_CHUNK) {
    return db
      .prepare(
        `SELECT * FROM extraction_cells WHERE table_id=? AND doc_id IN (${docIds.map(() => '?').join(',')})${active} ORDER BY updated_at DESC`
      )
      .all(tableId, ...docIds)
      .map(decodeReviewCell);
  }
  const rows: Row[] = [];
  for (let i = 0; i < docIds.length; i += SQL_IN_CHUNK) {
    const chunk = docIds.slice(i, i + SQL_IN_CHUNK);
    rows.push(
      ...db
        .prepare(
          `SELECT * FROM extraction_cells WHERE table_id=? AND doc_id IN (${chunk.map(() => '?').join(',')})${active}`
        )
        .all(tableId, ...chunk)
    );
  }
  return rows
    .sort((a, b) => Number(b.updated_at ?? 0) - Number(a.updated_at ?? 0))
    .map(decodeReviewCell);
}

export function writeReviewCell(
  db: DatabaseSync,
  c: ExtractionCell,
  preserveManual: boolean
): ExtractionCell {
  const { humanVerifiedAt: _prevAt, ...rest } = c;
  const qs = resolveQuoteStatus(c);
  const hv = c.humanVerified === true;
  const hAt = hv ? (_prevAt ?? c.updatedAt) : null;
  const res = db
    .prepare(
      `INSERT INTO extraction_cells(table_id,doc_id,col_id,value,quote,page,reasoning,verified,quote_status,human_verified,human_verified_at,manual_override,source_kind,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(table_id,doc_id,col_id) DO UPDATE SET value=excluded.value,quote=excluded.quote,page=excluded.page,reasoning=excluded.reasoning,verified=excluded.verified,quote_status=excluded.quote_status,human_verified=excluded.human_verified,human_verified_at=excluded.human_verified_at,manual_override=excluded.manual_override,source_kind=excluded.source_kind,status=excluded.status,updated_at=excluded.updated_at${preserveManual ? ' WHERE extraction_cells.manual_override = 0 AND extraction_cells.human_verified = 0' : ''}`
    )
    .run(
      c.tableId,
      c.docId,
      c.colId,
      c.value,
      c.quote,
      c.page,
      c.reasoning,
      qs === 'located' ? 1 : 0,
      qs,
      hv ? 1 : 0,
      hAt,
      c.manualOverride ? 1 : 0,
      c.sourceKind,
      c.status,
      c.updatedAt
    );
  if (res.changes > 0) {
    return {
      ...rest,
      verified: qs === 'located',
      quoteStatus: qs,
      humanVerified: hv,
      ...(hAt !== null ? { humanVerifiedAt: hAt } : {}),
      cellState: resolveCellState(c)
    };
  }
  return getReviewCell(db, c.tableId, c.docId, c.colId) ?? c;
}
