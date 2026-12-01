import type {
  GraphEdgeDirection,
  GraphEdgeProvider,
  GraphEdgeRelationType
} from '../../shared/research-types.js';
import type {
  GraphDirection,
  GraphEdge,
  GraphExploreResult,
  GraphNode,
  GraphPaper
} from '../../shared/types.js';
import { researchText } from './labels.js';

export type AuthorLabelMode = 'first' | 'last';
export type GraphViewMode = 'network' | 'timeline';
export interface TrailStep {
  label: string;
  direction: GraphDirection;
  seedIds: string[];
  result: GraphExploreResult;
  selectedId: string | null;
}
export const CM_CAP = 40;
export const CM_DIRS: readonly GraphDirection[] = ['earlier', 'later', 'similar'];
export const CM_DIR_TEXT: Record<GraphDirection, string> = {
  earlier: 'Earlier',
  later: 'Later',
  similar: 'Similar'
};
export const yn = (v: boolean): 'true' | 'false' => (v ? 'true' : 'false');
export const patchTrail = (
  trail: readonly TrailStep[],
  match: (p: GraphPaper) => boolean,
  inLib: boolean,
  docId?: string
): TrailStep[] =>
  trail.map(step => {
    const upd = <T extends GraphPaper>(xs: readonly T[]) =>
      xs.map(p => (match(p) ? { ...p, inLibrary: inLib, docId: inLib ? docId : undefined } : p));
    const r = step.result;
    return r.nodes.some(match) || r.seeds.some(match)
      ? { ...step, result: { ...r, nodes: upd(r.nodes), seeds: upd(r.seeds) } }
      : step;
  });

export interface ResolvedEdgeMeta {
  key: string;
  relationType: GraphEdgeRelationType;
  direction: GraphEdgeDirection;
  provider: GraphEdgeProvider;
  sharedCount: number;
  sharedPapers: string[];
  seedIds: string[];
  reason: string;
}

export interface EdgeEntry {
  edge: GraphEdge;
  meta: ResolvedEdgeMeta;
}

export const RELATION_ORDER: readonly GraphEdgeRelationType[] = [
  'direct_citation',
  'co_citation',
  'bib_coupling',
  'external_rec'
];
const REL_LABEL: Record<GraphEdgeRelationType, () => string> = {
  direct_citation: researchText.edgeRelCites,
  co_citation: researchText.edgeRelCoCited,
  bib_coupling: researchText.edgeRelBibCoupling,
  external_rec: researchText.edgeRelSimilar
};
const PROV_LABEL: Record<GraphEdgeProvider, () => string> = {
  openalex: () => 'OpenAlex',
  s2: () => 'Semantic Scholar',
  europepmc: () => 'Europe PMC',
  arxiv: () => 'arXiv',
  local: researchText.edgeProviderLocal
};

export const clipText = (s: string, max: number): string =>
  s.length > max ? `${s.slice(0, max - 1)}…` : s;

export function authorSurname(author: string): string {
  const clean = author.replace(/\s+et\s+al\.?$/i, '').trim();
  if (!clean) {
    return '';
  }
  return clean.includes(',') ? clean.split(',')[0].trim() : (clean.split(/\s+/).at(-1) ?? clean);
}

export const graphEdgeKey = (
  edge: Pick<GraphEdge, 'source' | 'target' | 'kind' | 'relationType'>
): string => {
  const rel = edge.relationType ?? (edge.kind === 'cites' ? 'direct_citation' : 'external_rec');
  return `${edge.source}->${edge.target}:${rel}`;
};

export const formatEdgeRelationLabel = (rel: GraphEdgeRelationType): string => REL_LABEL[rel]();
export const formatEdgeProviderLabel = (p: GraphEdgeProvider): string => PROV_LABEL[p]();

const defaultReason = (rel: GraphEdgeRelationType, n: number, p: GraphEdgeProvider): string =>
  ({
    direct_citation: 'Direct citation',
    co_citation: `Co-cited by ${n} papers`,
    bib_coupling: `${n} shared references`,
    external_rec: p === 's2' ? 'Semantic Scholar similar recommendations' : 'OpenAlex related works'
  })[rel];

export function resolveEdgeMeta(
  edge: GraphEdge,
  nodeById?: ReadonlyMap<string, GraphNode>
): ResolvedEdgeMeta {
  const relationType: GraphEdgeRelationType =
    edge.relationType ?? (edge.kind === 'cites' ? 'direct_citation' : 'external_rec');
  const direction: GraphEdgeDirection =
    edge.direction ?? (relationType === 'direct_citation' ? 'source_cites_target' : 'undirected');
  const provider: GraphEdgeProvider =
    edge.provider ?? nodeById?.get(edge.source)?.source ?? 'openalex';
  const sharedPapers = edge.sharedPapers?.length ? [...new Set(edge.sharedPapers)].sort() : [];
  const sharedCount =
    typeof edge.sharedCount === 'number' && Number.isFinite(edge.sharedCount)
      ? edge.sharedCount
      : sharedPapers.length;
  const seedIds = edge.seedIds?.length ? [...new Set(edge.seedIds)].sort() : [];
  const reason = edge.reason || defaultReason(relationType, sharedCount, provider);
  return {
    key: graphEdgeKey(edge),
    relationType,
    direction,
    provider,
    sharedCount,
    sharedPapers,
    seedIds,
    reason
  };
}

export function shortPaperRef(id: string, nodeById?: ReadonlyMap<string, GraphNode>): string {
  const node = nodeById?.get(id);
  if (!node) {
    return id;
  }
  const surname = authorSurname(node.firstAuthor || node.authors[0] || '');
  if (surname) {
    return node.year ? `${surname} ${node.year}` : surname;
  }
  return clipText(node.title, 22);
}

const fmtIdList = (
  ids: readonly string[],
  nodeById?: ReadonlyMap<string, GraphNode>,
  cap = 4,
  total = ids.length
): string => {
  const head = ids
    .slice(0, cap)
    .map(id => shortPaperRef(id, nodeById))
    .join(', ');
  const rest = Math.max(total, ids.length) - Math.min(cap, ids.length);
  return rest > 0 ? `${head} +${rest}` : head;
};

export function formatEdgeBasis(
  meta: ResolvedEdgeMeta,
  nodeById?: ReadonlyMap<string, GraphNode>
): string {
  if (meta.relationType === 'direct_citation') {
    return researchText.edgeBasisDirect();
  }
  if (meta.relationType === 'co_citation') {
    return researchText.edgeBasisCoCited(meta.sharedCount);
  }
  if (meta.relationType === 'bib_coupling') {
    return researchText.edgeBasisBibCoupling(meta.sharedCount);
  }
  if (meta.seedIds.length) {
    return researchText.edgeBasisSeeds(fmtIdList(meta.seedIds, nodeById, 3));
  }
  return meta.provider === 's2' ? researchText.edgeBasisS2() : researchText.edgeBasisOaRelated();
}

export function formatEdgeDetailBasis(
  meta: ResolvedEdgeMeta,
  nodeById?: ReadonlyMap<string, GraphNode>
): string {
  const resolved = meta.sharedPapers.filter(id => nodeById?.has(id));
  const shared = resolved.length
    ? fmtIdList(resolved, nodeById, 4, Math.max(meta.sharedCount, meta.sharedPapers.length))
    : '';
  if (meta.relationType === 'bib_coupling' && shared) {
    return researchText.edgeSharedRefsDetail(meta.sharedCount, shared);
  }
  if (meta.relationType === 'co_citation' && shared) {
    return researchText.edgeCoCitersDetail(meta.sharedCount, shared);
  }
  if (meta.relationType === 'external_rec' && meta.seedIds.length) {
    return researchText.edgeSeedsDetail(meta.seedIds.length, fmtIdList(meta.seedIds, nodeById));
  }
  return formatEdgeBasis(meta, nodeById);
}

export function buildEdgeEntries(nodes: readonly GraphNode[], edges: readonly GraphEdge[]) {
  const nodeById = new Map(nodes.map(n => [n.id, n]));
  const entries: EdgeEntry[] = edges
    .filter(e => nodeById.has(e.source) && nodeById.has(e.target))
    .map(edge => ({ edge, meta: resolveEdgeMeta(edge, nodeById) }))
    .sort(
      (a, b) =>
        RELATION_ORDER.indexOf(a.meta.relationType) - RELATION_ORDER.indexOf(b.meta.relationType) ||
        (b.edge.weight ?? 0) - (a.edge.weight ?? 0) ||
        a.meta.key.localeCompare(b.meta.key)
    );
  return { nodeById, entries };
}
