import { useLayoutEffect, useRef } from 'preact/hooks';
import { readerLabel as t } from '../ui.js';
import { mountIsland } from '../ui-kit/mount.js';
import { DS as C } from './deep-search-card.js';
import { DeepSearchResults, DeepSearchTelemetry } from './deep-search-results.js';
import { DeepSearchScoping } from './deep-search-scoping.js';
import { DeepSearchStore } from './deep-search-state.js';
import { infoTip } from './icons.js';
import { researchViewName } from './labels.js';
import type { ResearchViewModule } from './state.js';

const VIEWS = {
  scoping: DeepSearchScoping,
  telemetry: DeepSearchTelemetry,
  results: DeepSearchResults
} as const;

const L = {
  top: 'ds-top flex items-center justify-between flex-wrap gap-2 px-5 py-3 max-[700px]:px-2 max-[700px]:py-1 max-[700px]:justify-end',
  body: 'ds-body min-w-0 min-h-0 overflow-auto overscroll-contain pt-6 px-[clamp(16px,3vw,32px)] pb-8 max-[700px]:px-2.5 max-[700px]:pt-3 max-[700px]:pb-5',
  badge:
    'ds-wl-badge px-2 py-0.5 rounded-pill bg-accent-solid text-accent-on-solid text-xs font-semibold tabular-nums'
};

function DeepSearchApp({ store }: { store: DeepSearchStore }) {
  const s = store.ui.value;
  const tipRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const wlRef = useRef<HTMLDivElement>(null);
  const title = researchViewName('deep-search');

  useLayoutEffect(() => {
    const [tipHost, wlHost, wl] = [tipRef.current, wlRef.current, store.watchlist];
    if (tipHost) {
      tipHost.replaceChildren(
        infoTip(
          t(
            'Describe your research question in natural language to uncover relevant papers beyond exact keywords.',
            '用自然语言描述研究问题，突破字面关键词限制，多轮深挖相关文献。'
          ),
          title
        )
      );
    }
    store.setBodyEl(bodyRef.current);
    if (wlHost && wl) {
      wlHost.replaceChildren(wl.backdrop, wl.root);
    }
    return () => {
      store.setBodyEl(null);
      tipHost?.replaceChildren();
      wlHost?.replaceChildren();
    };
  }, [store, title]);

  const Body = VIEWS[s.mode];
  const goScope = () => store.patch({ mode: 'scoping' });
  return (
    <section class="ds-view relative overflow-hidden" aria-label={title}>
      <header class={L.top}>
        <div class="ds-title-row inline-flex items-center gap-2 max-[700px]:hidden">
          <h1 class="ds-title whitespace-nowrap m-0">{title}</h1>
          <span ref={tipRef} class="contents" />
        </div>
        <div class={`ds-head-actions ${C.row}`}>
          {s.mode === 'results' && (
            <button type="button" class="btn ds-edit-scope-btn" onClick={goScope}>
              {t('Edit scope', '修改范围')}
            </button>
          )}
          {s.mode === 'results' && (
            <button type="button" class="btn ds-new-search-btn" onClick={store.newSearch}>
              {t('New search', '新建检索')}
            </button>
          )}
          <button
            type="button"
            class="btn ds-wl-btn inline-flex items-center gap-2"
            aria-expanded={s.wlOpen ? 'true' : 'false'}
            onClick={store.toggleWatchlist}
          >
            {t('Watchlist', 'Watchlist')}
            <span class={L.badge} hidden={s.unread <= 0}>
              {s.unread}
            </span>
          </button>
        </div>
      </header>
      <div ref={bodyRef} class={L.body}>
        <Body store={store} />
      </div>
      <div ref={wlRef} class="contents" />
    </section>
  );
}

export function createDeepSearchView(): ResearchViewModule {
  const store = new DeepSearchStore();
  let unmountIsland: (() => void) | undefined;

  return {
    id: 'deep-search',
    mount(host, ctx, initialState) {
      store.mount(ctx, initialState);
      unmountIsland = mountIsland(host, <DeepSearchApp store={store} />);
    },
    unmount() {
      store.unmount();
      unmountIsland?.();
      unmountIsland = undefined;
    },
    saveState: () => store.saveState(),
    handleEscape: () => store.handleEscape(),
    onDocumentMutated: (docId, deleted) => store.onDocumentMutated(docId, deleted)
  };
}
