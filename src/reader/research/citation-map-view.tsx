import { useLayoutEffect, useRef } from 'preact/hooks';
import { readerLabel as t } from '../ui.js';
import { mountIsland } from '../ui-kit/mount.js';
import { yn } from './citation-edge-list.js';
import { CitationMapDetail, CitationMapRow } from './citation-map-detail.js';
import { CitationMapEdges } from './citation-map-edges.js';
import { CitationMapStore } from './citation-map-state.js';
import { CitationMapSvg, type ZoomControls } from './citation-map-svg.js';
import { CitationMapTop, CM_PRESSED } from './citation-map-top.js';
import { researchText } from './labels.js';
import type { ResearchViewModule } from './state.js';

const DOT_BG = [
  'bg-[var(--cm-hd0)]',
  'bg-[var(--cm-hd1)]',
  'bg-[var(--cm-hd2)]',
  'bg-[var(--cm-hd3)]',
  'bg-[var(--cm-hd4)]'
] as const;
const G_BTN = `btn ${CM_PRESSED} max-[700px]:flex-none max-[700px]:whitespace-nowrap`;
const CHIP = `btn cm-cluster-chip group inline-flex items-center gap-2 flex-none min-[701px]:min-h-7 px-3 py-1 rounded-pill text-xs whitespace-nowrap motion-safe:transition-colors motion-safe:duration-150 ${CM_PRESSED}`;
const C_COUNT =
  'cm-cluster-count text-[11px] text-muted tabular-nums group-aria-pressed:text-purple';

function CitationMapApp({ store }: { store: CitationMapStore }) {
  const s = store.ui.value;
  const clusters = store.clusters.value;
  const step = store.currentStep();
  const nodes = step?.result.nodes ?? [];
  const rootRef = useRef<HTMLElement>(null);
  const zoomRef = useRef<ZoomControls | null>(null);

  useLayoutEffect(() => {
    store.setRootEl(rootRef.current);
    return () => store.setRootEl(null);
  }, [store]);

  const allowedIds = s.clusterFilter
    ? new Set(clusters.find(c => c.id === s.clusterFilter)?.nodeIds ?? [])
    : null;
  const showClusters = s.mode === 'network' && clusters.length >= 2;
  const splitCols = s.graphCollapsed
    ? 'grid-cols-[minmax(0,1fr)]'
    : 'grid-cols-[clamp(360px,38%,430px)_minmax(0,1fr)]';
  const graphVis = `${s.graphCollapsed ? 'min-[701px]:hidden' : ''} ${s.mobilePane === 'list' ? 'max-[700px]:hidden' : 'max-[700px]:flex'}`;
  const toggles: readonly [string, boolean, () => void][] = [
    [t('Network', '关系图'), s.mode === 'network', () => store.setMode('network')],
    [t('Timeline', '时间轴'), s.mode === 'timeline', () => store.setMode('timeline')],
    [
      t('First Author', '第一作者'),
      s.authorMode === 'first',
      () => store.patch({ authorMode: 'first' })
    ],
    [
      t('Last Author', '末位作者'),
      s.authorMode === 'last',
      () => store.patch({ authorMode: 'last' })
    ]
  ];
  const zooms = [
    ['out', '−', researchText.zoomOut(), '', () => zoomRef.current?.zoomOut()],
    [
      'fit',
      researchText.fitGraph(),
      researchText.fitGraphLabel(),
      'cm-zoom-fit',
      () => zoomRef.current?.fitView()
    ],
    ['in', '+', researchText.zoomIn(), '', () => zoomRef.current?.zoomIn()]
  ] as const;

  return (
    <section ref={rootRef} class="cm-view" aria-label={t('Citation Map', '引文脉络')}>
      <CitationMapTop store={store} />
      <div
        class={`cm-split grid min-h-0 overflow-hidden relative max-[700px]:grid-cols-[minmax(0,1fr)] ${splitCols}`}
        data-graph-collapsed={yn(s.graphCollapsed)}
        data-mobile-pane={s.mobilePane}
        data-detail-open={yn(Boolean(s.selectedId))}
        data-edges-open={yn(s.edgesOpen)}
      >
        <div
          class={`cm-left col-start-1 row-start-1 flex flex-col min-h-0 min-w-0 bg-paper border-e border-line ${s.mobilePane === 'graph' ? 'max-[700px]:hidden' : ''}`}
        >
          <div class="cm-status pt-1.5 px-3 text-muted text-xs empty:hidden" role="status">
            {s.unmatchedTitle ? (
              <>
                <span>
                  {t(
                    'No external graph record matched this local paper. ',
                    '暂未匹配到该本地文献的外部图谱记录。'
                  )}
                </span>
                <button
                  type="button"
                  class="text-btn"
                  onClick={() => {
                    store.patch({ mobileSearchOpen: true, seedQuery: s.unmatchedTitle });
                    requestAnimationFrame(() => store.focusEl('.cm-seed-input', true));
                  }}
                >
                  {t('Match by title / DOI', '按标题 / DOI 匹配')}
                </button>
              </>
            ) : (
              s.statusText
            )}
          </div>
          <div class="cm-list flex-1 min-h-0 overflow-auto overscroll-contain px-3 pt-3 pb-4 flex flex-col gap-1">
            {nodes.map(node => (
              <CitationMapRow
                key={node.id}
                node={node}
                store={store}
                highlighted={s.hoveredId === node.id}
                hidden={Boolean(allowedIds && !allowedIds.has(node.id))}
              />
            ))}
          </div>
        </div>

        <CitationMapDetail store={store} />
        <CitationMapEdges store={store} />

        <div
          class={`cm-graph-pane col-start-2 max-[700px]:col-start-1 row-start-1 flex flex-col min-w-0 min-h-0 bg-desk-shell ${graphVis}`}
        >
          <div class="cm-graph-bar flex items-center flex-wrap gap-2 px-3 py-2 border-b border-line bg-paper max-[700px]:order-3 max-[700px]:flex-nowrap max-[700px]:overflow-x-auto max-[700px]:border-t max-[700px]:border-b-0 max-[700px]:px-2 max-[700px]:py-1 max-[700px]:[scrollbar-width:none]">
            {toggles.map(([label, active, run]) => (
              <button
                key={label}
                type="button"
                class={G_BTN}
                aria-pressed={yn(active)}
                onClick={run}
              >
                {label}
              </button>
            ))}
            <div class="cm-zoom-group inline-flex items-center gap-1">
              {zooms.map(([act, text, lbl, extra, run]) => (
                <button
                  key={act}
                  type="button"
                  class={`btn cm-zoom-btn min-[701px]:min-w-7 min-[701px]:min-h-7 px-2 py-1 text-xs tabular-nums ${extra}`.trim()}
                  aria-label={lbl}
                  title={act === 'fit' ? undefined : lbl}
                  data-zoom-act={act}
                  onClick={run}
                >
                  {text}
                </button>
              ))}
            </div>
            <button
              type="button"
              class={`${G_BTN} cm-edges-toggle`}
              aria-pressed={yn(s.edgesOpen)}
              aria-expanded={yn(s.edgesOpen)}
              onClick={() => store.setEdgesOpen(!s.edgesOpen)}
            >
              {researchText.edgesToggle(step?.result.edges.length ?? 0)}
            </button>
            <button
              type="button"
              class="btn cm-hide-graph ms-auto max-[700px]:hidden"
              aria-expanded="true"
              onClick={() => store.patch({ graphCollapsed: true })}
            >
              {t('Hide Graph', '隐藏图谱')}
            </button>
          </div>
          <div
            class="cm-cluster-bar flex items-center flex-wrap gap-2 px-3 py-2 border-b border-line bg-surface-sunken max-[700px]:order-2 max-[700px]:flex-nowrap max-[700px]:overflow-x-auto max-[700px]:border-t max-[700px]:border-b-0 max-[700px]:px-2 max-[700px]:py-1 max-[700px]:[scrollbar-width:none]"
            role="group"
            aria-label={researchText.clustersLabel()}
            hidden={!showClusters}
          >
            {showClusters && (
              <>
                <button
                  type="button"
                  class={CHIP}
                  data-cluster-id="all"
                  aria-pressed={yn(!s.clusterFilter)}
                  onClick={() => store.selectNode(null, { clusterFilter: null })}
                >
                  <span class="cm-cluster-name">{researchText.all()}</span>
                  <span class={C_COUNT}>{nodes.length}</span>
                </button>
                {clusters.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    class={CHIP}
                    data-cluster-id={c.id}
                    data-color={c.colorIndex}
                    aria-pressed={yn(s.clusterFilter === c.id)}
                    onClick={() =>
                      store.selectNode(null, {
                        clusterFilter: s.clusterFilter === c.id ? null : c.id
                      })
                    }
                  >
                    <i
                      class={`cm-cluster-dot size-2 rounded-full flex-none ${DOT_BG[c.colorIndex] ?? DOT_BG[0]}`}
                      data-color={c.colorIndex}
                    />
                    <span class="cm-cluster-name">{c.label}</span>
                    <span class={C_COUNT}>{c.count}</span>
                  </button>
                ))}
              </>
            )}
          </div>
          <CitationMapSvg store={store} zoomRef={zoomRef} />
        </div>
      </div>
    </section>
  );
}

export function createCitationMapView(): ResearchViewModule {
  const store = new CitationMapStore();
  let dispose: (() => void) | undefined;
  return {
    id: 'citation-map',
    mount(host, ctx, initialState) {
      store.mount(ctx, initialState);
      dispose = mountIsland(host, <CitationMapApp store={store} />);
    },
    unmount() {
      dispose?.();
      dispose = undefined;
      store.unmount();
    },
    saveState: () => store.saveState(),
    handleEscape: () => store.handleEscape(),
    onDocumentMutated: (docId, deleted) => store.onDocumentMutated(docId, deleted)
  };
}
