import { scaleLinear, scaleLog } from 'd3-scale';
import {
  computeClusterHulls,
  computeShortestPathToSeed,
  detectCitationClusters,
  edgePairKey,
  selectBackboneEdges,
  type ClusterHull
} from '../../shared/graph-clusters.js';
import { computeCitationMapLayout, timelineCitationScale } from '../../shared/graph-layout.js';
import type { GraphEdge, GraphNode, PositionedGraphNode } from '../../shared/types.js';
import { readerLabel as t } from '../ui.js';
import {
  authorSurname,
  clipText,
  graphEdgeKey,
  type AuthorLabelMode,
  type GraphViewMode
} from './citation-edge-list.js';
import { researchText } from './labels.js';

export const VIEW_W = 760;
export const VIEW_H = 480;
export const cx = (...v: (string | false | null | undefined)[]): string =>
  v.filter(Boolean).join(' ');

type Box = readonly [number, number, number, number];
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const ov = (a: Box, b: Box): boolean => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const textW = (s: string, min = 44): number =>
  Math.max(
    min,
    [...s].reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 11.5 : 7), 10)
  );
const fmtTick = (n: number): string => {
  if (n >= 1_000_000) {
    return `${n / 1_000_000}M`;
  }
  return n >= 1000 ? `${n / 1000}k` : String(n);
};

export const nodeCaption = (node: GraphNode, m: AuthorLabelMode): string => {
  const who =
    m === 'last' ? node.lastAuthor || node.firstAuthor : node.firstAuthor || node.lastAuthor;
  const name = clipText(authorSurname(who) || node.title.split(/\s+/)[0] || '', 12);
  return node.year ? `${name} ${node.year}` : name;
};
export const nodeAria = (node: GraphNode, m: AuthorLabelMode): string =>
  `${node.title} (${nodeCaption(node, m)}) — ${node.inLibrary ? researchText.inLibraryNode() : t('New discovery', '外部新发现')}`;

export function labelAnchor(n: PositionedGraphNode): {
  anchor: 'start' | 'middle' | 'end';
  lx: number;
} {
  if (n.x < 80) {
    return { anchor: 'start', lx: Math.max(6 - n.x, -n.radius) };
  }
  if (n.x > VIEW_W - 80) {
    return { anchor: 'end', lx: Math.min(VIEW_W - 6 - n.x, n.radius) };
  }
  return { anchor: 'middle', lx: 0 };
}

function buildPlacedEdges(
  placed: readonly PositionedGraphNode[],
  edges: readonly GraphEdge[],
  nodes: readonly GraphNode[]
) {
  const byId = new Map(placed.map(n => [n.id, n]));
  const backbone = selectBackboneEdges(nodes, edges);
  return edges.flatMap(edge => {
    const [a, b] = [byId.get(edge.source), byId.get(edge.target)];
    if (!a || !b) {
      return [];
    }
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const dist = Math.hypot(dx, dy) || 1;
    const trim = dist > a.radius + b.radius + 6;
    const sOff = trim ? a.radius + 1 : 0;
    const eOff = trim ? b.radius + (edge.kind === 'cites' ? 4 : 2) : 0;
    const pairKey = edgePairKey(edge.source, edge.target);
    const hasW =
      edge.kind !== 'cites' && typeof edge.weight === 'number' && Number.isFinite(edge.weight);
    const pos = {
      x1: (a.x + (dx / dist) * sOff).toFixed(1),
      y1: (a.y + (dy / dist) * sOff).toFixed(1),
      x2: (b.x - (dx / dist) * eOff).toFixed(1),
      y2: (b.y - (dy / dist) * eOff).toFixed(1)
    };
    const rel = edge.relationType ?? (edge.kind === 'cites' ? 'direct_citation' : 'external_rec');
    const strokeWidth = hasW ? (0.9 + clamp(edge.weight!, 0, 1) * 1.1).toFixed(2) : undefined;
    return [
      {
        key: graphEdgeKey(edge),
        pairKey,
        edge,
        pos,
        rel,
        backbone: backbone.has(pairKey),
        strokeWidth
      }
    ];
  });
}
export type PlacedEdge = ReturnType<typeof buildPlacedEdges>[number];

function computeAxes(placed: readonly PositionedGraphNode[], years: readonly number[]) {
  const plotH = VIEW_H - 34;
  const padX = Math.min(72, Math.max(48, VIEW_W * 0.09));
  const minY = Math.min(44, Math.max(24, plotH * 0.08));
  const { maxLog, ticks } = timelineCitationScale(placed);
  const yScale = scaleLog()
    .base(10)
    .domain([1, 10 ** maxLog])
    .range([Math.max(minY + 1, plotH - minY), minY]);
  const [loY, hiY] = [years[0] ?? 2018, years.at(-1) ?? years[0] ?? 2018];
  const xRange: [number, number] = hiY === loY ? [VIEW_W / 2, VIEW_W / 2] : [padX, VIEW_W - padX];
  const xScale = scaleLinear().domain([loY, hiY]).range(xRange);
  const span = Math.max(1, hiY - loY);
  const count = Math.min(6, span + 1);
  let xYears: number[] = [];
  if (years.length) {
    const step = (i: number) => Math.round(loY + (i * span) / Math.max(1, count - 1));
    xYears = hiY === loY ? [loY] : [...new Set(Array.from({ length: count }, (_, i) => step(i)))];
  }
  return {
    plotH,
    padX,
    xEnd: VIEW_W - padX,
    lblX: (padX - 8).toFixed(1),
    minY,
    yTicks: ticks.map(tick => {
      const y = yScale(tick + 1);
      return { tick, y: y.toFixed(1), ly: (y + 3.5).toFixed(1), label: fmtTick(tick) };
    }),
    xTicks: xYears.map(yr => ({ yr: String(yr), x: xScale(yr).toFixed(1) }))
  };
}

export function buildGraphScene(nodes: GraphNode[], edges: GraphEdge[], mode: GraphViewMode) {
  const plotH = mode === 'timeline' ? VIEW_H - 34 : VIEW_H;
  const clusters = mode === 'network' ? detectCitationClusters(nodes, edges) : [];
  const placed = computeCitationMapLayout(nodes, edges, mode, VIEW_W, plotH, clusters);
  const hulls =
    mode === 'network' && clusters.length >= 2
      ? computeClusterHulls(placed, clusters, VIEW_W, plotH)
      : [];
  const years = placed
    .map(n => n.year)
    .filter((y): y is number => typeof y === 'number' && Number.isFinite(y))
    .sort((a, b) => a - b);
  const loY = years[0] ?? 2018;
  const hiY = years.at(-1) ?? Math.max(loY, new Date().getFullYear());
  const recScale = scaleLinear().domain([loY, hiY]).range([0, 1]).clamp(true);
  const recencyOf = (y?: number) => {
    const ok = typeof y === 'number' && Number.isFinite(y) && hiY > loY;
    return String(Math.min(4, Math.floor((ok ? recScale(y) : 0.5) * 5)));
  };
  const axes = mode === 'timeline' && placed.length ? computeAxes(placed, years) : null;
  const placedEdges = buildPlacedEdges(placed, edges, nodes);
  return { clusters, placed, hulls, rawEdges: edges, edges: placedEdges, recencyOf, axes };
}

export function declutterLabels(
  placed: readonly PositionedGraphNode[],
  hulls: readonly ClusterHull[],
  m: AuthorLabelMode
) {
  const boxes: Box[] = [];
  const mutedIds = new Set<string>();
  const haloPos = new Map<string, { x: number; y: number }>();
  const boxOf = (cx0: number, ly: number, w: number): Box => [cx0, ly - 12, cx0 + w, ly + 4];
  const nodeBox = (n: PositionedGraphNode): Box => {
    const { anchor, lx } = labelAnchor(n);
    const [w, ly] = [textW(nodeCaption(n, m), 44), n.y + n.radius + 14];
    return boxOf(n.x + lx - { start: 0, middle: w / 2, end: w }[anchor], ly, w);
  };
  const circles = placed.map(n => {
    const r = n.radius + 2;
    return { id: n.id, box: [n.x - r, n.y - r, n.x + r, n.y + r] as Box };
  });
  const score = (n: PositionedGraphNode) =>
    (n.isSeed ? 1e9 : 0) + (n.inLibrary ? 1e6 : 0) + (n.citationCount ?? 0);
  const ordered = [...placed].sort((a, b) => score(b) - score(a));
  ordered.filter(n => n.isSeed).forEach(n => boxes.push(nodeBox(n)));
  for (const h of hulls) {
    const w = textW(h.label, 52);
    const lx = clamp(h.labelX, w / 2 + 6, VIEW_W - w / 2 - 6);
    const ys = [h.labelY, h.labelY - 18, h.labelY + 18, h.cy + h.ry - 6, h.cy - h.ry + 14];
    const cands = ys.map(y => clamp(y, 15, VIEW_H - 10));
    const ly = cands.find(y => !boxes.some(b => ov(boxOf(lx - w / 2, y, w), b))) ?? cands[0];
    haloPos.set(h.clusterId, { x: lx, y: ly });
    boxes.push(boxOf(lx - w / 2, ly, w));
  }
  for (const n of ordered) {
    if (!n.isSeed) {
      const box = nodeBox(n);
      if (boxes.some(b => ov(box, b)) || circles.some(c => c.id !== n.id && ov(box, c.box))) {
        mutedIds.add(n.id);
      } else {
        boxes.push(box);
      }
    }
  }
  return { mutedIds, haloPos };
}

export function computeVisual(
  placed: readonly PositionedGraphNode[],
  rawEdges: readonly GraphEdge[],
  edges: readonly PlacedEdge[],
  st: {
    hoveredId: string | null;
    selectedId: string | null;
    hoveredEdgeKey: string | null;
    selectedEdgeKey: string | null;
  }
) {
  const byId = new Map(placed.map(n => [n.id, n]));
  const activeEdgeKey = st.hoveredId ? null : (st.hoveredEdgeKey ?? st.selectedEdgeKey);
  const activeEdge = activeEdgeKey ? edges.find(e => e.key === activeEdgeKey) : undefined;
  const edgeEnds = activeEdge ? new Set([activeEdge.edge.source, activeEdge.edge.target]) : null;
  const activeId = activeEdge ? null : (st.hoveredId ?? st.selectedId);
  const neighbors = new Set<string>();
  if (activeId) {
    edges.forEach(({ edge }) => {
      if (edge.source === activeId) {
        neighbors.add(edge.target);
      } else if (edge.target === activeId) {
        neighbors.add(edge.source);
      }
    });
  }
  const path = activeId
    ? computeShortestPathToSeed(placed, rawEdges, activeId)
    : { nodeIds: new Set<string>(), edgeKeys: new Set<string>() };
  let activeClusters: Set<string> | null = null;
  if (activeEdge) {
    const ids = [activeEdge.edge.source, activeEdge.edge.target].map(id => byId.get(id)?.clusterId);
    activeClusters = new Set(ids.filter((c): c is string => Boolean(c)));
  } else if (activeId) {
    const cid = byId.get(activeId)?.clusterId;
    activeClusters = cid ? new Set([cid]) : new Set();
  }
  const focused = Boolean(activeEdge || activeId);
  return { byId, activeEdge, edgeEnds, activeId, focused, neighbors, path, activeClusters };
}
export type VisualState = ReturnType<typeof computeVisual>;

export function edgeVisual(
  e: PlacedEdge,
  vis: VisualState,
  cf: string | null,
  selEdge: string | null
) {
  const hit = vis.activeEdge
    ? e.key === vis.activeEdge.key
    : Boolean(vis.activeId && (e.edge.source === vis.activeId || e.edge.target === vis.activeId));
  const onPath = !vis.activeEdge && vis.path.nodeIds.size > 1 && vis.path.edgeKeys.has(e.pairKey);
  const same =
    !cf ||
    (vis.byId.get(e.edge.source)?.clusterId === cf &&
      vis.byId.get(e.edge.target)?.clusterId === cf);
  const dim = vis.focused ? !(hit || onPath) : Boolean(cf && !same);
  let markerEnd: string | undefined;
  if (e.edge.kind === 'cites') {
    markerEnd = hit || onPath ? 'url(#cm-arrow-hi)' : 'url(#cm-arrow)';
  }
  return {
    cls: cx(
      'cm-edge',
      hit && 'is-highlighted',
      e.key === selEdge && 'is-edge-selected',
      onPath && 'is-seed-path',
      dim && 'is-dimmed'
    ),
    markerEnd
  };
}

export function nodeClass(
  item: PositionedGraphNode,
  vis: VisualState,
  cf: string | null,
  selId: string | null
) {
  const isSelf = vis.edgeEnds ? vis.edgeEnds.has(item.id) : item.id === vis.activeId;
  const isNbr = Boolean(!vis.edgeEnds && vis.activeId && !isSelf && vis.neighbors.has(item.id));
  const onPath = !vis.edgeEnds && vis.path.nodeIds.size > 1 && vis.path.nodeIds.has(item.id);
  const dim = vis.focused ? !(isSelf || isNbr || onPath) : Boolean(cf && item.clusterId !== cf);
  return cx(
    'cm-node cursor-pointer outline-none',
    item.isSeed && 'is-seed',
    isSelf && 'is-highlighted',
    isNbr && 'is-neighbor',
    onPath && 'is-seed-path',
    item.id === selId && 'is-selected',
    dim && 'is-dimmed'
  );
}
