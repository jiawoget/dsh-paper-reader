import type { Signal } from '@preact/signals';
import type {
  TrendPaper,
  TrendPaperSort,
  TrendSource,
  TrendTopicRow
} from '../../shared/research-types.js';
import { MAX_TAG_LEN } from '../../shared/tags.js';
import type { ArxivFormat } from '../../shared/types.js';
import { api, message, readerLabel as t, toast } from '../ui.js';
import {
  createRequestGuard,
  formatCachedAt,
  formatDegradedSources,
  isAbortError,
  saveGraphPaper
} from './paper-intake.js';
import type { ResearchShellContext } from './state.js';

export interface DrilldownState {
  target: {
    query: string;
    topicId: string;
    topicName: string;
    year: number;
    isYtd: boolean;
    source: TrendSource;
    localCount?: number;
    localDocIds?: string[];
  };
  sort: TrendPaperSort;
  papers: TrendPaper[];
  degraded: string[];
  fromCache: boolean;
  cachedAt?: number;
  loading: boolean;
  error: string;
}

export interface DrilldownHost {
  readonly ui: Signal<{ drill: DrilldownState | null; savingIds: string[] }>;
  readonly drillReq: ReturnType<typeof createRequestGuard>;
  readonly shell?: ResearchShellContext;
  isMounted: () => boolean;
  patch: (p: { savingIds?: string[] }) => void;
  patchDrill: (p: Partial<DrilldownState>) => void;
  syncDrillPaper: (paperId: string, inLib: boolean, docId?: string) => void;
  updateRowCoverage: (topicId: string, delta: number, docId?: string, linkedOnly?: boolean) => void;
}

const normalizeTrendPaper = (p: TrendPaper): TrendPaper => {
  const docId = p.docId || p.localDocId;
  return { ...p, docId, localDocId: docId, inLibrary: Boolean(p.inLibrary || docId) };
};

export const restoreDrill = (dd?: DrilldownState | null): DrilldownState | null =>
  dd
    ? {
        ...dd,
        target: { ...dd.target, localDocIds: [...(dd.target.localDocIds ?? [])] },
        papers: dd.papers.map(normalizeTrendPaper),
        degraded: [...dd.degraded],
        loading: false,
        error: ''
      }
    : null;

export function patchRowCoverage(
  topics: readonly TrendTopicRow[],
  topicId: string,
  delta: number,
  confirmedDocId?: string,
  linkedOnly = false
): { topics: TrendTopicRow[]; updated?: TrendTopicRow } {
  let updated: TrendTopicRow | undefined;
  const next = topics.map(row => {
    if (row.topicId !== topicId) {
      return row;
    }
    let localDocIds = [...row.localDocIds];
    let localCount = row.localCount;
    if (!confirmedDocId) {
      localCount = Math.max(0, localCount + delta);
    } else if (localDocIds.includes(confirmedDocId)) {
      if (!linkedOnly) {
        localCount = Math.max(localDocIds.length, localCount - 1);
      }
    } else {
      localDocIds = [...localDocIds, confirmedDocId];
      localCount = Math.max(linkedOnly ? localCount + 1 : localCount, localDocIds.length);
    }
    updated = { ...row, localDocIds, localCount };
    return updated;
  });
  return { topics: next, updated };
}

export function dropMissingTopicDocs(
  topics: readonly TrendTopicRow[],
  isMissing: (docId: string) => boolean
): TrendTopicRow[] | null {
  let changed = false;
  const next = topics.map(row => {
    const kept = row.localDocIds.filter(id => !isMissing(id));
    if (kept.length === row.localDocIds.length) {
      return row;
    }
    changed = true;
    const dropped = row.localDocIds.length - kept.length;
    return { ...row, localDocIds: kept, localCount: Math.max(0, row.localCount - dropped) };
  });
  return changed ? next : null;
}

export function dropMissingDrillPapers(
  papers: readonly TrendPaper[],
  isMissing: (docId: string, paperId: string) => boolean
): TrendPaper[] | null {
  let changed = false;
  const next = papers.map(p => {
    const id = p.docId || p.localDocId;
    if (!id || !isMissing(id, p.id)) {
      return p;
    }
    changed = true;
    return { ...p, inLibrary: false, docId: undefined, localDocId: undefined };
  });
  return changed ? next : null;
}

export async function loadDrilldownPapers(store: DrilldownHost): Promise<void> {
  const drill = store.ui.value.drill;
  if (!drill) {
    return;
  }
  const { query, topicId, topicName, year, source } = drill.target;
  const { seq, signal: sig } = store.drillReq.begin();
  store.patchDrill({ loading: true, error: '', papers: [] });
  try {
    const res = await api(
      'trends.papers',
      { query, topicId, topicName, year, source, sort: drill.sort, limit: 15 },
      false,
      sig
    );
    if (!store.isMounted() || !store.drillReq.isCurrent(seq)) {
      return;
    }
    const saving = new Set(store.ui.value.savingIds);
    const papers = res.papers.map(p => {
      const n = normalizeTrendPaper(p);
      return saving.has(n.id) ? { ...n, inLibrary: true } : n;
    });
    const { degraded, fromCache, cachedAt } = res;
    store.patchDrill({ papers, degraded, fromCache, cachedAt, loading: false });
  } catch (err) {
    if (store.isMounted() && store.drillReq.isCurrent(seq) && !isAbortError(err)) {
      const error = message(err);
      store.patchDrill({ loading: false, error });
      toast(error);
    }
  }
}

export function topicLinkTag(topicId: string, topicName: string): string {
  const clean = topicName
    .replace(/\s*\(Europe PMC \/ PubMed\)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) {
    return topicId.slice(0, MAX_TAG_LEN);
  }
  if (clean.length <= MAX_TAG_LEN) {
    return clean;
  }
  const out = clean.split(' ').reduce((acc, w) => {
    const next = acc ? `${acc} ${w}` : w;
    return next.length <= MAX_TAG_LEN ? next : acc;
  }, '');
  return out || topicId.slice(0, MAX_TAG_LEN);
}

export function clipAbstract(text?: string): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return t('No abstract available.', '暂无摘要。');
  }
  return clean.length > 220 ? `${clean.slice(0, 219)}…` : clean;
}

export function drillStatusText(d: DrilldownState): string {
  if (d.loading) {
    return t('Loading papers…', '正在加载论文…');
  }
  if (d.error) {
    return d.error;
  }
  const notes = [
    d.degraded.length ? formatDegradedSources(d.degraded) : '',
    d.fromCache ? formatCachedAt(d.cachedAt) : ''
  ].filter(Boolean);
  const joined = notes
    .map((n, i) => (i < notes.length - 1 ? n.replace(/[.。]\s*$/, '') : n))
    .join(' · ');
  if (d.papers.length || joined) {
    return joined;
  }
  return d.sort === 'library'
    ? t(
        'No matching papers in your library for this subtopic yet.',
        '本地库中暂无该子方向的匹配文献。'
      )
    : t('No papers returned for this topic and year.', '该子方向该年份暂未返回论文。');
}

export async function savePaperInPlaceOp(
  store: DrilldownHost,
  paper: TrendPaper,
  arxivFormat?: ArxivFormat
): Promise<void> {
  const s = store.ui.value;
  if (s.savingIds.includes(paper.id) || !s.drill) {
    return;
  }
  const { topicId } = s.drill.target;
  const [prevIn, prevDoc] = [Boolean(paper.inLibrary), paper.docId];
  store.patch({ savingIds: [...s.savingIds, paper.id] });
  store.syncDrillPaper(paper.id, true, prevDoc);
  if (!prevIn) {
    store.updateRowCoverage(topicId, 1);
  }
  try {
    const doc = await saveGraphPaper(paper, { mode: 'auto', arxivFormat }, store.shell);
    store.syncDrillPaper(paper.id, true, doc.id);
    store.updateRowCoverage(topicId, 0, doc.id);
  } catch (err) {
    store.syncDrillPaper(paper.id, prevIn, prevDoc);
    if (!prevIn) {
      store.updateRowCoverage(topicId, -1);
    }
    toast(message(err));
  } finally {
    store.patch({ savingIds: store.ui.value.savingIds.filter(id => id !== paper.id) });
  }
}
