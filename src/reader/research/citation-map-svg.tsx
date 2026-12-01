import { select } from 'd3-selection';
import { zoom, zoomIdentity } from 'd3-zoom';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { readerLabel as t } from '../ui.js';
import {
  buildGraphScene,
  computeVisual,
  cx,
  declutterLabels,
  edgeVisual,
  labelAnchor,
  nodeAria,
  nodeCaption,
  nodeClass,
  VIEW_H,
  VIEW_W
} from './citation-map-layout.js';
import type { CitationMapStore } from './citation-map-state.js';
import { researchText } from './labels.js';

export interface ZoomControls {
  zoomIn: () => void;
  zoomOut: () => void;
  fitView: () => void;
}

const AX_LBL = 'fill-muted text-[11px] tabular-nums';
const SVG_LBL =
  'text-[11px] [paint-order:stroke] stroke-paper stroke-[3px] [stroke-linejoin:round]';
const MK = {
  viewBox: '0 0 8 8',
  refX: 7,
  refY: 4,
  markerWidth: 6,
  markerHeight: 6,
  orient: 'auto'
};
const LEGEND_DOTS = {
  seed: 'is-seed bg-[var(--cm-yr-4)] shadow-[0_0_0_1.5px_var(--paper),0_0_0_3px_var(--purple)]',
  lib: 'is-lib bg-[var(--cm-yr-3)] shadow-[0_0_0_1.5px_var(--paper),0_0_0_3px_var(--cm-lib)]',
  old: 'is-old bg-[var(--cm-yr-0)] shadow-[inset_0_0_0_1px_var(--border-strong)]'
};
const LEGEND = [
  [researchText.seedNode, [LEGEND_DOTS.seed]],
  [researchText.inLibraryNode, [LEGEND_DOTS.lib]],
  [researchText.yearRampLabel, [LEGEND_DOTS.old, 'is-disc bg-[var(--cm-yr-4)]']],
  [researchText.pathFocusLabel, ['is-accent bg-purple']]
] as const;

export function CitationMapSvg({
  store,
  zoomRef
}: {
  store: CitationMapStore;
  zoomRef: { current: ZoomControls | null };
}) {
  const s = store.ui.value;
  const step = store.currentStep();
  const svgRef = useRef<SVGSVGElement>(null);
  const vpRef = useRef<SVGGElement>(null);

  const scene = useMemo(
    () => buildGraphScene(step?.result.nodes ?? [], step?.result.edges ?? [], s.mode),
    [s.graphVersion, s.mode]
  );
  useLayoutEffect(() => {
    store.clusters.value = scene.clusters;
  }, [scene.clusters, store]);
  const { mutedIds, haloPos } = useMemo(
    () => declutterLabels(scene.placed, scene.hulls, s.authorMode),
    [scene.placed, scene.hulls, s.authorMode]
  );

  useEffect(() => {
    const [svg, vp] = [svgRef.current, vpRef.current];
    if (!svg || !vp) {
      return;
    }
    svg.dataset.zoom = '1.00';
    const sel = select(svg);
    const [px, py] = [VIEW_W * 0.55, VIEW_H * 0.55];
    const behavior = zoom<SVGSVGElement, unknown>()
      .clickDistance(5)
      .scaleExtent([0.5, 3.5])
      .translateExtent([
        [-px, -py],
        [VIEW_W + px, VIEW_H + py]
      ])
      .on('start', ev => {
        if (ev.sourceEvent?.type === 'mousedown' || ev.sourceEvent?.type === 'touchstart') {
          svg.classList.add('is-panning');
        }
      })
      .on('zoom', ev => {
        vp.setAttribute('transform', ev.transform.toString());
        svg.dataset.zoom = ev.transform.k.toFixed(2);
      })
      .on('end', () => svg.classList.remove('is-panning'));
    sel.call(behavior);
    zoomRef.current = {
      zoomIn: () => sel.call(behavior.scaleBy, 1.25),
      zoomOut: () => sel.call(behavior.scaleBy, 0.8),
      fitView: () => sel.call(behavior.transform, zoomIdentity)
    };
    return () => {
      sel.on('.zoom', null);
      zoomRef.current = null;
    };
  }, [zoomRef]);
  useEffect(() => zoomRef.current?.fitView(), [s.graphVersion, s.mode, zoomRef]);

  const liveById = new Map((step?.result.nodes ?? []).map(n => [n.id, n]));
  const selEdge = s.edgesOpen ? s.selectedEdgeKey : null;
  const vis = useMemo(
    () =>
      computeVisual(scene.placed, scene.rawEdges, scene.edges, { ...s, selectedEdgeKey: selEdge }),
    [scene, s.hoveredId, s.selectedId, s.hoveredEdgeKey, selEdge]
  );
  const activate = (id: string) =>
    s.edgesOpen
      ? store.patch({ edgeNodeFilterId: s.edgeNodeFilterId === id ? null : id })
      : store.selectNode(id);
  const openEdge = (key: string) =>
    store.patch({
      edgesOpen: true,
      selectedId: null,
      selectedEdgeKey: key,
      edgeNodeFilterId: null,
      edgeRelFilter: 'all',
      focusEdgeSeq: store.ui.value.focusEdgeSeq + 1
    });
  const ax = scene.axes;

  return (
    <div class="cm-svg-wrap flex-1 min-h-0 relative flex flex-col bg-paper">
      <svg
        ref={svgRef}
        class="cm-svg w-full h-full block flex-1 min-h-[220px] cursor-grab touch-none"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={t('Citation map graph', '引文脉络图谱')}
      >
        <defs>
          <marker id="cm-arrow" {...MK}>
            <path class="cm-arrow-path fill-border-strong" d="M1 1.5L7 4L1 6.5z" />
          </marker>
          <marker id="cm-arrow-hi" {...MK}>
            <path class="cm-arrow-path is-hi fill-purple" d="M1 1.5L7 4L1 6.5z" />
          </marker>
        </defs>
        <g ref={vpRef} class="cm-viewport">
          <g class="cm-halos">
            {scene.hulls.map(h => {
              const pos = haloPos.get(h.clusterId) ?? { x: h.labelX, y: h.labelY };
              const dim = vis.activeClusters
                ? !vis.activeClusters.has(h.clusterId)
                : Boolean(s.clusterFilter && s.clusterFilter !== h.clusterId);
              const cls = cx(
                'cm-halo pointer-events-none',
                s.clusterFilter === h.clusterId && 'is-active',
                dim && 'is-dimmed opacity-[0.16]'
              );
              return (
                <g
                  key={h.clusterId}
                  class={cls}
                  data-cluster-id={h.clusterId}
                  data-color={h.colorIndex}
                >
                  <ellipse class="cm-halo-bg" cx={h.cx} cy={h.cy} rx={h.rx} ry={h.ry} />
                  <text
                    class={`cm-halo-label font-semibold ${SVG_LBL}`}
                    x={pos.x.toFixed(1)}
                    y={pos.y.toFixed(1)}
                    text-anchor="middle"
                  >
                    {h.label}
                  </text>
                </g>
              );
            })}
          </g>
          <g class="cm-axis">
            {ax && (
              <>
                <text
                  class={`cm-axis-title font-semibold ${AX_LBL}`}
                  x={ax.lblX}
                  y="14"
                  text-anchor="end"
                >
                  {t('Citations', '被引数')}
                </text>
                {ax.yTicks.map(({ tick, y, ly, label }) => (
                  <g key={tick}>
                    <line
                      class="cm-axis-grid stroke-line stroke-1 opacity-65"
                      x1={ax.padX}
                      y1={y}
                      x2={ax.xEnd}
                      y2={y}
                    />
                    <text class={`cm-axis-y-label ${AX_LBL}`} x={ax.lblX} y={ly} text-anchor="end">
                      {label}
                    </text>
                  </g>
                ))}
                <line
                  class="cm-axis-line stroke-line stroke-1"
                  x1={ax.padX}
                  y1={ax.plotH - 4}
                  x2={ax.xEnd}
                  y2={ax.plotH - 4}
                />
                {ax.xTicks.map(({ yr, x }) => (
                  <g key={yr}>
                    <line
                      class="cm-axis-tick stroke-line stroke-1"
                      stroke-dasharray="3 4"
                      x1={x}
                      y1={ax.minY}
                      x2={x}
                      y2={ax.plotH - 4}
                    />
                    <text
                      class={`cm-axis-label ${AX_LBL}`}
                      x={x}
                      y={VIEW_H - 12}
                      text-anchor="middle"
                    >
                      {yr}
                    </text>
                  </g>
                ))}
              </>
            )}
          </g>
          <g class="cm-edges">
            {scene.edges.map(e => {
              const { cls, markerEnd } = edgeVisual(e, vis, s.clusterFilter, selEdge);
              return (
                <g key={e.key}>
                  <line
                    class={cls}
                    data-kind={e.edge.kind}
                    data-relation={e.rel}
                    data-edge-key={e.key}
                    data-backbone={e.backbone ? '1' : '0'}
                    {...e.pos}
                    marker-end={markerEnd}
                    stroke-width={e.strokeWidth}
                  />
                  <line
                    class="cm-edge-hit stroke-transparent fill-none cursor-pointer stroke-[12]"
                    data-edge-key={e.key}
                    {...e.pos}
                    onMouseEnter={() => store.patch({ hoveredEdgeKey: e.key })}
                    onMouseLeave={() =>
                      store.ui.value.hoveredEdgeKey === e.key &&
                      store.patch({ hoveredEdgeKey: null })
                    }
                    onClick={ev => {
                      ev.stopPropagation();
                      openEdge(e.key);
                    }}
                  />
                </g>
              );
            })}
          </g>
          <g class="cm-nodes">
            {scene.placed.map(item => {
              const live = liveById.get(item.id) ?? item;
              const { anchor, lx } = labelAnchor(item);
              const enter = () => store.setHover(item.id);
              const leave = () => store.setHover(null, item.id);
              return (
                <g
                  key={item.id}
                  class={nodeClass(item, vis, s.clusterFilter, s.selectedId)}
                  tabIndex={0}
                  role="button"
                  data-node-id={item.id}
                  data-kind={live.inLibrary ? 'library' : 'discovery'}
                  data-recency={scene.recencyOf(item.year)}
                  data-cluster-id={item.clusterId || undefined}
                  data-doc-id={live.inLibrary && live.docId ? live.docId : undefined}
                  transform={`translate(${item.x},${item.y})`}
                  aria-label={nodeAria(live, s.authorMode)}
                  onMouseEnter={enter}
                  onMouseLeave={leave}
                  onFocus={enter}
                  onBlur={leave}
                  onClick={() => activate(item.id)}
                  onKeyDown={ev => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                      ev.preventDefault();
                      activate(item.id);
                    }
                  }}
                >
                  <circle class="cm-node-ring" r={(item.radius + 3.2).toFixed(1)} />
                  <circle class="cm-node-circle" r={item.radius} />
                  <text
                    class={cx(
                      `cm-node-label font-medium pointer-events-none ${SVG_LBL}`,
                      mutedIds.has(item.id) && 'is-muted'
                    )}
                    x={lx.toFixed(1)}
                    y={item.radius + 14}
                    text-anchor={anchor}
                  >
                    {nodeCaption(live, s.authorMode)}
                  </text>
                </g>
              );
            })}
          </g>
        </g>
      </svg>
      <div
        class="cm-legend flex items-center flex-wrap gap-3 px-3 py-2 border-t border-line bg-surface-sunken text-muted text-xs"
        aria-hidden="true"
      >
        {LEGEND.map(([lbl, dots], i) => (
          <span key={i} class="cm-legend-item inline-flex items-center gap-1">
            {dots.map(d => (
              <i key={d} class={`cm-dot size-2.5 rounded-full inline-block ${d}`} />
            ))}
            {lbl()}
          </span>
        ))}
      </div>
    </div>
  );
}
