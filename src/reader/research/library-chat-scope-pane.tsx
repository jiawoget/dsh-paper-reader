import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { DocumentInfo } from '../../shared/types.js';
import { abstractOnlyLabel } from '../abstract-attach.js';
import { readerLabel as t } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { researchText } from './labels.js';
import {
  buildScopeSections,
  PAGE_SIZE,
  SCOPE_OVERLAY_BP,
  SMART_CAP,
  type LibraryChatScope,
  type ScopeGroup
} from './library-chat-scope.js';

const IC = { next: 'm10 6 6 6-6 6', down: 'm6 9 6 6 6-6', close: 'm6 6 12 12M18 6 6 18' };
const S = {
  backdrop:
    'lc-scope-backdrop hidden max-[1220px]:block max-[1220px]:absolute max-[1220px]:inset-0 max-[1220px]:z-12 max-[1220px]:bg-backdrop max-[700px]:fixed max-[700px]:z-24',
  pane: 'lc-scope-pane col-start-2 row-start-1 flex flex-col min-w-0 min-h-0 bg-paper border-0 border-s border-line overflow-hidden max-[1220px]:absolute max-[1220px]:col-auto max-[1220px]:row-auto max-[1220px]:inset-y-0 max-[1220px]:end-0 max-[1220px]:start-auto max-[1220px]:w-[300px] max-[1220px]:max-w-[calc(100%-24px)] max-[1220px]:z-14 max-[1220px]:shadow-dialog max-[700px]:fixed max-[700px]:top-auto max-[700px]:inset-x-0 max-[700px]:bottom-0 max-[700px]:w-auto max-[700px]:max-w-none max-[700px]:max-h-[75dvh] max-[700px]:z-25 max-[700px]:border-s-0 max-[700px]:border-t max-[700px]:rounded-t-md',
  smart:
    'btn lc-smart-btn min-h-7 px-2 py-1 text-xs rounded-pill whitespace-nowrap mobile:min-h-11 mobile:min-w-11 mobile:px-3 mobile:py-2',
  smartTop: 'bg-lavender text-purple border-[var(--quote-border)] font-semibold',
  cat: 'lc-cat-toggle flex items-center gap-1.5 w-full min-h-7 px-1.5 py-1 rounded-sm text-muted text-xs font-[650] text-start hover:bg-surface-sunken hover:text-desk-ink motion-safe:transition-colors motion-safe:duration-150',
  grpHead:
    'lc-group-head flex items-center gap-1 py-1 pe-1 ps-2 rounded-sm hover:bg-surface-sunken',
  grpCheck:
    'lc-group-check flex-1 min-w-0 flex items-center gap-2 min-h-8 cursor-pointer text-[13px] font-semibold mobile:min-h-11 mobile:min-w-11',
  docRow:
    'lc-doc-row flex items-start gap-1 px-2 py-1 rounded-sm hover:bg-surface-sunken mobile:min-h-11 mobile:min-w-11 mobile:items-center mobile:gap-2 motion-safe:transition-colors motion-safe:duration-150',
  checkWrap:
    'lc-doc-check-wrap flex-none inline-flex items-center justify-center p-1 cursor-pointer mobile:min-w-11 mobile:min-h-11 mobile:p-0',
  check: 'lc-check flex-none w-4 h-4 m-0 accent-accent-solid mobile:w-6 mobile:h-6',
  docOpen:
    'lc-doc-open group flex-1 min-w-0 grid gap-1 p-1 rounded-sm text-start text-desk-ink mobile:min-h-11 mobile:content-center motion-safe:transition-colors motion-safe:duration-150',
  more: 'text-btn lc-group-more justify-self-start mx-2 my-1 min-h-7 px-2 py-1 text-xs text-purple mobile:min-h-11 mobile:min-w-11 mobile:px-3 mobile:py-2'
};

interface PaneActions {
  onOpenDoc: (docId: string) => void;
  onAttachRow?: (row: HTMLElement, doc: DocumentInfo) => void;
}

function ScopeDocRow(
  p: PaneActions & { doc: DocumentInfo; checked: boolean; onToggle: (on: boolean) => void }
) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (rowRef.current) {
      p.onAttachRow?.(rowRef.current, p.doc);
    }
  }, [p.doc]);
  const title = p.doc.paperTitle || p.doc.title;
  const sub = [p.doc.authors?.split(/[,;]/)[0]?.trim() || '', p.doc.year || '']
    .filter(Boolean)
    .join(' · ');
  return (
    <div ref={rowRef} class={S.docRow}>
      <label class={S.checkWrap}>
        <input
          type="checkbox"
          class={S.check}
          data-doc-id={p.doc.id}
          aria-label={`${researchText.selectPaper()}: ${title}`}
          checked={p.checked}
          onChange={e => p.onToggle((e.currentTarget as HTMLInputElement).checked)}
        />
      </label>
      <button
        type="button"
        class={S.docOpen}
        data-doc-id={p.doc.id}
        title={researchText.openInReader()}
        onClick={() => p.onOpenDoc(p.doc.id)}
      >
        <span class="lc-doc-title text-[13px] leading-[1.35] [overflow-wrap:anywhere] group-hover:text-purple group-hover:underline group-focus-visible:text-purple group-focus-visible:underline">
          {title}
        </span>
        {(sub || p.doc.kind === 'abstract') && (
          <span class="lc-doc-meta flex items-center flex-wrap gap-1 text-[11px] text-muted">
            {sub && <span class="lc-doc-sub">{sub}</span>}
            {p.doc.kind === 'abstract' && (
              <span class="abstract-badge lc-doc-abs text-[11px] px-2 py-0">
                {abstractOnlyLabel()}
              </span>
            )}
          </span>
        )}
      </button>
    </div>
  );
}

function ScopeGroupRow(
  p: PaneActions & { scope: LibraryChatScope; group: ScopeGroup; collapsed: boolean; rev: number }
) {
  void p.rev;
  const { scope, group, collapsed } = p;
  const ids = group.docs.map(d => d.id);
  const sel = ids.filter(id => scope.selected.has(id)).length;
  const all = sel > 0 && sel === ids.length;
  const limit = scope.groupLimits.get(group.id) ?? PAGE_SIZE;
  const visible = group.docs.slice(0, limit);
  const rem = group.docs.length - visible.length;
  const setIndet = (n: HTMLInputElement | null) => {
    if (n) {
      n.indeterminate = sel > 0 && sel < ids.length;
    }
  };
  const more = () => {
    scope.groupLimits.set(group.id, limit + PAGE_SIZE);
    scope.toggleIds([], false);
  };
  return (
    <div class="lc-group border-0 rounded-none bg-transparent overflow-hidden">
      <div class={S.grpHead}>
        <label class={S.grpCheck}>
          <input
            type="checkbox"
            class={S.check}
            data-group-id={group.id}
            checked={all}
            ref={setIndet}
            onChange={() => scope.toggleIds(ids, !all)}
          />
          <span class="lc-group-name flex-1 min-w-0 truncate">{group.label}</span>
          <span class="lc-group-count flex-none text-muted text-xs font-medium tabular-nums">
            {`${sel} / ${ids.length}`}
          </span>
        </label>
        <button
          type="button"
          class="icon-btn lc-group-fold flex-none min-w-7 min-h-7 text-muted"
          aria-expanded={collapsed ? 'false' : 'true'}
          aria-label={t('Toggle group', '展开或折叠分组')}
          onClick={() => scope.toggleCollapse(scope.collapsedGroups, group.id)}
        >
          <SvgIcon d={collapsed ? IC.next : IC.down} size={14} />
        </button>
      </div>
      {!collapsed && (
        <div class="lc-group-docs grid ps-3">
          {visible.map(doc => (
            <ScopeDocRow
              key={doc.id}
              doc={doc}
              checked={scope.selected.has(doc.id)}
              onToggle={on => scope.toggleIds([doc.id], on)}
              onOpenDoc={p.onOpenDoc}
              onAttachRow={p.onAttachRow}
            />
          ))}
          {rem > 0 && (
            <button type="button" class={S.more} data-group-id={group.id} onClick={more}>
              {researchText.lcShowMoreGroup(rem)}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function LibraryChatScopePane(
  p: PaneActions & { scope: LibraryChatScope; rev: number; onClose: () => void }
) {
  const { scope } = p;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    scope.bodyEl = bodyRef.current;
    if (bodyRef.current && scope.restoredScroll !== undefined && scope.docs.length) {
      bodyRef.current.scrollTop = scope.restoredScroll;
      scope.restoredScroll = undefined;
    }
  });
  const matched = scope.filteredDocs();
  const searching = Boolean(scope.filter.trim());
  const sections = buildScopeSections(matched, scope.topics).filter(s => s.groups.length > 0);
  const forceSec =
    searching && sections.every(s => scope.collapsedSections.has(s.id))
      ? (sections[0]?.id ?? '')
      : '';
  const closeLbl = t('Close paper scope', '关闭文献范围');
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && scope.open && innerWidth <= SCOPE_OVERLAY_BP) {
      e.stopPropagation();
      p.onClose();
    }
  };
  const onSearch = (e: Event) => {
    scope.filter = (e.currentTarget as HTMLInputElement).value;
    scope.groupLimits.clear();
    scope.toggleIds([], false);
  };
  const smartBtns: ['top' | 'starred' | 'included', string, string, boolean][] = [
    ['top', 'top-matching', researchText.lcTopMatching(SMART_CAP), !searching],
    ['starred', 'starred', researchText.lcStarred(), false],
    ['included', 'included', researchText.lcIncludedReview(), false]
  ];
  const emptyMsg = scope.docs.length
    ? t('No papers match this filter.', '没有符合筛选条件的文献。')
    : t('No papers in your local library yet.', '本地文献库暂无文献。');
  const toggleAll = (on: boolean) =>
    scope.toggleIds(
      matched.map(d => d.id),
      on
    );
  return (
    <>
      <div class={S.backdrop} hidden={!scope.open} onClick={p.onClose} />
      <aside
        class={S.pane}
        aria-label={t('Paper Scope', '文献范围')}
        hidden={!scope.open}
        onKeyDown={onKeyDown}
      >
        <div class="lc-scope-head flex items-center justify-between gap-2 px-3 py-[9px] border-0 border-b border-line flex-none">
          <div class="lc-scope-title-wrap flex items-center gap-1.5 min-w-0">
            <h2 class="lc-scope-title text-sm font-[650] whitespace-nowrap m-0">
              {t('Paper Scope', '文献范围')}
            </h2>
            <span class="lc-scope-badge px-[7px] py-px rounded-pill bg-surface-sunken border border-line text-muted text-xs tabular-nums">
              {`${scope.selected.size} / ${scope.docs.length}`}
            </span>
          </div>
          <button
            type="button"
            class="icon-btn lc-scope-close flex-none min-w-[30px] min-h-[30px] text-muted"
            aria-label={closeLbl}
            title={closeLbl}
            onClick={p.onClose}
          >
            <SvgIcon d={IC.close} size={16} />
          </button>
        </div>
        <div class="lc-scope-tools px-2.5 pt-2 pb-1.5 border-0 border-b border-line grid gap-1 flex-none">
          <input
            type="search"
            class="search lc-scope-search min-h-8 px-[9px] py-1 text-xs"
            placeholder={t('Search papers…', '筛选文献…')}
            aria-label={t('Filter papers by title, author, or tag', '按标题、作者或标签筛选文献')}
            value={scope.filter}
            onInput={onSearch}
          />
          <div
            class="lc-smart-bar flex items-center flex-wrap gap-1"
            role="group"
            aria-label={researchText.lcSmartScope()}
          >
            {smartBtns.map(([kind, attr, lbl, hide]) => (
              <button
                key={kind}
                type="button"
                class={kind === 'top' ? `${S.smart} ${S.smartTop}` : S.smart}
                data-smart={attr}
                hidden={hide}
                onClick={() => scope.smart(kind)}
              >
                {lbl}
              </button>
            ))}
          </div>
          <div class="lc-scope-bulk flex items-center gap-2.5">
            <button type="button" class="text-btn lc-bulk-btn" onClick={() => toggleAll(true)}>
              {t('Select all', '全选')}
            </button>
            <button type="button" class="text-btn lc-bulk-btn" onClick={() => toggleAll(false)}>
              {t('Deselect all', '取消全选')}
            </button>
          </div>
        </div>
        <div
          ref={bodyRef}
          class="lc-scope-body flex-1 min-h-0 overflow-auto overscroll-contain px-2 pt-1.5 pb-3.5 flex flex-col gap-2"
        >
          {!scope.docs.length || !matched.length ? (
            <p class="lc-scope-empty px-2 py-4 text-muted text-xs text-center">{emptyMsg}</p>
          ) : (
            sections.map(sec => {
              const collapsed = sec.id === forceSec ? false : scope.collapsedSections.has(sec.id);
              const topId = matched[0]?.id;
              const forceGrp =
                searching && sec.groups.every(g => scope.collapsedGroups.has(g.id))
                  ? ((sec.groups.find(g => g.docs.some(d => d.id === topId)) ?? sec.groups[0])
                      ?.id ?? '')
                  : '';
              return (
                <section key={sec.id} class="lc-cat grid gap-1">
                  <button
                    type="button"
                    class={S.cat}
                    data-section-id={sec.id}
                    aria-expanded={collapsed ? 'false' : 'true'}
                    onClick={() => scope.toggleCollapse(scope.collapsedSections, sec.id)}
                  >
                    <SvgIcon d={collapsed ? IC.next : IC.down} size={14} />
                    <span class="lc-cat-name">{sec.label}</span>
                  </button>
                  {!collapsed && (
                    <div class="lc-cat-groups grid gap-1">
                      {sec.groups.map(group => (
                        <ScopeGroupRow
                          key={group.id}
                          scope={scope}
                          group={group}
                          rev={p.rev}
                          collapsed={
                            group.id === forceGrp ? false : scope.collapsedGroups.has(group.id)
                          }
                          onOpenDoc={p.onOpenDoc}
                          onAttachRow={p.onAttachRow}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
}
