import type { DatabaseSync } from 'node:sqlite';
import type { PaperCard } from '../shared/research-types.js';
import type { DocumentInfo, TopicRecord } from '../shared/types.js';

type SearchIndexCoverageStatus = 'complete' | 'partial' | 'unindexed' | 'no_searchable_docs';
type TopicMatchBy =
  'library' | 'topic_id' | 'topic_name' | 'tag' | 'zotero_collection' | 'unmatched';
type TopicCoverageStatus = 'complete' | 'partial' | 'unanalyzed' | 'unmatched';

export interface SearchIndexCoverage {
  totalDocuments: number;
  searchableDocuments: number;
  indexedDocuments: number;
  indexedPages: number;
  unindexedDocIds: string[];
  abstractOnlyDocIds: string[];
  status: SearchIndexCoverageStatus;
}
export interface TopicSummaryCoverage {
  matchedBy: TopicMatchBy;
  totalDocuments: number;
  cardsReady: number;
  missingCardDocIds: string[];
  extractedDocuments: number;
  extractionCellCount: number;
  status: TopicCoverageStatus;
}
interface ExtractionTableRows {
  rows: ReadonlyArray<{ docId: string; cells: Record<string, { value: string }> }>;
}

const SQL_IN_CHUNK = 900;
const isExtractionCol = (colId: string): boolean =>
  colId !== '__screen__' && !colId.startsWith('screen:');

export function hasSqliteTable(db: DatabaseSync | undefined, name: string): db is DatabaseSync {
  return Boolean(
    db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  );
}

export function matchTopicScope(
  docs: readonly DocumentInfo[],
  topics: readonly TopicRecord[],
  topicQuery?: string
): { docs: DocumentInfo[]; matchedTopic?: TopicRecord; matchedBy: TopicMatchBy } {
  if (!topicQuery) {
    return { docs: [...docs], matchedBy: 'library' };
  }
  const needle = topicQuery.toLowerCase();
  const byId = topics.find(t => t.id.toLowerCase() === needle);
  const byName = byId ? undefined : topics.find(t => t.name.toLowerCase() === needle);
  const byTag = byId || byName ? undefined : topics.find(t => t.tag.toLowerCase() === needle);
  const byZotero =
    byId || byName || byTag
      ? undefined
      : topics.find(
          t => Boolean(t.zoteroCollection) && t.zoteroCollection.toLowerCase() === needle
        );
  const matchedTopic = byId ?? byName ?? byTag ?? byZotero;
  const tagTargets = new Set(
    [needle, matchedTopic?.tag.toLowerCase(), matchedTopic?.name.toLowerCase()].filter(
      (v): v is string => Boolean(v)
    )
  );
  const scopedDocs = docs.filter(doc =>
    (doc.meta?.tags ?? []).some(tag => tagTargets.has(tag.trim().toLowerCase()))
  );
  const matchedBy: TopicMatchBy = byId
    ? 'topic_id'
    : byName
      ? 'topic_name'
      : byTag
        ? 'tag'
        : byZotero
          ? 'zotero_collection'
          : scopedDocs.length
            ? 'tag'
            : 'unmatched';
  return { docs: scopedDocs, matchedTopic, matchedBy };
}

export function readSearchIndexCoverage(
  db: DatabaseSync | undefined,
  scopedDocs: readonly DocumentInfo[]
): SearchIndexCoverage {
  const searchableDocs = scopedDocs.filter(d => d.kind !== 'abstract');
  const abstractOnlyDocIds = scopedDocs.filter(d => d.kind === 'abstract').map(d => d.id);
  const totalDocuments = scopedDocs.length;
  const searchableDocuments = searchableDocs.length;
  if (!searchableDocuments) {
    return {
      totalDocuments,
      searchableDocuments: 0,
      indexedDocuments: 0,
      indexedPages: 0,
      unindexedDocIds: [],
      abstractOnlyDocIds,
      status: 'no_searchable_docs'
    };
  }
  const pageCounts = new Map<string, number>();
  if (hasSqliteTable(db, 'doc_pages') && hasSqliteTable(db, 'doc_pages_fts')) {
    const ids = searchableDocs.map(d => d.id);
    for (let i = 0; i < ids.length; i += SQL_IN_CHUNK) {
      const chunk = ids.slice(i, i + SQL_IN_CHUNK);
      const rows = db
        .prepare(
          `SELECT f.docId AS docId, COUNT(DISTINCT f.page) AS pages FROM doc_pages_fts f
         JOIN doc_pages p ON p.docId = f.docId AND p.page = f.page
         WHERE p.docId IN (${chunk.map(() => '?').join(',')}) GROUP BY f.docId`
        )
        .all(...chunk);
      for (const row of rows) {
        const id = typeof row.docId === 'string' ? row.docId : '';
        const pages = Number(row.pages ?? 0);
        if (id && pages > 0) {
          pageCounts.set(id, pages);
        }
      }
    }
  }
  const unindexedDocIds: string[] = [];
  let indexedDocuments = 0;
  let indexedPages = 0;
  for (const doc of searchableDocs) {
    const count = pageCounts.get(doc.id) ?? 0;
    if (count > 0) {
      indexedDocuments++;
      indexedPages += count;
    } else {
      unindexedDocIds.push(doc.id);
    }
  }
  const status: SearchIndexCoverageStatus =
    indexedDocuments === 0
      ? 'unindexed'
      : indexedDocuments < searchableDocuments
        ? 'partial'
        : 'complete';
  return {
    totalDocuments,
    searchableDocuments,
    indexedDocuments,
    indexedPages,
    unindexedDocIds,
    abstractOnlyDocIds,
    status
  };
}

export function buildTopicSummaryCoverage(
  matchedBy: TopicMatchBy,
  scopedDocs: readonly DocumentInfo[],
  paperCards: readonly PaperCard[],
  extractionTables: readonly ExtractionTableRows[]
): TopicSummaryCoverage {
  const totalDocuments = scopedDocs.length;
  const cardDocIds = new Set(paperCards.map(c => c.docId));
  const missingCardDocIds = scopedDocs.filter(d => !cardDocIds.has(d.id)).map(d => d.id);
  const cardsReady = totalDocuments - missingCardDocIds.length;
  const scopedIdSet = new Set(scopedDocs.map(d => d.id));
  const extractedDocIds = new Set<string>();
  let extractionCellCount = 0;
  for (const table of extractionTables) {
    for (const row of table.rows) {
      if (!scopedIdSet.has(row.docId)) {
        continue;
      }
      const count = Object.entries(row.cells).filter(
        ([colId, cell]) => isExtractionCol(colId) && cell.value.trim().length > 0
      ).length;
      if (count > 0) {
        extractedDocIds.add(row.docId);
        extractionCellCount += count;
      }
    }
  }
  const extractedDocuments = extractedDocIds.size;
  const status: TopicCoverageStatus =
    matchedBy === 'unmatched'
      ? 'unmatched'
      : totalDocuments === 0 || (cardsReady === 0 && extractedDocuments === 0)
        ? 'unanalyzed'
        : cardsReady === totalDocuments
          ? 'complete'
          : 'partial';
  return {
    matchedBy,
    totalDocuments,
    cardsReady,
    missingCardDocIds,
    extractedDocuments,
    extractionCellCount,
    status
  };
}
