import type {
  GraphEdgeDirection,
  GraphEdgeProvider,
  GraphEdgeRelationType
} from '../../shared/research-types.js';
import type { GraphEdge, GraphNode } from '../../shared/types.js';
import { el, readerLabel as t } from '../ui.js';
import { infoTip, researchIcon } from './icons.js';
import { researchText } from './labels.js';
import { mkBtn } from './paper-intake.js';

interface ResolvedEdgeMeta {
  key: string;
  relationType: GraphEdgeRelationType;
  direction: GraphEdgeDirection;
  provider: GraphEdgeProvider;
  sharedCount: number;
  sharedPapers: string[];
  seedIds: string[];
  reason: string;
}
interface EdgePanelCallbacks {
  onClose: (refocus?: boolean) => void;
  onHoverEdge: (edgeKey: string | null) => void;
  onSelectEdge: (edgeKey: string | null) => void;
  onInspectNode: (nodeId: string) => void;
  onOpenDoc: (docId: string) => void;
}
type EdgeEntry = { edge: GraphEdge; meta: ResolvedEdgeMeta };

const RELATION_ORDER: readonly GraphEdgeRelationType[] = [
  'direct_citation',
  'co_citation',
  'bib_coupling',
  'external_rec'
];
const RELATION_RANK: Record<GraphEdgeRelationType, number> = {
  direct_citation: 0,
  co_citation: 1,
  bib_coupling: 2,
  external_rec: 3
};

export const graphEdgeKey = (
  edge: Pick<GraphEdge, 'source' | 'target' | 'kind' | 'relationType'>
): string =>
  `${edge.source}->${edge.target}:${edge.relationType ?? (edge.kind === 'cites' ? 'direct_citation' : 'external_rec')}`;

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
  const reason =
    edge.reason ||
    (relationType === 'direct_citation'
      ? 'Direct citation'
      : relationType === 'co_citation'
        ? `Co-cited by ${sharedCount} papers`
        : relationType === 'bib_coupling'
          ? `${sharedCount} shared references`
          : provider === 's2'
            ? 'Semantic Scholar similar recommendations'
            : 'OpenAlex related works');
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

export const formatEdgeRelationLabel = (rel: GraphEdgeRelationType): string =>
  rel === 'direct_citation'
    ? researchText.edgeRelCites()
    : rel === 'co_citation'
      ? researchText.edgeRelCoCited()
      : rel === 'bib_coupling'
        ? researchText.edgeRelBibCoupling()
        : researchText.edgeRelSimilar();

export const formatEdgeProviderLabel = (p: GraphEdgeProvider): string =>
  p === 'openalex'
    ? 'OpenAlex'
    : p === 's2'
      ? 'Semantic Scholar'
      : p === 'europepmc'
        ? 'Europe PMC'
        : p === 'arxiv'
          ? 'arXiv'
          : researchText.edgeProviderLocal();

function shortPaperRef(id: string, nodeById?: ReadonlyMap<string, GraphNode>): string {
  const node = nodeById?.get(id);
  if (!node) {
    return id;
  }
  const author = (node.firstAuthor || node.authors[0] || '').replace(/\s+et\s+al\.?$/i, '').trim();
  const surname = author
    ? author.includes(',')
      ? author.split(',')[0].trim()
      : (author.split(/\s+/).at(-1) ?? author)
    : '';
  return surname
    ? node.year
      ? `${surname} ${node.year}`
      : surname
    : node.title.length > 22
      ? node.title.slice(0, 21) + '…'
      : node.title;
}

const fmtIdList = (
  ids: readonly string[],
  nodeById?: ReadonlyMap<string, GraphNode>,
  cap = 4,
  total = ids.length
): string =>
  ids
    .slice(0, cap)
    .map(id => shortPaperRef(id, nodeById))
    .join(', ') +
  (Math.max(total, ids.length) > Math.min(cap, ids.length)
    ? ` +${Math.max(total, ids.length) - Math.min(cap, ids.length)}`
    : '');

const fmtResolvedList = (
  ids: readonly string[],
  total: number,
  nodeById?: ReadonlyMap<string, GraphNode>,
  cap = 4
): string => {
  const resolved = ids.filter(id => nodeById?.has(id));
  return resolved.length ? fmtIdList(resolved, nodeById, cap, Math.max(total, ids.length)) : '';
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

export class CitationEdgePanel {
  readonly root = el('aside', 'cm-edge-panel');
  private readonly countEl = el('span', 'cm-edge-count');
  private readonly filtersEl = el('div', 'cm-edge-filters');
  private readonly nodeFilterEl = el('div', 'cm-edge-node-filter');
  private readonly listEl = el('div', 'cm-edge-list');
  private readonly detailEl = el('div', 'cm-edge-detail');
  private readonly rowByKey = new Map<string, HTMLButtonElement>();
  private nodeById = new Map<string, GraphNode>();
  private entries: EdgeEntry[] = [];
  private relationFilter: GraphEdgeRelationType | 'all' = 'all';
  private nodeFilterId: string | null = null;
  private selectedKey: string | null = null;
  private hoveredNodeId: string | null = null;

  constructor(private readonly callbacks: EdgePanelCallbacks) {
    this.root.hidden = true;
    this.root.setAttribute('aria-label', researchText.edgesHeading());
    const head = el('div', 'cm-edge-head');
    const titleWrap = el('div', 'cm-edge-title-wrap');
    titleWrap.append(
      el('h2', 'cm-edge-title', researchText.edgesHeading()),
      this.countEl,
      infoTip(researchText.edgesTip(), researchText.edgesHeading())
    );
    const closeBtn = mkBtn('icon-btn cm-edge-close', '', () => this.callbacks.onClose(true));
    closeBtn.ariaLabel = researchText.edgesClose();
    closeBtn.append(researchIcon('close', 18));
    head.append(titleWrap, closeBtn);
    this.filtersEl.setAttribute('role', 'group');
    this.filtersEl.setAttribute('aria-label', researchText.edgesHeading());
    this.nodeFilterEl.hidden = true;
    this.listEl.setAttribute('role', 'listbox');
    this.listEl.setAttribute('aria-label', researchText.edgesHeading());
    this.listEl.addEventListener('keydown', e => this.handleListKeydown(e));
    this.detailEl.hidden = true;
    this.root.append(head, this.filtersEl, this.nodeFilterEl, this.listEl, this.detailEl);
  }

  setData(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): void {
    this.nodeById = new Map(nodes.map(n => [n.id, n]));
    this.entries = edges
      .filter(e => this.nodeById.has(e.source) && this.nodeById.has(e.target))
      .map(edge => ({ edge, meta: resolveEdgeMeta(edge, this.nodeById) }))
      .sort(
        (a, b) =>
          RELATION_RANK[a.meta.relationType] - RELATION_RANK[b.meta.relationType] ||
          (b.edge.weight ?? 0) - (a.edge.weight ?? 0) ||
          a.meta.key.localeCompare(b.meta.key)
      );
    this.relationFilter = 'all';
    this.nodeFilterId = null;
    this.hoveredNodeId = null;
    if (this.selectedKey && !this.entries.some(e => e.meta.key === this.selectedKey)) {
      this.selectedKey = null;
    }
    this.render();
    if (!this.root.hidden) {
      this.callbacks.onSelectEdge(this.selectedKey);
    }
  }

  setOpen(open: boolean): void {
    this.root.hidden = !open;
    if (!open) {
      this.callbacks.onHoverEdge(null);
      return;
    }
    this.render();
    this.callbacks.onSelectEdge(this.selectedKey);
    (
      (this.selectedKey ? this.rowByKey.get(this.selectedKey) : undefined) ??
      this.listEl.querySelector<HTMLButtonElement>('.cm-edge-item')
    )?.focus({ preventScroll: true });
  }

  setHoveredNode(nodeId: string | null): void {
    this.hoveredNodeId = nodeId;
    let firstMatch: HTMLButtonElement | undefined;
    for (const { edge, meta } of this.entries) {
      const btn = this.rowByKey.get(meta.key);
      if (!btn) {
        continue;
      }
      const hit = Boolean(nodeId && (edge.source === nodeId || edge.target === nodeId));
      btn.classList.toggle('is-incident', hit);
      if (hit && !firstMatch) {
        firstMatch = btn;
      }
    }
    if (firstMatch && !this.root.hidden && !this.listEl.contains(document.activeElement)) {
      firstMatch.scrollIntoView({ block: 'nearest' });
    }
  }

  setNodeFilter(nodeId: string | null): void {
    this.nodeFilterId = nodeId && this.nodeFilterId === nodeId ? null : nodeId;
    this.render();
  }

  selectEdgeByKey(edgeKey: string | null, focusRow = false): void {
    if (!edgeKey) {
      this.selectedKey = null;
      this.callbacks.onSelectEdge(null);
      this.syncSelectionDom();
      return;
    }
    const entry = this.entries.find(e => e.meta.key === edgeKey);
    if (!entry) {
      return;
    }
    let needsRender = false;
    if (this.relationFilter !== 'all' && entry.meta.relationType !== this.relationFilter) {
      this.relationFilter = 'all';
      needsRender = true;
    }
    if (
      this.nodeFilterId &&
      entry.edge.source !== this.nodeFilterId &&
      entry.edge.target !== this.nodeFilterId
    ) {
      this.nodeFilterId = null;
      needsRender = true;
    }
    this.selectedKey = edgeKey;
    this.callbacks.onSelectEdge(edgeKey);
    if (needsRender) {
      this.render();
    } else {
      this.syncSelectionDom();
    }
    const btn = this.rowByKey.get(edgeKey);
    if (btn) {
      btn.scrollIntoView({ block: 'nearest' });
      if (focusRow && !this.root.hidden) {
        btn.focus({ preventScroll: true });
      }
    }
  }

  private nodeScopedEntries(): EdgeEntry[] {
    return this.nodeFilterId
      ? this.entries.filter(
          ({ edge }) => edge.source === this.nodeFilterId || edge.target === this.nodeFilterId
        )
      : this.entries;
  }

  private visibleEntries(): EdgeEntry[] {
    return this.nodeScopedEntries().filter(
      ({ meta }) => this.relationFilter === 'all' || meta.relationType === this.relationFilter
    );
  }

  private handleListKeydown(e: KeyboardEvent): void {
    const items = [...this.listEl.querySelectorAll<HTMLButtonElement>('.cm-edge-item')];
    if (!items.length) {
      return;
    }
    const cur = items.findIndex(b => b === document.activeElement);
    const next =
      e.key === 'ArrowDown'
        ? cur < 0
          ? 0
          : (cur + 1) % items.length
        : e.key === 'ArrowUp'
          ? cur < 0
            ? items.length - 1
            : (cur - 1 + items.length) % items.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? items.length - 1
              : -1;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onClose(true);
      return;
    }
    if (next < 0) {
      return;
    }
    e.preventDefault();
    const target = items[next];
    if (target.dataset.edgeKey) {
      this.selectEdgeByKey(target.dataset.edgeKey, false);
    }
    target.focus();
  }

  private render(): void {
    const scope = this.nodeScopedEntries();
    if (
      this.relationFilter !== 'all' &&
      !scope.some(e => e.meta.relationType === this.relationFilter)
    ) {
      this.relationFilter = 'all';
    }
    const visible = this.visibleEntries();
    if (this.selectedKey && !visible.some(e => e.meta.key === this.selectedKey)) {
      this.selectedKey = null;
      this.callbacks.onSelectEdge(null);
    }
    this.countEl.textContent = String(visible.length);
    this.renderBars(scope);
    this.listEl.replaceChildren();
    this.rowByKey.clear();
    if (!visible.length) {
      this.listEl.append(el('p', 'cm-edge-empty', researchText.edgesEmpty()));
      this.renderDetail();
      return;
    }
    const activeKey = visible.some(e => e.meta.key === this.selectedKey)
      ? this.selectedKey
      : visible[0].meta.key;
    for (const { edge, meta } of visible) {
      const btn = el('button', 'cm-edge-item');
      btn.type = 'button';
      btn.setAttribute('role', 'option');
      btn.dataset.edgeKey = meta.key;
      btn.dataset.relation = meta.relationType;
      btn.tabIndex = meta.key === activeKey ? 0 : -1;
      btn.setAttribute('aria-selected', String(meta.key === this.selectedKey));
      if (meta.key === this.selectedKey) {
        btn.classList.add('is-selected');
      }
      if (
        this.hoveredNodeId &&
        (edge.source === this.hoveredNodeId || edge.target === this.hoveredNodeId)
      ) {
        btn.classList.add('is-incident');
      }
      const top = el('span', 'cm-edge-top');
      const badge = el('span', 'cm-edge-badge', formatEdgeRelationLabel(meta.relationType));
      badge.dataset.relation = meta.relationType;
      top.append(badge, el('span', 'cm-edge-provider', formatEdgeProviderLabel(meta.provider)));
      const arrow = meta.direction === 'source_cites_target' ? ' → ' : ' ↔ ';
      btn.append(
        top,
        el(
          'span',
          'cm-edge-pair',
          `${shortPaperRef(edge.source, this.nodeById)}${arrow}${shortPaperRef(edge.target, this.nodeById)}`
        ),
        el('span', 'cm-edge-basis', formatEdgeBasis(meta, this.nodeById))
      );
      btn.addEventListener('mouseenter', () => this.callbacks.onHoverEdge(meta.key));
      btn.addEventListener('mouseleave', () => this.callbacks.onHoverEdge(null));
      btn.addEventListener('focus', () => this.callbacks.onHoverEdge(meta.key));
      btn.addEventListener('blur', () => this.callbacks.onHoverEdge(null));
      btn.addEventListener('click', () => this.selectEdgeByKey(meta.key, false));
      this.listEl.append(btn);
      this.rowByKey.set(meta.key, btn);
    }
    this.renderDetail();
  }

  private renderBars(scope: readonly EdgeEntry[]): void {
    this.filtersEl.replaceChildren();
    this.nodeFilterEl.replaceChildren();
    const counts = new Map<GraphEdgeRelationType, number>();
    for (const { meta } of scope) {
      counts.set(meta.relationType, (counts.get(meta.relationType) ?? 0) + 1);
    }
    const present = RELATION_ORDER.filter(r => (counts.get(r) ?? 0) > 0);
    this.filtersEl.hidden = present.length < 2;
    if (!this.filtersEl.hidden) {
      const chip = (id: GraphEdgeRelationType | 'all', text: string) => {
        const b = mkBtn('btn cm-edge-filter', text, () => {
          this.relationFilter = id;
          this.render();
        });
        b.dataset.relFilter = id;
        b.setAttribute('aria-pressed', String(this.relationFilter === id));
        return b;
      };
      this.filtersEl.append(
        chip('all', `${researchText.all()} (${scope.length})`),
        ...present.map(r => chip(r, `${formatEdgeRelationLabel(r)} (${counts.get(r)})`))
      );
    }
    const fNode = this.nodeFilterId ? this.nodeById.get(this.nodeFilterId) : undefined;
    this.nodeFilterEl.hidden = !fNode;
    if (fNode) {
      const clearBtn = mkBtn('icon-btn cm-edge-node-clear', '', () => {
        this.nodeFilterId = null;
        this.render();
      });
      clearBtn.ariaLabel = researchText.edgesClearNodeFilter();
      clearBtn.append(researchIcon('close', 16));
      this.nodeFilterEl.append(
        el(
          'span',
          'cm-edge-node-label',
          researchText.edgesFilterNode(shortPaperRef(fNode.id, this.nodeById))
        ),
        mkBtn('text-btn cm-edge-node-inspect', researchText.edgeInspectPaper(), () =>
          this.callbacks.onInspectNode(fNode.id)
        ),
        clearBtn
      );
    }
  }

  private syncSelectionDom(): void {
    const visible = this.visibleEntries();
    const activeKey = visible.some(e => e.meta.key === this.selectedKey)
      ? this.selectedKey
      : (visible[0]?.meta.key ?? null);
    for (const [key, btn] of this.rowByKey) {
      const sel = key === this.selectedKey;
      btn.classList.toggle('is-selected', sel);
      btn.setAttribute('aria-selected', String(sel));
      btn.tabIndex = key === activeKey ? 0 : -1;
    }
    this.renderDetail();
  }

  private renderDetail(): void {
    this.detailEl.replaceChildren();
    const entry = this.selectedKey
      ? this.entries.find(e => e.meta.key === this.selectedKey)
      : undefined;
    if (!entry) {
      this.detailEl.hidden = true;
      return;
    }
    this.detailEl.hidden = false;
    const { edge, meta } = entry;
    const badge = el('span', 'cm-edge-badge', formatEdgeRelationLabel(meta.relationType));
    badge.dataset.relation = meta.relationType;
    const metaRow = el('div', 'cm-edge-detail-meta');
    metaRow.append(
      badge,
      el(
        'span',
        'cm-edge-detail-dir',
        meta.direction === 'source_cites_target'
          ? researchText.edgeDirDirect()
          : researchText.edgeDirUndirected()
      ),
      el('span', 'cm-edge-provider', formatEdgeProviderLabel(meta.provider))
    );
    const resolvedShared = fmtResolvedList(meta.sharedPapers, meta.sharedCount, this.nodeById);
    const detailBasis =
      meta.relationType === 'bib_coupling' && resolvedShared
        ? researchText.edgeSharedRefsDetail(meta.sharedCount, resolvedShared)
        : meta.relationType === 'co_citation' && resolvedShared
          ? researchText.edgeCoCitersDetail(meta.sharedCount, resolvedShared)
          : meta.relationType === 'external_rec' && meta.seedIds.length
            ? researchText.edgeSeedsDetail(
                meta.seedIds.length,
                fmtIdList(meta.seedIds, this.nodeById)
              )
            : formatEdgeBasis(meta, this.nodeById);
    const endpoints = el('div', 'cm-edge-endpoints');
    for (const [role, node] of [
      ['src', this.nodeById.get(edge.source)],
      ['tgt', this.nodeById.get(edge.target)]
    ] as const) {
      if (!node) {
        continue;
      }
      const row = el('div', 'cm-edge-endpoint');
      const tag = el(
        'span',
        'cm-edge-role',
        role === 'src'
          ? meta.direction === 'source_cites_target'
            ? t('From', '源')
            : 'A'
          : meta.direction === 'source_cites_target'
            ? t('To', '目标')
            : 'B'
      );
      const openBtn = mkBtn(
        'text-btn cm-edge-paper-btn',
        node.title.length > 38 ? node.title.slice(0, 37) + '…' : node.title,
        () => this.callbacks.onInspectNode(node.id)
      );
      openBtn.title = node.title;
      openBtn.dataset.nodeId = node.id;
      row.append(tag, openBtn);
      if (node.inLibrary && node.docId) {
        const readBtn = mkBtn('btn cm-edge-read-btn', researchText.open(), () =>
          this.callbacks.onOpenDoc(node.docId!)
        );
        readBtn.ariaLabel = `${researchText.openInReader()}: ${node.title}`;
        row.append(readBtn);
      }
      endpoints.append(row);
    }
    this.detailEl.append(metaRow, el('p', 'cm-edge-detail-basis', detailBasis), endpoints);
  }
}
