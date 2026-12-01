import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum
} from 'd3-force';
import {
  detectCitationClusters,
  edgePairKey,
  edgeWeight,
  mulberry32,
  type CitationCluster
} from './graph-clusters.js';
import type { GraphEdge, GraphNode, GraphPaper, PositionedGraphNode } from './types.js';

export function reconstructInvertedAbstract(
  inv: Record<string, number[]> | null | undefined
): string {
  if (!inv || typeof inv !== 'object') {
    return '';
  }
  const pairs: [number, string][] = [];
  for (const [word, positions] of Object.entries(inv)) {
    if (!word || !Array.isArray(positions)) {
      continue;
    }
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isInteger(pos) && pos >= 0 && pos < 50_000) {
        pairs.push([pos, word]);
      }
    }
  }
  return pairs
    .sort((a, b) => a[0] - b[0])
    .map(p => p[1])
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function rankEarlierByCoCitation(
  candidates: GraphPaper[],
  seedCountMap: Map<string, number>,
  limit: number
): GraphPaper[] {
  const unique = new Map<string, GraphPaper>();
  for (const p of candidates) {
    const prev = unique.get(p.id);
    if (!prev || (p.citationCount ?? 0) > (prev.citationCount ?? 0)) {
      unique.set(p.id, p);
    }
  }
  return [...unique.values()]
    .sort(
      (a, b) =>
        (seedCountMap.get(b.id) ?? 0) - (seedCountMap.get(a.id) ?? 0) ||
        (b.citationCount ?? 0) - (a.citationCount ?? 0) ||
        (a.year ?? 9999) - (b.year ?? 9999) ||
        a.id.localeCompare(b.id)
    )
    .slice(0, Math.max(0, Math.floor(limit)));
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const safeCite = (v?: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
const inc = (m: Map<string, number>, k: string): void => {
  m.set(k, (m.get(k) ?? 0) + 1);
};

export function timelineCitationScale(nodes: readonly GraphNode[]): {
  maxLog: number;
  ticks: number[];
} {
  const maxCite = nodes.reduce((m, n) => Math.max(m, safeCite(n.citationCount)), 0);
  const maxExp = Math.max(1, Math.ceil(Math.log10(Math.max(1, maxCite))));
  const maxLog = Math.max(maxExp, Math.log10(maxCite + 1));
  const step = maxExp > 5 ? 2 : 1;
  const ticks: number[] = [0];
  for (let e = step; e <= maxExp; e += step) {
    ticks.push(10 ** e);
  }
  if (ticks.at(-1)! < 10 ** maxExp) {
    ticks.push(10 ** maxExp);
  }
  return { maxLog, ticks };
}

interface EdgeSets {
  ordered: GraphNode[];
  refSets: Map<string, Set<string>>;
  relSets: Map<string, Set<string>>;
}

function collectDirectEdges(
  ordered: readonly GraphNode[],
  oaToId: ReadonlyMap<string, string>,
  refSets: ReadonlyMap<string, Set<string>>
) {
  const edges: GraphEdge[] = [];
  const citesKeys = new Set<string>();
  const directPairs = new Set<string>();
  const coCites = new Map<string, string[]>();
  for (const u of ordered) {
    const inMap: string[] = [];
    for (const refId of [...(refSets.get(u.id) ?? [])].sort()) {
      const vId = oaToId.get(refId);
      const ck = `${u.id}->${vId ?? ''}`;
      if (!vId || vId === u.id || citesKeys.has(ck)) {
        continue;
      }
      citesKeys.add(ck);
      directPairs.add(edgePairKey(u.id, vId));
      inMap.push(vId);
      edges.push({
        source: u.id,
        target: vId,
        kind: 'cites',
        weight: 1,
        relationType: 'direct_citation',
        direction: 'source_cites_target',
        provider: 'openalex',
        reason: 'Direct citation'
      });
    }
    inMap.sort();
    for (let i = 0; i < inMap.length; i++) {
      for (let j = i + 1; j < inMap.length; j++) {
        const pk = edgePairKey(inMap[i], inMap[j]);
        const list = coCites.get(pk) ?? [];
        list.push(u.id);
        coCites.set(pk, list);
      }
    }
  }
  return { edges, directPairs, coCites };
}

function makeSimEdge(
  u: GraphNode,
  v: GraphNode,
  ctx: EdgeSets,
  coCiters: readonly string[]
): GraphEdge | null {
  const ru = ctx.refSets.get(u.id);
  const rv = ctx.refSets.get(v.id);
  const sharedRefs = ru && rv ? [...ru].filter(r => rv.has(r)).sort() : [];
  const shared = sharedRefs.length;
  const bc = shared > 0 && ru && rv ? shared / Math.sqrt(ru.size * rv.size) : 0;
  const co = coCiters.length;
  const hasRel = (a: GraphNode, b: GraphNode) =>
    Boolean(
      ctx.relSets.get(a.id)?.has(b.id) || (b.openAlexId && ctx.relSets.get(a.id)?.has(b.openAlexId))
    );
  const oaRel = hasRel(u, v) || hasRel(v, u);
  if (shared < 2 && co < 2 && !oaRel) {
    return null;
  }
  const coScore = co >= 2 ? Math.min(0.45, co * 0.12) : 0;
  const base = {
    source: u.id,
    target: v.id,
    kind: 'related' as const,
    weight: Number(clamp(bc + coScore + (oaRel ? 0.2 : 0), 0.15, 0.95).toFixed(3)),
    direction: 'undirected' as const,
    provider: 'openalex' as const
  };
  if (co >= 2 && (shared < 2 || coScore >= bc)) {
    return {
      ...base,
      relationType: 'co_citation',
      sharedCount: co,
      sharedPapers: coCiters.slice(0, 12),
      reason: `Co-cited by ${co} papers`
    };
  }
  if (shared >= 2) {
    return {
      ...base,
      relationType: 'bib_coupling',
      sharedCount: shared,
      sharedPapers: sharedRefs.slice(0, 12),
      reason: `${shared} shared references`
    };
  }
  const relSeeds = [u, v]
    .filter(n => n.isSeed && hasRel(n, n === u ? v : u))
    .map(n => n.id)
    .sort();
  return {
    ...base,
    relationType: 'external_rec',
    ...(relSeeds.length ? { seedIds: relSeeds } : {}),
    reason: 'OpenAlex related works'
  };
}

function selectSimEdges(
  ctx: EdgeSets,
  directPairs: ReadonlySet<string>,
  coCites: ReadonlyMap<string, string[]>
): GraphEdge[] {
  const candidates: GraphEdge[] = [];
  for (let i = 0; i < ctx.ordered.length; i++) {
    for (let j = i + 1; j < ctx.ordered.length; j++) {
      const pk = edgePairKey(ctx.ordered[i].id, ctx.ordered[j].id);
      if (directPairs.has(pk)) {
        continue;
      }
      const cand = makeSimEdge(ctx.ordered[i], ctx.ordered[j], ctx, coCites.get(pk) ?? []);
      if (cand) {
        candidates.push(cand);
      }
    }
  }
  candidates.sort(
    (a, b) =>
      (b.weight ?? 0) - (a.weight ?? 0) ||
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target)
  );
  const simCap = Math.ceil(ctx.ordered.length * 2.5);
  const simDeg = new Map<string, number>();
  const kept: GraphEdge[] = [];
  for (const c of candidates) {
    if (kept.length >= simCap) {
      break;
    }
    if ((simDeg.get(c.source) ?? 0) >= 3 || (simDeg.get(c.target) ?? 0) >= 3) {
      continue;
    }
    kept.push(c);
    inc(simDeg, c.source);
    inc(simDeg, c.target);
  }
  return kept;
}

function normalizeFallback(e: GraphEdge, nodeById: ReadonlyMap<string, GraphNode>): GraphEdge {
  const relationType = e.relationType ?? (e.kind === 'cites' ? 'direct_citation' : 'external_rec');
  const provider = e.provider ?? nodeById.get(e.source)?.source ?? 'openalex';
  const recReason =
    provider === 's2' ? 'Semantic Scholar similar recommendations' : 'OpenAlex related works';
  return {
    ...e,
    weight: e.weight ?? (e.kind === 'cites' ? 1 : 0.4),
    relationType,
    direction:
      e.direction ?? (relationType === 'direct_citation' ? 'source_cites_target' : 'undirected'),
    provider,
    reason: e.reason ?? (relationType === 'direct_citation' ? 'Direct citation' : recReason),
    ...(e.seedIds?.length ? { seedIds: [...new Set(e.seedIds)].sort() } : {}),
    ...(e.sharedPapers?.length ? { sharedPapers: [...new Set(e.sharedPapers)].sort() } : {})
  };
}

function appendOrphanFallbacks(
  edges: GraphEdge[],
  fallbacks: readonly GraphEdge[],
  nodeById: ReadonlyMap<string, GraphNode>,
  seedIds: ReadonlySet<string>
): void {
  const linked = new Set<string>();
  const seen = new Set<string>();
  edges.forEach(e => {
    linked.add(e.source).add(e.target);
    seen.add(`${e.source}->${e.target}:${e.kind}`);
  });
  const ordered = [...fallbacks].sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target) ||
      a.kind.localeCompare(b.kind) ||
      (a.relationType ?? '').localeCompare(b.relationType ?? '')
  );
  const orphan = (id: string) => !seedIds.has(id) && !linked.has(id);
  for (const e of ordered) {
    const key = `${e.source}->${e.target}:${e.kind}`;
    const valid = nodeById.has(e.source) && nodeById.has(e.target) && e.source !== e.target;
    if (!valid || (!orphan(e.source) && !orphan(e.target)) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    edges.push(normalizeFallback(e, nodeById));
    linked.add(e.source).add(e.target);
  }
}

export function buildCitationGraphEdges(
  nodes: readonly GraphNode[],
  refsByNodeId: ReadonlyMap<string, readonly string[]>,
  relatedByNodeId: ReadonlyMap<string, readonly string[]>,
  seedFallbackEdges: readonly GraphEdge[] = []
): GraphEdge[] {
  if (!nodes.length) {
    return [];
  }
  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const nodeById = new Map(ordered.map(n => [n.id, n]));
  const seedIds = new Set(ordered.filter(n => n.isSeed).map(n => n.id));
  const oaToId = new Map<string, string>();
  const refSets = new Map<string, Set<string>>();
  const relSets = new Map<string, Set<string>>();
  for (const n of ordered) {
    oaToId.set(n.id, n.id);
    if (n.openAlexId) {
      oaToId.set(n.openAlexId, n.id);
    }
    if (refsByNodeId.get(n.id)?.length) {
      refSets.set(n.id, new Set(refsByNodeId.get(n.id)));
    }
    if (relatedByNodeId.get(n.id)?.length) {
      relSets.set(n.id, new Set(relatedByNodeId.get(n.id)));
    }
  }
  const { edges, directPairs, coCites } = collectDirectEdges(ordered, oaToId, refSets);
  edges.push(...selectSimEdges({ ordered, refSets, relSets }, directPairs, coCites));
  appendOrphanFallbacks(edges, seedFallbackEdges, nodeById, seedIds);
  return edges;
}

interface SimNode extends SimulationNodeDatum {
  node: GraphNode;
  log: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  r: number;
  cid?: string;
}
interface SimLink extends SimulationLinkDatum<SimNode> {
  source: string | SimNode;
  target: string | SimNode;
  dist: number;
  str: number;
}
interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  cx: number;
  cy: number;
  gap: number;
}

function clampSim(items: SimNode[], b: Bounds, maxDriftY?: number): void {
  for (const d of items) {
    const yLo = maxDriftY !== undefined ? Math.max(b.minY, d.ty - maxDriftY) : b.minY;
    const yHi = maxDriftY !== undefined ? Math.min(b.maxY, d.ty + maxDriftY) : b.maxY;
    d.vx = clamp(Number.isFinite(d.x + d.vx) ? d.x + d.vx : d.tx, b.minX, b.maxX) - d.x;
    d.vy = clamp(Number.isFinite(d.y + d.vy) ? d.y + d.vy : d.ty, yLo, yHi) - d.y;
  }
}

function seedPositions(
  items: SimNode[],
  mode: 'timeline' | 'network',
  clusters: readonly CitationCluster[],
  b: Bounds
): void {
  const spanX = b.maxX - b.minX;
  const spanY = b.maxY - b.minY;
  if (mode === 'timeline') {
    const years = items
      .map(d => d.node.year)
      .filter((y): y is number => typeof y === 'number' && Number.isFinite(y))
      .sort((a, y) => a - y);
    const medY = years[Math.floor(years.length / 2)] ?? 2020;
    const loY = years[0] ?? medY - 1;
    const hiY = years.at(-1) ?? medY + 1;
    const { maxLog } = timelineCitationScale(items.map(d => d.node));
    items.forEach((d, idx) => {
      const yr =
        typeof d.node.year === 'number' && Number.isFinite(d.node.year) ? d.node.year : medY;
      d.tx =
        hiY === loY
          ? b.minX + ((idx + 0.5) / items.length) * spanX
          : b.minX + ((yr - loY) / Math.max(1, hiY - loY)) * spanX;
      d.ty = clamp(b.minY + (1 - d.log / maxLog) * spanY, b.minY, b.maxY);
      const jitter = items.length > 1 ? ((idx % 5) - 2) * 0.6 : 0;
      d.x = clamp(d.tx + jitter, b.minX, b.maxX);
      d.y = d.ty;
    });
    return;
  }
  if (items.length === 1) {
    return;
  }
  const centers = new Map<string, { x: number; y: number }>();
  if (clusters.length >= 2) {
    clusters.forEach((c, idx) => {
      const a = (idx / clusters.length) * Math.PI * 2 - Math.PI / 2;
      centers.set(c.id, {
        x: b.cx + Math.cos(a) * spanX * 0.3,
        y: b.cy + Math.sin(a) * spanY * 0.28
      });
    });
  }
  const minSpan = Math.min(spanX, spanY);
  items.forEach((d, idx) => {
    const anc = d.cid ? centers.get(d.cid) : undefined;
    if (anc) {
      d.tx = d.node.isSeed ? b.cx + (anc.x - b.cx) * 0.16 : anc.x;
      d.ty = d.node.isSeed ? b.cy + (anc.y - b.cy) * 0.16 : anc.y;
    }
    const a = idx * 2.399963229728653;
    const rad = (d.node.isSeed ? 0.08 : 0.18) * minSpan * Math.sqrt((idx + 1) / (items.length + 1));
    d.x = clamp(d.tx + Math.cos(a) * rad, b.minX, b.maxX);
    d.y = clamp(d.ty + Math.sin(a) * rad, b.minY, b.maxY);
  });
}

function attachNetworkForces(
  sim: Simulation<SimNode, SimLink>,
  items: SimNode[],
  edges: readonly GraphEdge[],
  clustered: boolean,
  b: Bounds
): void {
  const byId = new Map(items.map(d => [d.node.id, d]));
  const spanX = b.maxX - b.minX;
  const spanY = b.maxY - b.minY;
  const cell = Math.sqrt((spanX * spanY) / Math.max(1, items.length));
  const ideal = Math.hypot(spanX, spanY) * 0.34;
  // INVARIANT: Canonical link order guarantees permutation-invariant forceLink relaxation.
  const links: SimLink[] = edges
    .filter(e => e.source !== e.target && byId.has(e.source) && byId.has(e.target))
    .map(e => {
      const [source, target] = e.source < e.target ? [e.source, e.target] : [e.target, e.source];
      const w = edgeWeight(e, 0.6);
      const same =
        Boolean(byId.get(source)!.cid) && byId.get(source)!.cid === byId.get(target)!.cid;
      let dist = ideal * (0.95 - 0.35 * w);
      let str = 0.14 + 0.18 * w;
      if (clustered) {
        dist = same ? ideal * (0.42 - 0.12 * w) : ideal * 0.95;
        str = same ? 0.32 + 0.22 * w : 0.03;
      }
      return { source, target, dist, str };
    })
    .sort(
      (a, bLink) =>
        a.source.localeCompare(bLink.source) ||
        a.target.localeCompare(bLink.target) ||
        a.dist - bLink.dist ||
        a.str - bLink.str
    );
  const seedPull = clustered ? 0.15 : 0.06;
  const otherPull = clustered ? 0.24 : 0.06;
  const pull = (d: SimNode) => (d.node.isSeed ? seedPull : otherPull);
  sim
    .force(
      'link',
      forceLink<SimNode, SimLink>(links)
        .id(d => d.node.id)
        .distance(l => l.dist)
        .strength(l => l.str)
    )
    .force(
      'charge',
      forceManyBody<SimNode>()
        .strength(-(cell * cell * 0.055))
        .distanceMax(ideal * 1.25)
    )
    .force(
      'collide',
      forceCollide<SimNode>(d => d.r + b.gap + (items.length <= 24 ? 3 : 0.5))
        .strength(1)
        .iterations(6)
    )
    .force('center', forceCenter<SimNode>(b.cx, b.cy).strength(clustered ? 0 : 0.08))
    .force('x', forceX<SimNode>(d => d.tx).strength(pull))
    .force('y', forceY<SimNode>(d => d.ty).strength(pull))
    .force('bounds', () => clampSim(items, b));
}

export function computeCitationMapLayout(
  nodes: GraphNode[],
  edges: GraphEdge[],
  mode: 'timeline' | 'network',
  width: number,
  height: number,
  precomputedClusters?: readonly CitationCluster[]
): PositionedGraphNode[] {
  if (!nodes.length) {
    return [];
  }
  const safeW = Math.max(160, Number.isFinite(width) ? width : 800);
  const safeH = Math.max(160, Number.isFinite(height) ? height : 500);
  const padX =
    mode === 'timeline'
      ? Math.min(72, Math.max(48, safeW * 0.09))
      : Math.min(68, Math.max(36, safeW * 0.085));
  const padY = Math.min(44, Math.max(24, safeH * 0.08));
  const maxX = Math.max(padX + 1, safeW - padX);
  const maxY = Math.max(padY + 1, safeH - padY);
  const scale = Math.min(
    1,
    Math.max(5, Math.min(14, Math.sqrt(((maxX - padX) * (maxY - padY)) / (nodes.length * 14)))) / 14
  );
  const b: Bounds = {
    minX: padX,
    maxX,
    minY: padY,
    maxY,
    cx: (padX + maxX) / 2,
    cy: (padY + maxY) / 2,
    gap: Math.max(2, Math.round(4 * scale))
  };
  const clusters =
    mode === 'network' ? (precomputedClusters ?? detectCitationClusters(nodes, edges)) : [];
  const nodeCluster = new Map<string, string>();
  clusters.forEach(c => c.nodeIds.forEach(id => nodeCluster.set(id, c.id)));
  const logs = nodes.map(n => Math.log10(safeCite(n.citationCount) + 1));
  const loLog = Math.min(...logs);
  const logSpan = Math.max(...logs) - loLog;
  const items: SimNode[] = nodes.map((n, idx) => {
    const absU = clamp(logs[idx] / 4.5, 0, 1);
    const u = 0.68 * (logSpan > 0.05 ? (logs[idx] - loLog) / logSpan : absU) + 0.32 * absU;
    return {
      node: n,
      log: logs[idx],
      x: b.cx,
      y: b.cy,
      vx: 0,
      vy: 0,
      tx: b.cx,
      ty: b.cy,
      r: Math.max(5, Math.min(18, Math.round((n.isSeed ? 13 + u * 5 : 6 + u * 11) * scale))),
      cid: nodeCluster.get(n.id)
    };
  });
  // INVARIANT: Simulate in canonical ID order so coordinates are permutation-invariant while returning caller order.
  const simItems = [...items].sort((a, bNode) => a.node.id.localeCompare(bNode.node.id));
  const maxDriftY =
    mode === 'timeline' ? Math.min(14, Math.max(8, (maxY - padY) * 0.045)) : undefined;
  seedPositions(simItems, mode, clusters, b);
  if (simItems.length > 1) {
    // INVARIANT: Seeded randomSource + synchronous .stop().tick() ensures deterministic layout with zero timers.
    const sim = forceSimulation<SimNode, SimLink>(simItems)
      .randomSource(mulberry32(0x2f6e2b1))
      .velocityDecay(0.42)
      .stop();
    if (mode === 'timeline') {
      sim
        .force('x', forceX<SimNode>(d => d.tx).strength(0.08))
        .force('y', forceY<SimNode>(d => d.ty).strength(0.75))
        .force(
          'collide',
          forceCollide<SimNode>(d => d.r + b.gap * 0.65)
            .strength(1)
            .iterations(6)
        )
        .force('bounds', () => clampSim(simItems, b, maxDriftY));
    } else {
      attachNetworkForces(sim, simItems, edges, clusters.length >= 2, b);
    }
    sim.tick(140);
  }
  return items.map(({ node, x, y, r, cid }) => ({
    ...node,
    x: Number(clamp(Number.isFinite(x) ? x : b.cx, b.minX, b.maxX).toFixed(2)),
    y: Number(clamp(Number.isFinite(y) ? y : b.cy, b.minY, b.maxY).toFixed(2)),
    radius: r,
    ...(cid ? { clusterId: cid } : {})
  }));
}
