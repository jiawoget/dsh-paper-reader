import { detectCitationClusters, edgePairKey, type CitationCluster } from './graph-clusters.js';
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
    if (!unique.has(p.id) || (p.citationCount ?? 0) > (unique.get(p.id)!.citationCount ?? 0)) {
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

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const safeCite = (v?: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
const nodeRankCmp = (a: GraphNode, b: GraphNode): number =>
  Number(Boolean(b.isSeed)) - Number(Boolean(a.isSeed)) ||
  (b.coCitations ?? 0) - (a.coCitations ?? 0) ||
  (b.citationCount ?? 0) - (a.citationCount ?? 0) ||
  (a.year ?? 9999) - (b.year ?? 9999) ||
  a.id.localeCompare(b.id);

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

export function buildCitationGraphEdges(
  nodes: readonly GraphNode[],
  refsByNodeId: ReadonlyMap<string, readonly string[]>,
  relatedByNodeId: ReadonlyMap<string, readonly string[]>,
  seedFallbackEdges: readonly GraphEdge[] = []
): GraphEdge[] {
  if (!nodes.length) {
    return [];
  }
  const orderedNodes = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const oaToNodeId = new Map<string, string>();
  const nodeById = new Map<string, GraphNode>();
  const seedIds = new Set<string>();
  const refSets = new Map<string, Set<string>>();
  const relSets = new Map<string, Set<string>>();
  for (const n of orderedNodes) {
    nodeById.set(n.id, n);
    if (n.isSeed) {
      seedIds.add(n.id);
    }
    oaToNodeId.set(n.id, n.id);
    if (n.openAlexId) {
      oaToNodeId.set(n.openAlexId, n.id);
    }
    const refs = refsByNodeId.get(n.id);
    const rels = relatedByNodeId.get(n.id);
    if (refs?.length) {
      refSets.set(n.id, new Set(refs));
    }
    if (rels?.length) {
      relSets.set(n.id, new Set(rels));
    }
  }
  const edges: GraphEdge[] = [];
  const citesKeys = new Set<string>();
  const directPairs = new Set<string>();
  const coCites = new Map<string, string[]>();
  for (const u of orderedNodes) {
    const refs = refSets.get(u.id);
    if (!refs) {
      continue;
    }
    const inMap: string[] = [];
    for (const refId of [...refs].sort()) {
      const vId = oaToNodeId.get(refId);
      if (!vId || vId === u.id) {
        continue;
      }
      const ck = `${u.id}->${vId}`;
      if (!citesKeys.has(ck)) {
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
    }
    inMap.sort();
    for (let i = 0; i < inMap.length; i++) {
      for (let j = i + 1; j < inMap.length; j++) {
        const pk = edgePairKey(inMap[i], inMap[j]);
        (coCites.get(pk) ?? (coCites.set(pk, []), coCites.get(pk)!)).push(u.id);
      }
    }
  }
  const simCandidates: GraphEdge[] = [];
  for (let i = 0; i < orderedNodes.length; i++) {
    for (let j = i + 1; j < orderedNodes.length; j++) {
      const u = orderedNodes[i];
      const v = orderedNodes[j];
      const pk = edgePairKey(u.id, v.id);
      if (directPairs.has(pk)) {
        continue;
      }
      const ru = refSets.get(u.id);
      const rv = refSets.get(v.id);
      const sharedRefs: string[] = [];
      if (ru && rv) {
        const [small, big] = ru.size <= rv.size ? [ru, rv] : [rv, ru];
        for (const r of small) {
          if (big.has(r)) {
            sharedRefs.push(r);
          }
        }
        sharedRefs.sort();
      }
      const shared = sharedRefs.length;
      const bc = shared > 0 && ru && rv ? shared / Math.sqrt(ru.size * rv.size) : 0;
      const coCiters = coCites.get(pk) ?? [];
      const co = coCiters.length;
      const hasRel = (a: GraphNode, b: GraphNode) =>
        Boolean(
          relSets.get(a.id)?.has(b.id) || (b.openAlexId && relSets.get(a.id)?.has(b.openAlexId))
        );
      const oaRel = hasRel(u, v) || hasRel(v, u);
      if (shared < 2 && co < 2 && !oaRel) {
        continue;
      }
      const coScore = co >= 2 ? Math.min(0.45, co * 0.12) : 0;
      const w = Number(clamp(bc + coScore + (oaRel ? 0.2 : 0), 0.15, 0.95).toFixed(3));
      const base = {
        source: u.id,
        target: v.id,
        kind: 'related' as const,
        weight: w,
        direction: 'undirected' as const,
        provider: 'openalex' as const
      };
      if (co >= 2 && (shared < 2 || coScore >= bc)) {
        simCandidates.push({
          ...base,
          relationType: 'co_citation',
          sharedCount: co,
          sharedPapers: coCiters.slice(0, 12),
          reason: `Co-cited by ${co} papers`
        });
      } else if (shared >= 2) {
        simCandidates.push({
          ...base,
          relationType: 'bib_coupling',
          sharedCount: shared,
          sharedPapers: sharedRefs.slice(0, 12),
          reason: `${shared} shared references`
        });
      } else {
        const relSeeds = [u, v]
          .filter(n => n.isSeed && hasRel(n, n === u ? v : u))
          .map(n => n.id)
          .sort();
        simCandidates.push({
          ...base,
          relationType: 'external_rec',
          ...(relSeeds.length ? { seedIds: relSeeds } : {}),
          reason: 'OpenAlex related works'
        });
      }
    }
  }
  simCandidates.sort(
    (a, b) =>
      (b.weight ?? 0) - (a.weight ?? 0) ||
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target)
  );
  const simCap = Math.ceil(orderedNodes.length * 2.5);
  const simDeg = new Map<string, number>();
  let simCount = 0;
  for (const c of simCandidates) {
    if (simCount >= simCap) {
      break;
    }
    if ((simDeg.get(c.source) ?? 0) >= 3 || (simDeg.get(c.target) ?? 0) >= 3) {
      continue;
    }
    edges.push(c);
    simDeg.set(c.source, (simDeg.get(c.source) ?? 0) + 1);
    simDeg.set(c.target, (simDeg.get(c.target) ?? 0) + 1);
    simCount++;
  }
  const deg = new Map<string, number>();
  const seen = new Set<string>();
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
    seen.add(`${e.source}->${e.target}:${e.kind}`);
  }
  const orderedFallbacks = [...seedFallbackEdges].sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.target.localeCompare(b.target) ||
      a.kind.localeCompare(b.kind) ||
      (a.relationType ?? '').localeCompare(b.relationType ?? '')
  );
  for (const e of orderedFallbacks) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target) || e.source === e.target) {
      continue;
    }
    const orphanSrc = !seedIds.has(e.source) && (deg.get(e.source) ?? 0) === 0;
    const orphanTgt = !seedIds.has(e.target) && (deg.get(e.target) ?? 0) === 0;
    const key = `${e.source}->${e.target}:${e.kind}`;
    if ((!orphanSrc && !orphanTgt) || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const relationType =
      e.relationType ?? (e.kind === 'cites' ? 'direct_citation' : 'external_rec');
    const direction =
      e.direction ?? (relationType === 'direct_citation' ? 'source_cites_target' : 'undirected');
    const provider = e.provider ?? nodeById.get(e.source)?.source ?? 'openalex';
    const sortedSeedIds = e.seedIds?.length ? [...new Set(e.seedIds)].sort() : undefined;
    const sortedShared = e.sharedPapers?.length ? [...new Set(e.sharedPapers)].sort() : undefined;
    const reason =
      e.reason ??
      (relationType === 'direct_citation'
        ? 'Direct citation'
        : provider === 's2'
          ? 'Semantic Scholar similar recommendations'
          : 'OpenAlex related works');
    edges.push({
      ...e,
      weight: e.weight ?? (e.kind === 'cites' ? 1 : 0.4),
      relationType,
      direction,
      provider,
      reason,
      ...(sortedSeedIds ? { seedIds: sortedSeedIds } : {}),
      ...(sortedShared ? { sharedPapers: sortedShared } : {})
    });
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
  }
  return edges;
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
  const minX = padX;
  const maxX = Math.max(minX + 1, safeW - padX);
  const minY = padY;
  const maxY = Math.max(minY + 1, safeH - padY);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const scale = Math.min(
    1,
    Math.max(5, Math.min(14, Math.sqrt((spanX * spanY) / (nodes.length * 14)))) / 14
  );
  const gap = Math.max(2, Math.round(4 * scale));
  const logs = nodes.map(n => Math.log10(safeCite(n.citationCount) + 1));
  const loLog = Math.min(...logs);
  const hiLog = Math.max(...logs);
  const logSpan = hiLog - loLog;
  const clusters =
    mode === 'network' ? (precomputedClusters ?? detectCitationClusters(nodes, edges)) : [];
  const nodeCluster = new Map<string, string>();
  for (const c of clusters) {
    for (const id of c.nodeIds) {
      nodeCluster.set(id, c.id);
    }
  }
  const clusterCenter = new Map<string, { x: number; y: number }>();
  if (clusters.length >= 2) {
    clusters.forEach((c, idx) => {
      const a = (idx / clusters.length) * Math.PI * 2 - Math.PI / 2;
      clusterCenter.set(c.id, {
        x: cx + Math.cos(a) * spanX * 0.3,
        y: cy + Math.sin(a) * spanY * 0.28
      });
    });
  }
  const items = nodes.map((n, idx) => {
    const absU = clamp(logs[idx] / 4.5, 0, 1);
    const relU = logSpan > 0.05 ? (logs[idx] - loLog) / logSpan : absU;
    const u = 0.68 * relU + 0.32 * absU;
    const baseR = n.isSeed ? 13 + u * 5 : 6 + u * 11;
    const cid = nodeCluster.get(n.id);
    return {
      node: n,
      x: cx,
      y: cy,
      tx: cx,
      ty: cy,
      r: Math.max(5, Math.min(18, Math.round(baseR * scale))),
      cid,
      anchor: cid ? clusterCenter.get(cid) : undefined
    };
  });
  const idIndex = new Map(items.map((item, idx) => [item.node.id, idx]));

  if (mode === 'timeline') {
    const years = items
      .map(i => i.node.year)
      .filter((y): y is number => typeof y === 'number' && Number.isFinite(y))
      .sort((a, b) => a - b);
    const medY = years[Math.floor(years.length / 2)] ?? 2020;
    const loY = years[0] ?? medY - 1;
    const hiY = years.at(-1) ?? medY + 1;
    const { maxLog } = timelineCitationScale(nodes);
    items.forEach((item, idx) => {
      const yVal =
        typeof item.node.year === 'number' && Number.isFinite(item.node.year)
          ? item.node.year
          : medY;
      item.tx =
        hiY === loY
          ? minX + ((idx + 0.5) / items.length) * spanX
          : minX + ((yVal - loY) / Math.max(1, hiY - loY)) * spanX;
      item.x = clamp(item.tx + ((idx % 5) - 2) * 0.6, minX, maxX);
      const logC = Math.log10(safeCite(item.node.citationCount) + 1);
      item.y = item.ty = clamp(minY + (1 - logC / maxLog) * spanY, minY, maxY);
    });
  } else {
    const order = items
      .map((_, idx) => idx)
      .sort((ai, bi) => nodeRankCmp(items[ai].node, items[bi].node));
    const seeds = order.filter(i => items[i].node.isSeed);
    const others = order.filter(i => !items[i].node.isSeed);
    const innerR = Math.min(spanX, spanY) * 0.12;
    seeds.forEach((idx, rank) => {
      const a = (rank / Math.max(1, seeds.length)) * Math.PI * 2 - Math.PI / 2;
      const anc = items[idx].anchor;
      items[idx].x =
        seeds.length === 1 ? (anc ? cx + (anc.x - cx) * 0.16 : cx) : cx + Math.cos(a) * innerR;
      items[idx].y =
        seeds.length === 1 ? (anc ? cy + (anc.y - cy) * 0.16 : cy) : cy + Math.sin(a) * innerR;
    });
    if (clusters.length >= 2) {
      const rankByCluster = new Map<string, number>();
      const localR = Math.min(spanX, spanY) * 0.18;
      for (const idx of others) {
        const cid = items[idx].cid ?? 'c0';
        const rank = rankByCluster.get(cid) ?? 0;
        rankByCluster.set(cid, rank + 1);
        const anc = items[idx].anchor ?? { x: cx, y: cy };
        const frac = Math.sqrt(
          (rank + 1) / Math.max(2, (clusters.find(c => c.id === cid)?.count ?? 2) + 1)
        );
        const a = rank * 2.399963229728653;
        items[idx].x = clamp(anc.x + Math.cos(a) * localR * frac, minX, maxX);
        items[idx].y = clamp(anc.y + Math.sin(a) * localR * frac, minY, maxY);
      }
    } else {
      others.forEach((idx, rank) => {
        const frac = Math.sqrt((rank + 1) / (others.length + 1));
        const a = rank * 2.399963229728653;
        items[idx].x = clamp(cx + Math.cos(a) * (spanX * 0.48 * frac), minX, maxX);
        items[idx].y = clamp(cy + Math.sin(a) * (spanY * 0.46 * frac), minY, maxY);
      });
    }
  }

  const edgeSpecs = edges
    .map(
      e =>
        [
          idIndex.get(e.source),
          idIndex.get(e.target),
          clamp(
            typeof e.weight === 'number' && Number.isFinite(e.weight)
              ? e.weight
              : e.kind === 'cites'
                ? 1
                : 0.6,
            0.15,
            1
          )
        ] as const
    )
    .filter(
      (p): p is readonly [number, number, number] =>
        p[0] !== undefined && p[1] !== undefined && p[0] !== p[1]
    );
  const cell = Math.sqrt((spanX * spanY) / Math.max(1, items.length));
  const idealEdge = Math.hypot(spanX, spanY) * 0.34;
  const sepX = Math.min(82, Math.max(32, cell * 1.05));
  const sepY = Math.min(44, Math.max(20, cell * 0.56));
  const maxDriftY = Math.min(14, Math.max(8, spanY * 0.045));
  const clustered = mode === 'network' && clusters.length >= 2;
  for (let step = 0, total = mode === 'network' ? 110 : 100; step < total; step++) {
    if (mode === 'network' && step < 52) {
      for (const [ai, bi, w] of edgeSpecs) {
        const a = items[ai];
        const b = items[bi];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const same = clustered && a.cid !== undefined && a.cid === b.cid;
        const targetDist = clustered
          ? idealEdge * (same ? 0.48 - 0.14 * w : 1.08)
          : idealEdge * (1.2 - 0.4 * w);
        const pull =
          ((dist - targetDist) / dist) *
          (clustered ? (same ? 0.015 + 0.012 * w : 0.003 + 0.003 * w) : 0.005 + 0.008 * w);
        a.x += dx * pull;
        a.y += dy * pull;
        b.x -= dx * pull;
        b.y -= dy * pull;
      }
      if (clustered) {
        for (const item of items) {
          if (item.node.isSeed || !item.anchor) {
            continue;
          }
          item.x += (item.anchor.x - item.x) * 0.032;
          item.y += (item.anchor.y - item.y) * 0.032;
        }
      }
    } else if (mode === 'timeline') {
      const xPull = step < 35 ? 0.08 : 0;
      const yPull = step < 55 ? 0.35 : 0;
      for (const item of items) {
        item.x += (item.tx - item.x) * xPull;
        item.y += (item.ty - item.y) * yPull;
      }
    }
    const labelPass = mode === 'network' && step < 72;
    const repelPass = mode === 'network' && step < 58;
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let dist = Math.hypot(dx, dy);
        if (dist < 0.001) {
          const ang = ((i * 31 + j * 17) % 360) * (Math.PI / 180);
          dx = Math.cos(ang);
          dy = Math.sin(ang);
          dist = 1;
        }
        const minDist = a.r + b.r + gap;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52;
          const ux = dx / dist;
          const uy = dy / dist;
          const hx =
            mode === 'timeline'
              ? Math.abs(dx) < 0.5
                ? (i + j) % 2
                  ? 0.7
                  : -0.7
                : Math.sign(dx) * Math.max(Math.abs(ux), 0.55)
              : ux;
          const yw = mode === 'timeline' ? 0.12 : 1;
          a.x -= hx * push;
          a.y -= uy * push * yw;
          b.x += hx * push;
          b.y += uy * push * yw;
        } else {
          if (repelPass && dist < idealEdge * 1.1) {
            const diffCluster = clustered && a.cid !== b.cid;
            const mult = diffCluster ? 0.28 : 0.14;
            const rf = Math.min(diffCluster ? 5.5 : 3.5, (cell * cell * mult) / (dist * dist + 60));
            const ux = dx / dist;
            const uy = dy / dist;
            a.x -= ux * rf;
            a.y -= uy * rf;
            b.x += ux * rf;
            b.y += uy * rf;
          }
          if (labelPass) {
            const nd = Math.hypot(dx / sepX, dy / sepY);
            if (nd < 1) {
              const f = (1 - nd) * 0.2;
              a.x -= dx * f;
              a.y -= dy * f;
              b.x += dx * f;
              b.y += dy * f;
            }
          }
        }
      }
    }
    for (const item of items) {
      item.x = clamp(Number.isFinite(item.x) ? item.x : cx, minX, maxX);
      const yLo = mode === 'timeline' ? Math.max(minY, item.ty - maxDriftY) : minY;
      const yHi = mode === 'timeline' ? Math.min(maxY, item.ty + maxDriftY) : maxY;
      item.y = clamp(Number.isFinite(item.y) ? item.y : cy, yLo, yHi);
    }
  }
  return items.map(({ node, x, y, r, cid }) => ({
    ...node,
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    radius: r,
    ...(cid ? { clusterId: cid } : {})
  }));
}
