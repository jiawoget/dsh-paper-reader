import { Fragment } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { LIBRARY_PAGE_SIZE } from '../../shared/library-relevance.js';
import { formatGroupHeading, formatHitKind } from '../library-search.js';
import { docHref, handleDocLinkClick } from '../library-url-state.js';
import { researchText } from '../research/labels.js';
import { isZhLocale, readerLabel as t } from '../ui.js';
import { Btn } from './DocumentRow.js';
import { LIB_STATUS, MOB_BTN as M } from './library-format.js';
import type { LibraryStore } from './library-store.js';

const BADGE =
  'library-hit-kind flex-none py-0.5 px-1.5 rounded-sm bg-surface-sunken text-xs font-semibold';
const HIT =
  'doc-row library-search-hit flex items-start gap-2 w-full min-h-11 py-2 px-1.5 text-left no-underline box-border rounded-sm text-inherit hover:text-purple';
const KIND_CLR = {
  doc: 'text-muted',
  note: 'text-purple',
  mark: 'text-success',
  page: 'text-muted'
} as const;
const TITLE = 'library-matches-title m-0 mb-2 not-first:mt-3 text-xs font-semibold text-muted';
const PAGER = 'library-pager flex items-center justify-center pt-2 mt-2 border-t border-line';
const LOAD = 'library-search-loading text-[13px] leading-[1.55] my-3 text-muted break-words';

export function SearchMatches({ store, hasResults }: { store: LibraryStore; hasResults: boolean }) {
  const rootRef = useRef<HTMLElement | null>(null);
  const focusIdx = useRef<number | null>(null);
  const openBusy = useRef(false);
  const query = store.filters.value.query.trim();
  const state = store.searchState.value;
  const summary = store.searchSummary.value;
  const shown = store.shownIds.value.size;
  const hitLimit = store.ui.value.hitLimit;

  useLayoutEffect(() => {
    const idx = focusIdx.current;
    if (idx === null) {
      return;
    }
    focusIdx.current = null;
    const hits = rootRef.current?.querySelectorAll<HTMLElement>('.library-search-hit');
    hits?.[idx]?.focus({ preventScroll: true });
  }, [hitLimit]);

  const cls = `library-search-matches ${hasResults ? 'mt-3 pt-2 border-t border-line' : 'mt-0 pt-0 border-t-0'}`;
  const isErr = Boolean(query) && state.phase === 'error';
  const hide = !query || (isErr ? !shown : !summary.groups.length && !summary.pending);
  const loc = isZhLocale() ? 'zh' : 'en';
  let rem = hitLimit;
  let truncated = false;
  const slices = [];
  if (query && !isErr) {
    for (const g of summary.groups) {
      if (rem <= 0) {
        truncated = true;
        break;
      }
      const items = g.items.slice(0, rem);
      truncated = truncated || items.length < g.items.length;
      rem -= items.length;
      slices.push({ kind: g.kind, total: g.items.length, items });
    }
  }
  const onMore = () => {
    focusIdx.current = store.ui.peek().hitLimit;
    store.patch({ hitLimit: store.ui.peek().hitLimit + LIBRARY_PAGE_SIZE });
  };
  return (
    <section ref={rootRef} class={cls} hidden={hide}>
      {isErr && shown > 0 && <p class={LIB_STATUS}>{state.error}</p>}
      {!isErr && !summary.groups.length && summary.pending && (
        <p class={LOAD}>{t('Searching library…', '正在检索资料库…')}</p>
      )}
      {slices.map(g => (
        <Fragment key={g.kind}>
          <h3 class={TITLE}>{formatGroupHeading(g.kind, g.total, loc)}</h3>
          {g.items.map((h, i) => {
            const anc = g.kind !== 'page' && 'anchor' in h ? h.anchor || '' : '';
            const qt = g.kind !== 'page' && 'quote' in h ? h.quote || '' : '';
            const title = h.docTitle + (h.page ? ` · ${t(`p. ${h.page}`, `第 ${h.page} 页`)}` : '');
            const onO = (e: MouseEvent) =>
              handleDocLinkClick(
                e,
                () => store.openHit(g.kind, h.docId, h.page, anc, qt),
                openBusy
              );
            return (
              <a
                key={`${g.kind}-${h.docId}-${h.page}-${anc}-${i}`}
                class={HIT}
                href={docHref(h.docId, h.page, anc, qt)}
                data-doc-id={h.docId}
                onClick={onO}
              >
                <span class={`${BADGE} ${KIND_CLR[g.kind]}`} data-kind={g.kind}>
                  {formatHitKind(g.kind, loc)}
                </span>
                <span class="library-row-text">
                  <strong>{title}</strong>
                  <small>{h.snippet}</small>
                </span>
              </a>
            );
          })}
        </Fragment>
      ))}
      {truncated && (
        <div class={PAGER}>
          <Btn cls={`btn library-search-more ${M}`} on={onMore}>
            {researchText.triageShowMore(LIBRARY_PAGE_SIZE)}
          </Btn>
        </div>
      )}
    </section>
  );
}
