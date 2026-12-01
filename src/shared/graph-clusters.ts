import { UndirectedGraph } from 'graphology';
import louvainMod from 'graphology-communities-louvain';
import { bidirectional, singleSourceLength } from 'graphology-shortest-path/unweighted.js';
import type { GraphEdge, GraphNode, PositionedGraphNode } from './types.js';

export interface CitationCluster {
  id: string;
  label: string;
  nodeIds: string[];
  count: number;
  colorIndex: number;
}
export interface ClusterHull {
  clusterId: string;
  label: string;
  colorIndex: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  labelX: number;
  labelY: number;
}

export const edgePairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STOP = new Set(
  'the and for with from into over under via using based towards toward through between beyond without within across about after before are was were that this these those its their our can may not but all any one two new novel fast high low large deep neural model models paper study approach method methods analysis system systems framework learning network networks efficient improved better multi pre self end real time data task tasks performance scale scaling language general unified automatic adaptive dynamic effective evaluation survey review benchmark benchmarks'.split(
    ' '
  )
);
const SHORT_KEEP = new Set('kv ai rl qa lm 3d 2d ir ml dl io os'.split(' '));
const ACRONYMS = new Set(
  'kv llm llms gpu gpus cpu rag rlhf nlp vlm moe lora ai rl qa lm 3d 2d sft dpo ppo mlp cnn rnn gnn vit nerf cuda fp8 int4 int8'.split(
    ' '
  )
);

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const capLabel = (s: string, max = 24): string =>
  s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
const bump = (m: Map<string, number>, k: string, d = 1): void => {
  m.set(k, (m.get(k) ?? 0) + d);
};

export function edgeWeight(e: GraphEdge, fallback = 0.55): number {
  if (typeof e.weight === 'number' && Number.isFinite(e.weight)) {
    return clamp(e.weight, 0.15, 1);
  }
  return clamp(e.kind === 'cites' ? 1 : fallback, 0.15, 1);
}

function fmtTok(tok: string): string {
  if (!tok) {
    return '';
  }
  if (ACRONYMS.has(tok)) {
    return tok.toUpperCase();
  }
  if (tok.includes('-')) {
    return tok.split('-').map(fmtTok).filter(Boolean).join('-');
  }
  return tok[0].toUpperCase() + tok.slice(1);
}

function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const w of text
    .toLowerCase()
    .replace(/[^a-z0-9\p{Script=Han}-]+/gu, ' ')
    .split(/\s+/)) {
    const c = w.replace(/-+/g, '-').replace(/^-|-$/g, '');
    const tooShort = c.length < 3 && !SHORT_KEEP.has(c) && !/\p{Script=Han}/u.test(c);
    if (!c || /^\d+$/.test(c) || STOP.has(c) || tooShort) {
      continue;
    }
    out.push(c);
  }
  return out;
}

function scanTerms(nodes: readonly GraphNode[], tf?: Map<string, number>): Map<string, number> {
  const df = new Map<string, number>();
  const add = (toks: string[], bag: Set<string>, mult: number) => {
    for (let i = 0; i < toks.length; i++) {
      bag.add(toks[i]);
      if (tf) {
        bump(tf, toks[i], mult);
      }
      if (i + 1 < toks.length && toks[i] !== toks[i + 1]) {
        const bi = `${toks[i]} ${toks[i + 1]}`;
        bag.add(bi);
        if (tf) {
          bump(tf, bi, mult * 1.15);
        }
      }
    }
  };
  for (const n of nodes) {
    const bag = new Set<string>();
    add(tokenize(n.title), bag, 1);
    if (n.topic) {
      add(tokenize(n.topic), bag, 1.5);
    }
    bag.forEach(term => bump(df, term));
  }
  return df;
}

export function extractClusterLabel(
  clusterNodes: readonly GraphNode[],
  allNodes: readonly GraphNode[],
  avoid?: ReadonlySet<string>
): string {
  const tf = new Map<string, number>();
  const docFreq = scanTerms(allNodes);
  const cDf = scanTerms(clusterNodes, tf);
  const total = Math.max(1, allNodes.length);
  const ranked = [...tf.entries()]
    .map(([term, f]) => {
      let boost = 1;
      if (term.includes(' ')) {
        boost = (cDf.get(term) ?? 0) >= 2 ? 1.45 : 1.05;
      }
      return {
        term,
        score: f * (Math.log((total + 1) / ((docFreq.get(term) ?? 1) + 1)) + 0.35) * boost
      };
    })
    .sort((a, b) => b.score - a.score || a.term.localeCompare(b.term))
    .map(x => x.term);

  for (const top of ranked) {
    const words = top.split(' ');
    let label = words.map(fmtTok).filter(Boolean).join(' ');
    if (words.length === 1 && label.length < 18) {
      const sec = ranked.find(
        r => !r.includes(' ') && r !== top && !top.includes(r) && !r.includes(top)
      );
      if (sec) {
        label = `${label} ${fmtTok(sec)}`;
      }
    }
    const capped = capLabel(label);
    if (capped && !avoid?.has(capped.toLowerCase())) {
      return capped;
    }
  }
  return capLabel(
    clusterNodes[0]?.title.split(/\s+/).filter(Boolean).slice(0, 2).join(' ') || 'Topic'
  );
}

type WeightedGraph = UndirectedGraph<Record<string, never>, { weight: number }>;

function buildCanonicalGraph(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  dampSeeds = false
): { graph: WeightedGraph; sorted: GraphNode[]; seeds: Set<string> } {
  const graph: WeightedGraph = new UndirectedGraph();
  const sorted: GraphNode[] = [];
  const seeds = new Set<string>();
  for (const n of [...nodes].sort((a, b) => a.id.localeCompare(b.id))) {
    if (graph.hasNode(n.id)) {
      continue;
    }
    graph.addNode(n.id);
    sorted.push(n);
    if (n.isSeed) {
      seeds.add(n.id);
    }
  }
  const canonical = edges
    .filter(e => e.source !== e.target && graph.hasNode(e.source) && graph.hasNode(e.target))
    .map(e => ({
      u: e.source < e.target ? e.source : e.target,
      v: e.source < e.target ? e.target : e.source,
      w: edgeWeight(e)
    }))
    .sort((a, b) => a.u.localeCompare(b.u) || a.v.localeCompare(b.v) || a.w - b.w);
  for (const e of canonical) {
    const damp = dampSeeds && seeds.has(e.u) !== seeds.has(e.v) ? 0.35 : 1;
    graph.updateUndirectedEdge(e.u, e.v, attr => ({ weight: (attr.weight ?? 0) + e.w * damp }));
  }
  return { graph, sorted, seeds };
}

function addLexicalWeights(
  graph: WeightedGraph,
  sorted: readonly GraphNode[],
  seeds: ReadonlySet<string>,
  toks: ReadonlyMap<string, Set<string>>
): void {
  for (let i = 0; i < sorted.length; i++) {
    const a = toks.get(sorted[i].id)!;
    if (!a.size) {
      continue;
    }
    for (let j = i + 1; j < sorted.length; j++) {
      const b = toks.get(sorted[j].id)!;
      const shared = [...a].filter(w => b.has(w)).length;
      if (shared > 0) {
        const u = sorted[i].id;
        const v = sorted[j].id;
        const damp = seeds.has(u) !== seeds.has(v) ? 0.35 : 1;
        const w = clamp((shared / Math.sqrt(a.size * b.size)) * 0.55, 0.08, 0.55) * damp;
        graph.updateUndirectedEdge(u, v, attr => ({ weight: (attr.weight ?? 0) + w }));
      }
    }
  }
}

function mergeSmallest(groups: string[][], graph: WeightedGraph): void {
  const sIdx = groups.reduce((b, g, i) => (g.length < groups[b].length ? i : b), 0);
  const owner = new Map<string, number>();
  groups.forEach((g, idx) => g.forEach(id => owner.set(id, idx)));
  const scores = new Array<number>(groups.length).fill(0);
  for (const u of groups[sIdx]) {
    graph.forEachNeighbor(u, v => {
      const gi = owner.get(v);
      if (gi !== undefined && gi !== sIdx) {
        scores[gi] += graph.getEdgeAttribute(u, v, 'weight');
      }
    });
  }
  let target = sIdx === 0 ? 1 : 0;
  let best = -1;
  groups.forEach((g, i) => {
    if (i === sIdx) {
      return;
    }
    const sc =
      scores[i] / Math.max(1, Math.sqrt(groups[sIdx].length * g.length)) +
      0.001 / (groups[sIdx].length + g.length);
    if (sc > best + 1e-12) {
      best = sc;
      target = i;
    }
  });
  groups[target] = [...groups[target], ...groups[sIdx]].sort();
  groups.splice(sIdx, 1);
}

function balanceGroups(
  groups: string[][],
  graph: WeightedGraph,
  byId: ReadonlyMap<string, GraphNode>,
  toks: ReadonlyMap<string, Set<string>>,
  n: number
): void {
  const minK = n < 6 ? 1 : 3;
  const maxK = n <= 2 ? 1 : Math.min(5, Math.max(2, Math.floor(n / 2)));
  while (groups.length > maxK || (groups.length > minK && groups.some(g => g.length === 1))) {
    mergeSmallest(groups, graph);
  }
  while (groups.length < minK) {
    const big = groups.reduce((b, g, i) => (g.length > groups[b].length ? i : b), 0);
    if (groups[big].length < 2) {
      break;
    }
    const ord = [...groups[big]].sort(
      (a, b) =>
        (byId.get(a)!.year ?? 0) - (byId.get(b)!.year ?? 0) ||
        [...toks.get(a)!]
          .sort()
          .join(',')
          .localeCompare([...toks.get(b)!].sort().join(',')) ||
        a.localeCompare(b)
    );
    const mid = Math.floor(ord.length / 2);
    groups[big] = ord.slice(0, mid).sort();
    groups.push(ord.slice(mid).sort());
  }
}

export function detectCitationClusters(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[]
): CitationCluster[] {
  if (!nodes.length) {
    return [];
  }
  // INVARIANT: Dampen hub-seed links so distinct research sub-topics stay separable under Louvain.
  const { graph, sorted, seeds } = buildCanonicalGraph(nodes, edges, true);
  const byId = new Map(sorted.map(n => [n.id, n]));
  const toks = new Map(
    sorted.map(n => [n.id, new Set([...tokenize(n.title), ...(n.topic ? tokenize(n.topic) : [])])])
  );
  addLexicalWeights(graph, sorted, seeds, toks);
  let groups: string[][] = sorted.map(n => [n.id]);
  if (graph.size > 0) {
    // COMPAT: graphology-communities-louvain ships CJS module.exports with ESM default typings.
    const runLouvain = typeof louvainMod === 'function' ? louvainMod : louvainMod.default;
    const comm = runLouvain(graph, { getEdgeWeight: 'weight', rng: mulberry32(0x9e3779b9) });
    const buckets = new Map<number, string[]>();
    sorted.forEach(n => {
      const cid = comm[n.id] ?? 0;
      const list = buckets.get(cid) ?? [];
      list.push(n.id);
      buckets.set(cid, list);
    });
    groups = [...buckets.values()].map(ids => ids.sort());
  }
  balanceGroups(groups, graph, byId, toks, sorted.length);
  groups.sort((a, b) => b.length - a.length || a[0].localeCompare(b[0]));
  const used = new Set<string>();
  return groups.map((nodeIds, idx) => {
    const label = extractClusterLabel(
      nodeIds.map(id => byId.get(id)!),
      sorted,
      used
    );
    used.add(label.toLowerCase());
    return { id: `c${idx}`, label, nodeIds, count: nodeIds.length, colorIndex: idx % 5 };
  });
}

export function computeShortestPathToSeed(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  targetId: string
): { nodeIds: Set<string>; edgeKeys: Set<string> } {
  const { graph, seeds } = buildCanonicalGraph(nodes, edges);
  if (!targetId || !graph.hasNode(targetId)) {
    return { nodeIds: new Set(), edgeKeys: new Set() };
  }
  if (!seeds.size || seeds.has(targetId)) {
    return { nodeIds: new Set([targetId]), edgeKeys: new Set() };
  }
  const lengths = singleSourceLength(graph, targetId);
  const nearest = [...seeds]
    .filter(s => typeof lengths[s] === 'number')
    .sort((a, b) => lengths[a] - lengths[b] || a.localeCompare(b))[0];
  const path = nearest ? bidirectional(graph, targetId, nearest) : null;
  if (!path) {
    return { nodeIds: new Set([targetId]), edgeKeys: new Set() };
  }
  return {
    nodeIds: new Set(path),
    edgeKeys: new Set(path.slice(1).map((id, i) => edgePairKey(path[i], id)))
  };
}

export function selectBackboneEdges(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[]
): Set<string> {
  const seeds = new Set(nodes.filter(n => n.isSeed).map(n => n.id));
  const graph = new UndirectedGraph<Record<string, never>, { w: number; c: number }>();
  const keep = new Set<string>();
  for (const e of edges) {
    if (e.source === e.target) {
      continue;
    }
    if (seeds.has(e.source) || seeds.has(e.target)) {
      keep.add(edgePairKey(e.source, e.target));
    }
    graph.mergeNode(e.source);
    graph.mergeNode(e.target);
    const w = edgeWeight(e, 0.5);
    const c = e.kind === 'cites' ? 1 : 0;
    graph.updateUndirectedEdge(e.source, e.target, attr => ({
      w: Math.max(attr.w ?? 0, w),
      c: Math.max(attr.c ?? 0, c)
    }));
  }
  graph.forEachNode(u => {
    graph
      .mapNeighbors(u, v => ({
        key: edgePairKey(u, v),
        other: v,
        ...graph.getEdgeAttributes(u, v)
      }))
      .sort((a, b) => b.w - a.w || b.c - a.c || a.other.localeCompare(b.other))
      .slice(0, 2)
      .forEach(item => keep.add(item.key));
  });
  return keep;
}

export function computeClusterHulls(
  placed: readonly PositionedGraphNode[],
  clusters: readonly CitationCluster[],
  viewW = 760,
  viewH = 480
): ClusterHull[] {
  const byId = new Map(placed.map(n => [n.id, n]));
  const hulls: ClusterHull[] = [];
  for (const c of clusters) {
    const pts = c.nodeIds
      .map(id => byId.get(id))
      .filter((n): n is PositionedGraphNode => Boolean(n));
    if (pts.length < 2) {
      continue;
    }
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const rx = clamp(
      Math.max(...pts.map(p => Math.abs(p.x - cx) + p.radius)) + 24,
      42,
      viewW * 0.44
    );
    const ry = clamp(
      Math.max(...pts.map(p => Math.abs(p.y - cy) + p.radius)) + 22,
      34,
      viewH * 0.44
    );
    hulls.push({
      clusterId: c.id,
      label: c.label,
      colorIndex: c.colorIndex,
      cx: Number(cx.toFixed(1)),
      cy: Number(cy.toFixed(1)),
      rx: Number(rx.toFixed(1)),
      ry: Number(ry.toFixed(1)),
      labelX: Number(clamp(cx, 62, viewW - 62).toFixed(1)),
      labelY: Number(clamp(cy - ry + 14, 15, viewH - 10).toFixed(1))
    });
  }
  for (let i = 1; i < hulls.length; i++) {
    for (let j = 0; j < i; j++) {
      if (
        Math.abs(hulls[i].labelX - hulls[j].labelX) < 92 &&
        Math.abs(hulls[i].labelY - hulls[j].labelY) < 16
      ) {
        hulls[i].labelY = Number(clamp(hulls[i].cy + hulls[i].ry - 6, 15, viewH - 10).toFixed(1));
      }
    }
  }
  return hulls;
}
