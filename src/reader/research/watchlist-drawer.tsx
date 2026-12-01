import { Fragment } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { formatHardFiltersSummary } from '../../shared/deep-search-filters.js';
import type { WatchlistEntry, WatchlistItem } from '../../shared/deep-search-types.js';
import { isZhLocale, readerLabel as t } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { infoTip, RESEARCH_ICON_PATHS } from './icons.js';
import { researchText } from './labels.js';
import { formatSourceName, renderPaperActions } from './paper-intake.js';
import { formatCursors, scopeSig, statusColor, type WatchlistStore } from './watchlist-state.js';

const WL = {
  bd: 'wl-backdrop absolute inset-0 z-18 bg-backdrop max-[700px]:fixed max-[700px]:z-24',
  drawer:
    'wl-drawer absolute top-0 bottom-0 right-0 z-20 w-[min(400px,calc(100%-24px))] flex flex-col bg-paper overflow-hidden border-0 border-s border-line shadow-dialog max-[700px]:fixed max-[700px]:col-auto max-[700px]:row-auto max-[700px]:top-auto max-[700px]:left-0 max-[700px]:w-auto max-[700px]:max-w-none max-[700px]:max-h-[78dvh] max-[700px]:z-25 max-[700px]:border-s-0 max-[700px]:border-t max-[700px]:rounded-t-md',
  head: 'wl-head flex items-center justify-between flex-wrap gap-2 px-3 py-2.5 border-0 border-b border-line flex-none',
  body: 'wl-body flex-1 min-h-0 overflow-auto overscroll-contain p-3 flex flex-col gap-2.5',
  entry: 'wl-entry grid gap-2 py-3 border-0 border-b border-line rounded-none bg-transparent',
  pill: 'wl-kind-pill flex-none inline-flex items-center px-[9px] py-0.5 rounded-pill text-xs font-semibold bg-surface-sunken text-muted border border-line',
  badge:
    'wl-unread-badge px-2 py-0.5 rounded-pill bg-accent-solid text-accent-on-solid text-xs font-semibold tabular-nums',
  tag: 'wl-scope-tag inline-flex items-center px-2 py-0.5 border border-line rounded-pill bg-surface-sunken text-desk-ink text-xs',
  scope: 'wl-entry-scope flex items-center flex-wrap gap-x-2 gap-y-1 text-xs text-muted',
  uninh:
    'wl-scope-uninherited inline-flex items-center gap-1 text-warn text-xs [overflow-wrap:anywhere]',
  row: 'wl-item grid gap-1 py-2 ps-3 border-0 border-s-2 border-line rounded-none bg-transparent hover:bg-surface-sunken',
  acts: 'flex items-center flex-wrap gap-1.5',
  close: 'icon-btn wl-close min-w-[30px] min-h-[30px] mobile:min-w-11 mobile:min-h-11 text-muted',
  input: 'search wl-add-input flex-1 min-w-0 min-h-[34px] mobile:min-h-11',
  empty: 'wl-empty my-3 text-muted text-[13px] text-center'
};

function UninheritedTip({ criteria }: { criteria: readonly string[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const tip = t(
      'Zero-token watchlist checks cannot enforce these Deep Search criteria via source APIs; matching hits are ranked higher locally.',
      '零 Token 增量检查无法通过数据源 API 强制执行这些深度检索条件；命中结果将在本地优先排序。'
    );
    ref.current?.replaceChildren(infoTip(tip, t('Uninherited criteria', '未继承条件说明')));
    return () => ref.current?.replaceChildren();
  }, []);
  const txt = t(
    `Not source-filtered: ${criteria.join(', ')}`,
    `源 API 未强制筛选：${criteria.join('、')}`
  );
  return (
    <span class={WL.uninh}>
      <span>{txt}</span>
      <span ref={ref} class="contents" />
    </span>
  );
}

function ItemRow({
  item,
  saving,
  store
}: {
  item: WatchlistItem;
  saving: boolean;
  store: WatchlistStore;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const p = item.paper;
  const sub = [p.firstAuthor, p.year ? String(p.year) : '', p.venue ?? '']
    .filter(Boolean)
    .join(' · ');

  useLayoutEffect(() => {
    if (slotRef.current) {
      renderPaperActions(slotRef.current, p, {
        prefix: 'wl',
        busy: saving,
        openLabel: t('Open in Reader', '打开精读'),
        arxivFormat: store.cb.shell()?.arxivFormat?.(),
        onOpen: store.openPaper,
        onSave: fmt => void store.saveItemPaper(item, fmt)
      });
    }
    if (rowRef.current) {
      store.attachFloatBar(rowRef.current, p);
    }
  }, [item, p.inLibrary, p.docId, saving, store]);

  return (
    <div ref={rowRef} class={WL.row}>
      <div class="wl-item-title text-sm font-semibold leading-[1.4] [overflow-wrap:anywhere]">
        {p.title}
      </div>
      {sub && <div class="wl-item-meta text-xs text-muted">{sub}</div>}
      <div ref={slotRef} class={`wl-item-actions ${WL.acts}`} />
    </div>
  );
}

function EntryCard(p: {
  entry: WatchlistEntry;
  expanded: boolean;
  busy: boolean;
  savingIds: readonly string[];
  store: WatchlistStore;
}) {
  const { entry: e, expanded, busy, savingIds, store } = p;
  const zh = isZhLocale();
  const uninh = new Set(e.uninheritedCriteria ?? []);
  const tags = [
    ...formatHardFiltersSummary(e.hardFilters, zh),
    ...(e.preferences ?? []).filter(x => !uninh.has(x))
  ];
  const hasFail =
    e.lastCheckStatus === 'partial_failure' ||
    e.lastCheckStatus === 'failed' ||
    Boolean(e.lastFailedSources?.length);
  const st = e.lastCheckStatus === 'failed' ? 'failed' : 'partial_failure';
  const failed = (e.lastFailedSources ?? []).map(formatSourceName).join(zh ? '、' : ', ');
  const chk = e.lastCheckedAt
    ? t(` · Checked ${e.lastCheckedAt.slice(0, 10)}`, ` · 已检 ${e.lastCheckedAt.slice(0, 10)}`)
    : '';
  const warn =
    st === 'failed'
      ? t(
          `Failed (${failed || 'sources'}) · cursor held`,
          `检查失败（${failed || '数据源'}）· 游标未推进`
        )
      : t(`Partial (${failed} failed) · cursor held`, `部分失败（${failed}）· 游标未推进`);
  const onChk = () => void store.check(e.id);
  const onTog = () => store.toggleExpanded(e.id);
  const onRead = () => void store.mutateEntry(e.id, false);
  const onDel = () => void store.mutateEntry(e.id, true);

  return (
    <article class={WL.entry} data-entry-id={e.id}>
      <div class="wl-entry-top flex items-center gap-2 min-w-0">
        <span class={WL.pill}>{e.kind === 'paper' ? t('Paper', '文献') : t('Topic', '主题')}</span>
        <strong class="wl-entry-label flex-1 min-w-0 text-sm [overflow-wrap:anywhere]">
          {e.label}
        </strong>
        {e.unread.length > 0 && <span class={WL.badge}>{e.unread.length}</span>}
      </div>
      {(tags.length > 0 || Boolean(e.uninheritedCriteria?.length)) && (
        <div class={WL.scope}>
          {tags.map((tag, i) => (
            <span key={i} class={WL.tag}>
              {tag}
            </span>
          ))}
          {e.uninheritedCriteria?.length ? (
            <UninheritedTip criteria={e.uninheritedCriteria} />
          ) : null}
        </div>
      )}
      <p class="wl-entry-meta m-0 text-xs text-muted">{formatCursors(e) + chk}</p>
      {hasFail && (
        <p
          class={`wl-entry-warn m-0 text-xs font-medium leading-[1.4] ${statusColor(st)}`}
          data-state={st}
        >
          {warn}
        </p>
      )}
      <div class={`wl-entry-actions ${WL.acts}`}>
        <button type="button" class="btn wl-check-one" disabled={busy} onClick={onChk}>
          {hasFail ? researchText.reviewDraftRetry() : t('Check', '检查')}
        </button>
        {e.unread.length > 0 && (
          <>
            <button
              type="button"
              class="btn wl-toggle-unread"
              aria-expanded={expanded ? 'true' : 'false'}
              onClick={onTog}
            >
              {expanded
                ? t('Hide new', '收起新文献')
                : t(`${e.unread.length} new`, `${e.unread.length} 篇新文献`)}
            </button>
            <button type="button" class="btn wl-mark-read" disabled={busy} onClick={onRead}>
              {t('Mark read', '标为已读')}
            </button>
          </>
        )}
        <button type="button" class="text-btn wl-del-btn" disabled={busy} onClick={onDel}>
          {t('Remove entry', '删除')}
        </button>
      </div>
      {e.unread.length > 0 && expanded && (
        <div class="wl-unread-list grid gap-2 pt-2">
          {e.unread.map(it => (
            <ItemRow
              key={it.key}
              item={it}
              saving={savingIds.includes(it.paper.id)}
              store={store}
            />
          ))}
        </div>
      )}
    </article>
  );
}

export function WatchlistDrawer({ store }: { store: WatchlistStore }) {
  const s = store.state.value;
  const inputRef = useRef<HTMLInputElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  useLayoutEffect(() => {
    if (s.open && !wasOpen.current) {
      prevFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      inputRef.current?.focus({ preventScroll: true });
    } else if (!s.open && wasOpen.current) {
      if (prevFocus.current?.isConnected) {
        prevFocus.current.focus({ preventScroll: true });
      }
      prevFocus.current = null;
    }
    wasOpen.current = s.open;
  }, [s.open]);

  const curQ = store.cb.currentQuery().trim();
  const curScope = curQ ? store.cb.currentScope?.() : undefined;
  const match = curQ
    ? s.entries.find(e => e.kind === 'topic' && e.query.trim().toLowerCase() === curQ.toLowerCase())
    : null;
  const hideCur = !curQ || Boolean(match && (!curScope || scopeSig(match) === scopeSig(curScope)));
  const closeLbl = t('Close Watchlist', '关闭 Watchlist');
  const watchLbl = match
    ? t('Update watched scope', '更新当前检索范围')
    : t('+ Watch current query', '+ 追踪当前检索');
  const onWatchCur = () => curQ && void store.watchQuery(curQ, false, store.cb.currentScope?.());
  const onCheckAll = () => void store.check();
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      store.close();
    }
  };
  const onSubmit = (e: Event) => {
    e.preventDefault();
    if (s.queryInput.trim()) {
      void store.watchQuery(s.queryInput, true);
    }
  };

  return (
    <Fragment>
      <div class={WL.bd} hidden={!s.open} onClick={store.close} />
      <div
        class={WL.drawer}
        role="dialog"
        aria-modal="true"
        aria-label={t('Watchlist', 'Watchlist 追踪')}
        hidden={!s.open}
        onKeyDown={onEsc}
      >
        <div class={WL.head}>
          <h2 class="wl-title">{t('Watchlist', 'Watchlist 追踪')}</h2>
          <div class="wl-head-actions flex items-center flex-wrap gap-2">
            <button
              type="button"
              class="btn wl-check-all"
              disabled={s.busy || !s.entries.length}
              onClick={onCheckAll}
            >
              {t('Check all', '全部检查')}
            </button>
            <button
              type="button"
              class={WL.close}
              aria-label={closeLbl}
              title={closeLbl}
              onClick={store.close}
            >
              <SvgIcon d={RESEARCH_ICON_PATHS.close} size={16} />
            </button>
          </div>
        </div>
        <div class={WL.body}>
          <button
            type="button"
            class="btn wl-watch-cur justify-center"
            hidden={hideCur}
            disabled={s.busy}
            onClick={onWatchCur}
          >
            {watchLbl}
          </button>
          <form class="wl-add-form flex items-center gap-1.5" onSubmit={onSubmit}>
            <input
              ref={inputRef}
              type="text"
              class={WL.input}
              maxLength={500}
              required
              aria-label={t('Topic query to watch', '要追踪的主题检索词')}
              placeholder={t('Topic or search query to watch…', '输入要追踪的主题或检索问题…')}
              value={s.queryInput}
              onInput={e => store.patch({ queryInput: e.currentTarget.value })}
            />
            <button type="submit" class="btn primary wl-add-btn" disabled={s.busy}>
              {researchText.saveTopic()}
            </button>
          </form>
          <div
            class={`wl-status empty:hidden text-xs leading-[1.4] ${statusColor(s.statusState)}`}
            role="status"
            data-state={s.statusState || undefined}
          >
            {s.statusText}
          </div>
          <div class="wl-list grid gap-2">
            {!s.entries.length ? (
              <p class={WL.empty}>
                {t(
                  'No watchlists saved yet. Save a search query to track new papers with zero tokens.',
                  '暂无追踪项。保存检索主题即可零 Token 增量追踪新文献。'
                )}
              </p>
            ) : (
              s.entries.map(e => (
                <EntryCard
                  key={e.id}
                  entry={e}
                  expanded={s.expanded.includes(e.id)}
                  busy={s.busy}
                  savingIds={s.savingIds}
                  store={store}
                />
              ))
            )}
          </div>
        </div>
      </div>
    </Fragment>
  );
}
