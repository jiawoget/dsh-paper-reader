import { useLayoutEffect, useRef } from 'preact/hooks';
import type { GraphNode } from '../../shared/types.js';
import { readerLabel as t, safeWeb } from '../ui.js';
import { CM_DIR_TEXT, CM_DIRS } from './citation-edge-list.js';
import type { CitationMapStore } from './citation-map-state.js';
import { researchText, researchViewName } from './labels.js';
import { renderPaperActions } from './paper-intake.js';

export const CM_DRAWER =
  'col-start-1 row-start-1 z-4 flex flex-col min-h-0 bg-paper border-e border-line overflow-hidden max-[700px]:fixed max-[700px]:inset-x-0 max-[700px]:bottom-0 max-[700px]:top-auto max-[700px]:max-h-[82dvh] max-[700px]:z-25 max-[700px]:border-e-0 max-[700px]:border-t max-[700px]:border-line max-[700px]:rounded-t-md max-[700px]:shadow-dialog';

function paperMeta(node: GraphNode, full: boolean): string {
  const who = full
    ? node.authors.slice(0, 6).join(', ') + (node.authors.length > 6 ? ' et al.' : '')
    : node.firstAuthor || node.authors[0] || '';
  let cit = '';
  if (node.citationCount !== undefined) {
    cit = full
      ? t(`${node.citationCount} citations`, `${node.citationCount} 次被引`)
      : t(`${node.citationCount} cit.`, `${node.citationCount} 引`);
  }
  return [who, node.year ? String(node.year) : '', node.venue ?? '', cit]
    .filter(Boolean)
    .join(' · ');
}

function PaperActionsSlot(p: {
  node: GraphNode;
  store: CitationMapStore;
  inDetail: boolean;
  className: string;
}) {
  const { node, store, inDetail, className } = p;
  const ref = useRef<HTMLDivElement>(null);
  const busy = store.ui.value.savingIds.includes(node.id);
  useLayoutEffect(() => {
    if (!ref.current) {
      return;
    }
    renderPaperActions(ref.current, node, {
      prefix: 'cm',
      busy,
      openLabel: inDetail ? t('Open in Reader', '在精读中打开') : researchText.open(),
      arxivFormat: store.shell?.arxivFormat?.(),
      onOpen: store.openDoc,
      onSave: fmt => void store.savePaperInPlace(node, fmt)
    });
  }, [node, node.inLibrary, node.docId, busy, inDetail, store]);
  return <div ref={ref} class={className} />;
}

export function CitationMapRow(p: {
  node: GraphNode;
  store: CitationMapStore;
  highlighted: boolean;
  hidden: boolean;
}) {
  const { node, store, highlighted, hidden } = p;
  const rowRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (rowRef.current) {
      store.shell?.paperFloatBar?.attach(rowRef.current, {
        paper: node,
        onSaved: doc => store.markPaper(node.id, true, doc.id, undefined, doc)
      });
    }
  }, [node, node.inLibrary, node.docId, store]);

  let bg = 'bg-transparent hover:bg-surface-sunken';
  if (highlighted) {
    bg = 'is-highlighted bg-lavender';
  } else if (node.isSeed) {
    bg = 'is-seed bg-[var(--cm-lib-bg)] hover:bg-surface-sunken';
  }

  return (
    <article
      ref={rowRef}
      hidden={hidden}
      data-node-id={node.id}
      class={`cm-row grid gap-2 p-3 border-0 border-b border-line rounded-sm text-desk-ink motion-safe:transition-colors motion-safe:duration-150 ${bg}`}
      onMouseEnter={() => store.setHover(node.id)}
      onMouseLeave={() => store.setHover(null, node.id)}
      onFocusIn={() => store.setHover(node.id)}
      onFocusOut={ev => {
        if (!(ev.relatedTarget instanceof Node) || !rowRef.current?.contains(ev.relatedTarget)) {
          store.setHover(null, node.id);
        }
      }}
    >
      <button
        type="button"
        class="cm-row-title text-start text-[13px] font-[620] leading-[1.35] text-desk-ink [overflow-wrap:anywhere] min-[701px]:min-h-6 py-[3px] hover:text-purple hover:underline"
        onClick={() => store.selectNode(node.id)}
      >
        {node.title}
      </button>
      <p class="cm-row-meta m-0 text-muted text-xs leading-[1.4] [overflow-wrap:anywhere]">
        {paperMeta(node, false)}
      </p>
      <PaperActionsSlot
        node={node}
        store={store}
        inDetail={false}
        className="cm-row-actions flex items-center flex-wrap gap-1.5"
      />
    </article>
  );
}

export function CitationMapDetail({ store }: { store: CitationMapStore }) {
  const s = store.ui.value;
  const node = s.selectedId
    ? store.currentStep()?.result.nodes.find(n => n.id === s.selectedId)
    : undefined;
  const backText =
    s.mobilePane === 'graph' && matchMedia('(max-width: 700px)').matches
      ? t('Back to graph', '返回图谱')
      : t('Back to list', '返回列表');
  const href = node
    ? (safeWeb(node.url) ??
      (node.doi ? safeWeb('https://doi.org/' + encodeURIComponent(node.doi)) : undefined))
    : undefined;

  return (
    <>
      <div
        class="cm-detail-backdrop hidden max-[700px]:block max-[700px]:fixed max-[700px]:inset-0 max-[700px]:z-24 max-[700px]:bg-backdrop"
        hidden={!node && !s.edgesOpen}
        onClick={() => {
          if (s.edgesOpen) {
            store.setEdgesOpen(false);
          }
          if (s.selectedId) {
            store.selectNode(null);
          }
        }}
      />
      <aside
        class={`cm-detail ${CM_DRAWER}`}
        hidden={!node}
        aria-label={t('Paper details', '论文详情')}
      >
        {node && (
          <>
            <div class="cm-detail-head px-3 py-2 border-b border-line bg-paper flex-none">
              <button type="button" class="btn cm-back-btn" onClick={() => store.selectNode(null)}>
                {`← ${backText}`}
              </button>
            </div>
            <div class="cm-detail-body flex-1 min-h-0 overflow-auto overscroll-contain p-3 grid content-start gap-2.5">
              <h2 class="cm-detail-title m-0 text-base leading-[1.35] font-[650] text-balance [overflow-wrap:anywhere]">
                {node.title}
              </h2>
              <p class="cm-detail-meta m-0 text-muted text-xs leading-[1.45]">
                {paperMeta(node, true)}
              </p>
              {href && (
                <a
                  class="external cm-detail-link inline-flex items-center min-[701px]:min-h-6 [overflow-wrap:anywhere]"
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {node.doi ? `DOI: ${node.doi} ↗` : t('Open source link ↗', '打开原文链接 ↗')}
                </a>
              )}
              <div class="cm-detail-dirs flex items-center flex-wrap gap-1.5">
                {CM_DIRS.map(dir => (
                  <button
                    key={dir}
                    type="button"
                    class="btn"
                    data-dir={dir}
                    onClick={() => void store.explorePaper(node, dir, false)}
                  >
                    {CM_DIR_TEXT[dir]}
                  </button>
                ))}
                <button
                  type="button"
                  class="btn cm-to-cit"
                  onClick={() =>
                    store.shell?.openView('citations', {
                      docId: node.docId,
                      doi: node.doi,
                      arxivId: node.arxivId,
                      query: node.title
                    })
                  }
                >
                  {researchViewName('citations')}
                </button>
              </div>
              <p class="cm-detail-abstract m-0 text-[13px] leading-[1.62] text-desk-ink [overflow-wrap:anywhere]">
                {node.abstract || t('No abstract available.', '暂无摘要。')}
              </p>
            </div>
            <PaperActionsSlot
              node={node}
              store={store}
              inDetail={true}
              className="cm-detail-foot flex items-center flex-wrap gap-1.5 px-3 py-2.5 border-t border-line bg-paper flex-none"
            />
          </>
        )}
      </aside>
    </>
  );
}
