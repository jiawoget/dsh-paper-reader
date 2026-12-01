import { effect } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { LIBRARY_PAGE_SIZE } from '../../shared/library-relevance.js';
import type { DocumentInfo } from '../../shared/types.js';
import { abstractOnlyLabel } from '../abstract-attach.js';
import { researchText as R } from '../research/labels.js';
import { PaperFloatBar, type PaperFloatTarget } from '../research/paper-float-bar.js';
import { closeTagPopover, isTagPopoverOpen } from '../tag-picker.js';
import { GLYPH_PATHS, readerLabel as t, type ReaderPort } from '../ui.js';
import { mountIsland } from '../ui-kit/mount.js';
import { BulkActionsBar } from './BulkActionsBar.js';
import { Btn, DocumentRow } from './DocumentRow.js';
import { LIB_STATUS, MOB_BTN as M } from './library-format.js';
import { createLibraryStore, type LibraryStore } from './library-store.js';
import { SearchMatches } from './SearchMatches.js';
import { TrashView } from './TrashView.js';

const SEL = `flex-[1_1_110px] max-[520px]:flex-[1_1_140px] min-h-[34px] ${M} py-1 px-2 text-[13px]`;
const STRIP = `text-btn inline-flex items-center gap-1 min-h-7 ${M} py-1 px-2 text-xs`;
const TRASH = `${STRIP} library-trash-toggle text-muted hover:text-purple hover:bg-lavender aria-pressed:text-purple aria-pressed:bg-lavender`;
const CTRL =
  'library-triage-controls flex flex-wrap gap-1.5 max-[520px]:gap-1 mt-2 max-[520px]:mt-1';
const ROW =
  'library-sel-strip flex items-center justify-end flex-wrap gap-2 max-[520px]:gap-1 mt-2 max-[520px]:mt-1 text-xs text-muted';
const SCR =
  'library-scroll flex-1 min-h-0 mt-2 overflow-y-auto overscroll-contain [scrollbar-width:thin]';
const PGR = 'library-pager flex items-center justify-center pt-2 mt-2 border-t border-line';
type Opt = readonly [string, string];
const mkOpts = (s: string): Opt[] =>
  s.split('|').map(x => {
    const [v, en, zh] = x.split(':');
    return [v, zh ? t(en, zh) : en];
  });
const ST_S =
  'all:All status:全部状态|unread:Unread:未读|reading:Reading:在读|done:Done:已读|starred:Starred:星标';
const SO_S = 'recent:Recently read:最近阅读|added:Recently added:最近添加|title:Title:标题';
const filterLists = (tagOpts: readonly Opt[]) =>
  [
    ['status', t('Filter by status', '按状态筛选'), mkOpts(ST_S), ''],
    [
      'type',
      t('Filter by type', '按类型筛选'),
      [
        ...mkOpts('all:All types:全部类型|pdf:PDF'),
        ['abstract', abstractOnlyLabel()] as Opt,
        ...mkOpts('web:Web:网页|book:Book:书籍')
      ],
      ''
    ],
    ['tag', R.triageTagLabel(), tagOpts, 'library-tag-filter'],
    ['sortBy', t('Sort documents', '排序方式'), mkOpts(SO_S), '']
  ] as const;

function DeviceLibraryPanel({ store, floatBar }: { store: LibraryStore; floatBar: PaperFloatBar }) {
  const tagRef = useRef<HTMLSelectElement | null>(null);
  const trashRef = useRef<HTMLButtonElement | null>(null);
  const wasTrash = useRef(false);
  const u = store.ui.value;
  const f = store.filters.value;
  const docs = store.docs.value;
  const trash = store.trashItems.value;
  const page = store.page.value;
  const editions = store.editions.value;
  const tags = [...store.tagStats.value].sort((a, b) =>
    (a.label ?? a.tag).localeCompare(b.label ?? b.tag)
  );

  useEffect(() => void store.load(), [store]);
  useLayoutEffect(() => {
    if (tagRef.current && tagRef.current.value !== f.tag) {
      tagRef.current.value = f.tag;
    }
  }, [f.tag, tags.length]);
  useLayoutEffect(() => {
    if (wasTrash.current && !u.trashOpen && trash.length > 0) {
      trashRef.current?.focus({ preventScroll: true });
    }
    wasTrash.current = u.trashOpen;
  }, [u.trashOpen, trash.length]);
  useLayoutEffect(() => {
    if (store.ui.peek().focusRestore) {
      store.patch({ focusRestore: null });
    }
  }, [u.focusRestore, store]);

  const ph = t('Search library, notes, and marks…', '搜索文档、笔记与标记…');
  const tagOpts: Opt[] = [
    ['', R.triageTagAll()],
    ...tags.map((s): Opt => [s.tag, s.label ?? s.tag])
  ];
  const onMore = () => store.patch({ pageLimit: store.ui.peek().pageLimit + LIBRARY_PAGE_SIZE });
  const onQ = (e: Event) => store.setFilter('query', (e.currentTarget as HTMLInputElement).value);
  const onTrash = () => store.toggleTrash(!u.trashOpen);
  const trashHide = !trash.length && !u.trashOpen;
  const trashTxt = t(`Trash (${trash.length})`, `回收站 (${trash.length})`);

  return (
    <>
      <input
        type="search"
        class="search"
        name="libraryQuery"
        autoComplete="off"
        value={f.query}
        placeholder={ph}
        aria-label={ph}
        hidden={u.trashOpen}
        onInput={onQ}
      />
      <div class={CTRL} hidden={u.trashOpen}>
        {filterLists(tagOpts).map(([k, lbl, opts, cls]) => (
          <select
            key={k}
            ref={k === 'tag' ? tagRef : undefined}
            class={cls ? `${cls} ${SEL}` : SEL}
            aria-label={lbl}
            value={f[k]}
            onChange={e => store.setFilter(k, (e.currentTarget as HTMLSelectElement).value)}
          >
            {opts.map(([v, txt]) => (
              <option key={v} value={v}>
                {txt}
              </option>
            ))}
          </select>
        ))}
      </div>
      <div class={ROW} hidden={u.trashOpen || !docs.length}>
        <span class="library-sel-count me-auto tabular-nums">
          {R.triageShowing(page.items.length, store.filtered.value.shown.length, docs.length)}
        </span>
        <Btn
          cls={`${STRIP} library-sel-vis`}
          off={!page.items.length || u.busy}
          on={store.toggleVisible}
        >
          {R.triageSelectVisible()}
        </Btn>
        {!trashHide && (
          <Btn
            elRef={trashRef}
            cls={TRASH}
            icon={GLYPH_PATHS.trash}
            pressed={u.trashOpen ? 'true' : 'false'}
            on={onTrash}
          >
            {trashTxt}
          </Btn>
        )}
      </div>
      <BulkActionsBar store={store} hidden={u.trashOpen} />
      <p
        class={LIB_STATUS}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        hidden={u.trashOpen}
      >
        {store.statusLine.value}
      </p>
      <div class={SCR} hidden={u.trashOpen}>
        <div class="library-results m-0 empty:hidden">
          {page.items.map(doc => {
            const g = editions.get(doc.title.toLocaleLowerCase()) ?? [doc];
            return (
              <DocumentRow
                key={doc.id}
                doc={doc}
                store={store}
                floatBar={floatBar}
                edition={[g.indexOf(doc), g.length]}
              />
            );
          })}
        </div>
        {page.hasMore && (
          <div class={PGR}>
            <Btn cls={`btn library-show-more ${M}`} on={onMore}>
              {R.triageShowMore(LIBRARY_PAGE_SIZE)}
            </Btn>
          </div>
        )}
        <SearchMatches store={store} hasResults={page.items.length > 0} />
      </div>
      <TrashView store={store} />
    </>
  );
}

const onDoc = (fn: (d: DocumentInfo) => void | Promise<void>) => (t: PaperFloatTarget) =>
  t.doc ? fn(t.doc) : undefined;

export function mountDeviceLibrary(
  app: ReaderPort,
  panel: HTMLElement,
  read: (doc: DocumentInfo) => Promise<void>,
  closeDialog: () => void,
  onSelectionChange?: (docIds: string[]) => void
): () => void {
  const store = createLibraryStore({ app, read, closeDialog, onSelectionChange });
  const ws = (v: 'citations' | 'citation-map', k: 'docId' | 'seedDocId') =>
    onDoc(d => {
      closeDialog();
      app.openResearchWorkspace?.(v, { [k]: d.id });
    });
  const cbs = {
    onRead: onDoc(read),
    onAskAi: onDoc(async d => {
      await read(d);
      app.openPaperChat?.();
    }),
    onCitations: ws('citations', 'docId'),
    onCitationMap: ws('citation-map', 'seedDocId')
  };
  const floatBar = new PaperFloatBar(panel, cbs, {
    placement: 'outside',
    isSuppressed: () => store.selectedIds.peek().size > 0 || isTagPopoverOpen()
  });
  // INVARIANT: detach floatBar.root before mountIsland so Preact does not adopt its hidden <div>.
  floatBar.root.remove();
  const unmount = mountIsland(panel, <DeviceLibraryPanel store={store} floatBar={floatBar} />);
  panel.append(floatBar.root);
  const stopHide = effect(() => {
    const u = store.ui.value;
    void [
      u.trashOpen,
      u.editingDocId,
      u.confirmingDocId,
      store.selectedIds.value.size,
      store.page.value
    ];
    floatBar.hide();
  });
  return () => {
    stopHide();
    unmount();
    store.dispose();
    closeTagPopover();
    floatBar.destroy();
  };
}
