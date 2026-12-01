import { useEffect, useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import type { GraphEdgeRelationType } from '../../shared/research-types.js';
import type { GraphNode } from '../../shared/types.js';
import { readerLabel as t } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import {
  buildEdgeEntries,
  clipText,
  formatEdgeBasis,
  formatEdgeDetailBasis,
  formatEdgeProviderLabel,
  formatEdgeRelationLabel,
  RELATION_ORDER,
  shortPaperRef,
  yn,
  type EdgeEntry
} from './citation-edge-list.js';
import { CM_DRAWER } from './citation-map-detail.js';
import type { CitationMapStore } from './citation-map-state.js';
import { CM_PRESSED } from './citation-map-top.js';
import { infoTip, RESEARCH_ICON_PATHS } from './icons.js';
import { researchText } from './labels.js';

const PROV_CLS = 'cm-edge-provider text-xs text-muted whitespace-nowrap';
const badgeCls = (rel: GraphEdgeRelationType) =>
  `cm-edge-badge inline-flex items-center px-2 py-0.5 rounded-pill text-xs font-semibold border ${
    rel === 'direct_citation'
      ? 'bg-lavender text-purple border-[var(--quote-border)]'
      : 'bg-surface-sunken text-desk-ink border-line'
  }`;
const nextIdx = (key: string, cur: number, len: number): number =>
  ({
    ArrowDown: cur < 0 ? 0 : (cur + 1) % len,
    ArrowUp: cur < 0 ? len - 1 : (cur - 1 + len) % len,
    Home: 0,
    End: len - 1
  })[key] ?? -1;

function EdgeDetailBox(p: {
  entry: EdgeEntry;
  nodeById: ReadonlyMap<string, GraphNode>;
  store: CitationMapStore;
}) {
  const { edge, meta } = p.entry;
  const direct = meta.direction === 'source_cites_target';
  const ends = [
    ['src', p.nodeById.get(edge.source), direct ? t('From', '源') : 'A'],
    ['tgt', p.nodeById.get(edge.target), direct ? t('To', '目标') : 'B']
  ] as const;
  return (
    <>
      <div class="cm-edge-detail-meta flex items-center flex-wrap gap-2">
        <span class={badgeCls(meta.relationType)} data-relation={meta.relationType}>
          {formatEdgeRelationLabel(meta.relationType)}
        </span>
        <span class="cm-edge-detail-dir text-xs font-semibold text-desk-ink">
          {direct ? researchText.edgeDirDirect() : researchText.edgeDirUndirected()}
        </span>
        <span class={PROV_CLS}>{formatEdgeProviderLabel(meta.provider)}</span>
      </div>
      <p class="cm-edge-detail-basis m-0 text-xs text-muted leading-[1.45] [overflow-wrap:anywhere]">
        {formatEdgeDetailBasis(meta, p.nodeById)}
      </p>
      <div class="cm-edge-endpoints grid gap-1">
        {ends.map(([role, node, tag]) =>
          !node ? null : (
            <div key={role} class="cm-edge-endpoint flex items-center gap-2 min-w-0">
              <span class="cm-edge-role flex-none min-w-8 text-xs font-semibold text-muted uppercase">
                {tag}
              </span>
              <button
                type="button"
                class="text-btn cm-edge-paper-btn flex-1 min-w-0 text-start text-xs font-semibold text-purple min-[701px]:min-h-6 py-0.5 overflow-hidden text-ellipsis whitespace-nowrap"
                title={node.title}
                data-node-id={node.id}
                onClick={() => p.store.selectNode(node.id)}
              >
                {clipText(node.title, 38)}
              </button>
              {node.inLibrary && node.docId && (
                <button
                  type="button"
                  class="btn cm-edge-read-btn flex-none min-[701px]:min-h-6 px-2 py-0.5 text-xs"
                  aria-label={`${researchText.openInReader()}: ${node.title}`}
                  onClick={() => p.store.openDoc(node.docId!)}
                >
                  {researchText.open()}
                </button>
              )}
            </div>
          )
        )}
      </div>
    </>
  );
}

export function CitationMapEdges({ store }: { store: CitationMapStore }) {
  const s = store.ui.value;
  const step = store.currentStep();
  const tipRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);
  const lastFocusSeq = useRef(s.focusEdgeSeq);

  const { nodeById, entries } = useMemo(
    () => buildEdgeEntries(step?.result.nodes ?? [], step?.result.edges ?? []),
    [step?.result.nodes, step?.result.edges]
  );
  useLayoutEffect(() => {
    tipRef.current?.replaceChildren(infoTip(researchText.edgesTip(), researchText.edgesHeading()));
    return () => tipRef.current?.replaceChildren();
  }, []);

  const nid = s.edgeNodeFilterId;
  const scoped = nid
    ? entries.filter(e => e.edge.source === nid || e.edge.target === nid)
    : entries;
  const counts = new Map<GraphEdgeRelationType, number>();
  scoped.forEach(e => counts.set(e.meta.relationType, (counts.get(e.meta.relationType) ?? 0) + 1));
  const present = RELATION_ORDER.filter(r => (counts.get(r) ?? 0) > 0);
  const effRel =
    s.edgeRelFilter !== 'all' && !counts.get(s.edgeRelFilter) ? ('all' as const) : s.edgeRelFilter;
  const visible = effRel === 'all' ? scoped : scoped.filter(e => e.meta.relationType === effRel);
  const selectedVisible = !s.selectedEdgeKey || visible.some(e => e.meta.key === s.selectedEdgeKey);

  useEffect(() => {
    if (!selectedVisible) {
      store.patch({ selectedEdgeKey: null });
    }
  }, [selectedVisible, store]);

  useEffect(() => {
    const list = listRef.current;
    if (!s.edgesOpen || !list) {
      wasOpen.current = s.edgesOpen;
      return;
    }
    const edgeClicked = s.focusEdgeSeq !== lastFocusSeq.current;
    if (edgeClicked) {
      lastFocusSeq.current = s.focusEdgeSeq;
    }
    const q = s.selectedEdgeKey ? `[data-edge-key="${CSS.escape(s.selectedEdgeKey)}"]` : '';
    const target =
      list.querySelector<HTMLButtonElement>(`.cm-edge-item${q}`) ??
      list.querySelector<HTMLButtonElement>('.cm-edge-item');
    if (target && (edgeClicked || !wasOpen.current)) {
      if (edgeClicked) {
        target.scrollIntoView({ block: 'nearest' });
      }
      target.focus({ preventScroll: true });
    }
    wasOpen.current = true;
    if (s.hoveredId && !list.contains(document.activeElement)) {
      list.querySelector('.cm-edge-item.is-incident')?.scrollIntoView({ block: 'nearest' });
    }
  }, [s.edgesOpen, s.focusEdgeSeq, s.selectedEdgeKey, s.hoveredId]);

  const activeKey = visible.some(e => e.meta.key === s.selectedEdgeKey)
    ? s.selectedEdgeKey
    : (visible[0]?.meta.key ?? null);
  const selectedEntry = entries.find(e => e.meta.key === s.selectedEdgeKey);
  const filterNode = nid ? nodeById.get(nid) : undefined;

  const onListKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      store.setEdgesOpen(false, true);
      return;
    }
    const items = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>('.cm-edge-item') ?? [])
    ];
    const cur = items.findIndex(b => b === document.activeElement);
    const next = items.length ? nextIdx(ev.key, cur, items.length) : -1;
    if (next >= 0) {
      ev.preventDefault();
      if (items[next].dataset.edgeKey) {
        store.patch({ selectedEdgeKey: items[next].dataset.edgeKey });
      }
      items[next].focus();
    }
  };

  const head = researchText.edgesHeading();
  return (
    <aside class={`cm-edge-panel ${CM_DRAWER}`} hidden={!s.edgesOpen} aria-label={head}>
      <div class="cm-edge-head flex items-center justify-between gap-2 px-4 py-3 border-b border-line flex-none">
        <div class="cm-edge-title-wrap inline-flex items-center gap-2 min-w-0">
          <h2 class="cm-edge-title m-0 text-base font-[650] text-desk-ink leading-[1.25]">
            {head}
          </h2>
          <span class="cm-edge-count px-2 py-0.5 rounded-pill bg-surface-sunken text-muted text-xs tabular-nums">
            {visible.length}
          </span>
          <span ref={tipRef} class="contents" />
        </div>
        <button
          type="button"
          class="icon-btn cm-edge-close flex-none min-[701px]:min-w-7 min-[701px]:min-h-7 p-1 rounded-sm"
          aria-label={researchText.edgesClose()}
          onClick={() => store.setEdgesOpen(false, true)}
        >
          <SvgIcon d={RESEARCH_ICON_PATHS.close} size={18} />
        </button>
      </div>
      <div
        class="cm-edge-filters flex items-center flex-wrap gap-2 px-4 py-2 border-b border-line bg-surface-sunken flex-none"
        role="group"
        aria-label={head}
        hidden={present.length < 2}
      >
        {(['all', ...present] as const).map(r => (
          <button
            key={r}
            type="button"
            class={`btn cm-edge-filter min-[701px]:min-h-7 px-3 py-1 rounded-pill text-xs motion-safe:transition-colors motion-safe:duration-150 ${CM_PRESSED}`}
            data-rel-filter={r}
            aria-pressed={yn(effRel === r)}
            onClick={() => store.patch({ edgeRelFilter: r })}
          >
            {r === 'all'
              ? `${researchText.all()} (${scoped.length})`
              : `${formatEdgeRelationLabel(r)} (${counts.get(r) ?? 0})`}
          </button>
        ))}
      </div>
      <div
        class="cm-edge-node-filter flex items-center gap-2 px-4 py-2 border-b border-line bg-lavender text-purple text-xs flex-none"
        hidden={!filterNode}
      >
        {filterNode && (
          <>
            <span class="cm-edge-node-label flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-semibold">
              {researchText.edgesFilterNode(shortPaperRef(filterNode.id, nodeById))}
            </span>
            <button
              type="button"
              class="text-btn cm-edge-node-inspect flex-none text-xs text-purple min-[701px]:min-h-6 px-1"
              onClick={() => store.selectNode(filterNode.id)}
            >
              {researchText.edgeInspectPaper()}
            </button>
            <button
              type="button"
              class="icon-btn cm-edge-node-clear flex-none min-[701px]:min-w-6 min-[701px]:min-h-6 p-1 text-purple"
              aria-label={researchText.edgesClearNodeFilter()}
              onClick={() => store.patch({ edgeNodeFilterId: null })}
            >
              <SvgIcon d={RESEARCH_ICON_PATHS.close} size={16} />
            </button>
          </>
        )}
      </div>
      <div
        ref={listRef}
        class="cm-edge-list flex-1 min-h-0 overflow-auto flex flex-col"
        role="listbox"
        aria-label={head}
        onKeyDown={onListKeyDown}
      >
        {!visible.length ? (
          <p class="cm-edge-empty m-0 px-4 py-6 text-muted text-[13px] text-center">
            {researchText.edgesEmpty()}
          </p>
        ) : (
          visible.map(({ edge, meta }) => {
            const sel = meta.key === s.selectedEdgeKey;
            const inc = Boolean(
              s.hoveredId && (edge.source === s.hoveredId || edge.target === s.hoveredId)
            );
            let bg = 'bg-transparent hover:bg-surface-sunken';
            if (sel) {
              bg = 'is-selected bg-lavender';
            } else if (inc) {
              bg = 'is-incident bg-[var(--cm-lib-bg)] hover:bg-surface-sunken';
            }
            const arrow = meta.direction === 'source_cites_target' ? ' → ' : ' ↔ ';
            const hover = () => store.patch({ hoveredEdgeKey: meta.key });
            const unhover = () => store.patch({ hoveredEdgeKey: null });
            return (
              <button
                key={meta.key}
                type="button"
                role="option"
                data-edge-key={meta.key}
                data-relation={meta.relationType}
                tabIndex={meta.key === activeKey ? 0 : -1}
                aria-selected={yn(sel)}
                class={`cm-edge-item flex-none grid gap-1 w-full text-start px-4 py-3 border-0 border-b border-line text-desk-ink cursor-pointer focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2 motion-safe:transition-colors motion-safe:duration-150 ${bg}`}
                onMouseEnter={hover}
                onMouseLeave={unhover}
                onFocus={hover}
                onBlur={unhover}
                onClick={() => store.patch({ selectedEdgeKey: meta.key })}
              >
                <span class="cm-edge-top flex items-center justify-between gap-2">
                  <span class={badgeCls(meta.relationType)} data-relation={meta.relationType}>
                    {formatEdgeRelationLabel(meta.relationType)}
                  </span>
                  <span class={PROV_CLS}>{formatEdgeProviderLabel(meta.provider)}</span>
                </span>
                <span class="cm-edge-pair text-[13px] font-semibold text-desk-ink leading-[1.35] [overflow-wrap:anywhere]">
                  {`${shortPaperRef(edge.source, nodeById)}${arrow}${shortPaperRef(edge.target, nodeById)}`}
                </span>
                <span class="cm-edge-basis text-xs text-muted leading-[1.4] [overflow-wrap:anywhere]">
                  {formatEdgeBasis(meta, nodeById)}
                </span>
              </button>
            );
          })
        )}
      </div>
      <div
        class="cm-edge-detail flex-none px-4 py-3 border-t border-line bg-surface-sunken grid gap-2"
        hidden={!selectedEntry}
      >
        {selectedEntry && <EdgeDetailBox entry={selectedEntry} nodeById={nodeById} store={store} />}
      </div>
    </aside>
  );
}
