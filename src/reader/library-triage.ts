import { formatCompactAuthors, formatFullAuthors } from '../shared/citation-authors.js';
import { LIBRARY_PAGE_SIZE, slicePage } from '../shared/library-relevance.js';
import { openStaxLocation } from '../shared/openstax.js';
import { collectLibraryTags, isInternalTag, mergeTags, normalizeTag } from '../shared/tags.js';
import type { DocStatus, DocumentInfo, TopicRecord } from '../shared/types.js';
import { abstractOnlyLabel } from './abstract-attach.js';
import { localBookPlace } from './book-position.js';
import { LibraryBulkController } from './library-bulk.js';
import { filterLibraryDocs } from './library-search.js';
import { buildLibraryRenameForm, LibrarySearchController } from './library-search-ui.js';
import { LibraryTrashController } from './library-trash.js';
import {
  createDocLink,
  docHref,
  formatReadingProgress,
  loadLibraryFilterState,
  saveLibraryFilterState
} from './library-url-state.js';
import { researchText } from './research/labels.js';
import { PaperFloatBar } from './research/paper-float-bar.js';
import {
  broadcastDocTags,
  closeTagPopover,
  isTagPopoverOpen,
  mountTagPicker
} from './tag-picker.js';
import {
  api,
  button,
  byId,
  el,
  icon,
  message,
  readerLabel as t,
  toast,
  undoLabel,
  type ReaderPort
} from './ui.js';

const nextStatus: Record<DocStatus, DocStatus> = {
  unread: 'reading',
  reading: 'done',
  done: 'unread'
};
const statusText = (s: DocStatus) =>
  s === 'done' ? t('Done', '已读') : s === 'reading' ? t('Reading', '在读') : t('Unread', '未读');

function clearDocumentStorage(docId: string): void {
  for (const key of [
    'reader.page.' + docId,
    'reader.tab.' + docId,
    'reader.pdf-pages.' + docId,
    'reader.book-position.' + docId
  ]) {
    localStorage.removeItem(key);
  }
  if (localStorage.getItem('reader.last-document') === docId) {
    localStorage.removeItem('reader.last-document');
  }
  const focusPrefix = 'reader.focus.' + docId + '.';
  const zoteroSuffix = ':' + docId;
  for (const key of Object.keys(localStorage)) {
    if (
      key.startsWith(focusPrefix) ||
      (key.startsWith('reader.zotero.') && key.endsWith(zoteroSuffix))
    ) {
      localStorage.removeItem(key);
    }
  }
  try {
    const mdExact = 'reader.markdown-draft.' + docId;
    const annExact = 'reader.annotation-drafts.' + docId;
    const qPrefix = 'reader.question-draft.' + encodeURIComponent(docId) + '/';
    const snPrefix = 'reader.selection-note-draft.[' + JSON.stringify(docId) + ',';
    for (const key of Object.keys(sessionStorage)) {
      if (
        key === mdExact ||
        key.startsWith(mdExact + '/') ||
        key === annExact ||
        key.startsWith(qPrefix) ||
        key.startsWith(snPrefix)
      ) {
        sessionStorage.removeItem(key);
      }
    }
  } catch {}
}

function makeSelect(ariaLabel: string, options: [string, string][]): HTMLSelectElement {
  const select = el('select');
  select.ariaLabel = ariaLabel;
  for (const [value, text] of options) {
    const opt = el('option', '', text);
    opt.value = value;
    select.append(opt);
  }
  return select;
}

export function renderDeviceLibrary(
  app: ReaderPort,
  panel: HTMLElement,
  read: (doc: DocumentInfo) => Promise<void>,
  closeDialog: () => void,
  onSelectionChange?: (docIds: string[]) => void
): () => void {
  const search = el('input', 'search');
  search.type = 'search';
  search.name = 'libraryQuery';
  search.autocomplete = 'off';
  search.ariaLabel = search.placeholder = t(
    'Search library, notes, and marks…',
    '搜索文档、笔记与标记…'
  );
  const statusSelect = makeSelect(t('Filter by status', '按状态筛选'), [
    ['all', t('All status', '全部状态')],
    ['unread', t('Unread', '未读')],
    ['reading', t('Reading', '在读')],
    ['done', t('Done', '已读')],
    ['starred', t('Starred', '星标')]
  ]);
  const typeSelect = makeSelect(t('Filter by type', '按类型筛选'), [
    ['all', t('All types', '全部类型')],
    ['pdf', 'PDF'],
    ['abstract', abstractOnlyLabel()],
    ['web', t('Web', '网页')],
    ['book', t('Book', '书籍')]
  ]);
  const tagSelect = makeSelect(researchText.triageTagLabel(), [['', researchText.triageTagAll()]]);
  tagSelect.className = 'library-tag-filter';
  const sortSelect = makeSelect(t('Sort documents', '排序方式'), [
    ['recent', t('Recently read', '最近阅读')],
    ['added', t('Recently added', '最近添加')],
    ['title', t('Title', '标题')]
  ]);
  const initialFilters = loadLibraryFilterState();
  search.value = initialFilters.query;
  statusSelect.value = initialFilters.status;
  typeSelect.value = initialFilters.type;
  sortSelect.value = initialFilters.sortBy;
  let desiredTag = initialFilters.tag;
  const persistFilters = () =>
    saveLibraryFilterState({
      query: search.value,
      status: statusSelect.value,
      type: typeSelect.value,
      tag: desiredTag || tagSelect.value,
      sortBy: sortSelect.value
    });
  persistFilters();
  const controls = el('div', 'library-triage-controls');
  controls.append(statusSelect, typeSelect, tagSelect, sortSelect);
  const status = el('p', 'library-status', t('Loading documents…', '正在读取文档…'));
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  const setStatus = (text: string) => {
    if (status.textContent !== text) {
      status.textContent = text;
    }
  };
  const scroll = el('div', 'library-scroll');
  const list = el('div', 'library-results');
  let pageLimit = LIBRARY_PAGE_SIZE;
  let allDocs: DocumentInfo[] = [];
  let allTopics: TopicRecord[] = [];
  let rerender: (() => void) | null = null;
  let syncTags: (() => void) | null = null;
  let lastEligibleIds: ReadonlySet<string> = new Set();
  let lastShownIds: ReadonlySet<string> = new Set();
  const isOpen = () => Boolean(panel.closest('dialog[open]'));
  const syncSearchView = () => {
    if (!trash.isShowing()) {
      setStatus(searchCtrl.render(search.value, lastEligibleIds, lastShownIds));
    }
  };
  const searchCtrl = new LibrarySearchController({
    app,
    isOpen,
    closeDialog,
    onUpdate: syncSearchView
  });
  const trash = new LibraryTrashController({
    app,
    isOpen,
    onToggleView: open => {
      floatBar.hide();
      closeTagPopover();
      search.hidden = controls.hidden = bulk.stripEl.hidden = scroll.hidden = status.hidden = open;
      if (open) {
        bulk.bulkEl.hidden = bulk.pagerEl.hidden = true;
        searchCtrl.hide();
      } else {
        rerender?.();
      }
    },
    onRestored: doc => {
      if (!allDocs.some(d => d.id === doc.id)) {
        allDocs.unshift(doc);
      }
      searchCtrl.onDocRestored(search.value);
      syncTags?.();
      rerender?.();
    }
  });
  const applyBulkTag = async (docIds: string[], tag: string, mode: 'add' | 'remove') => {
    const clean = normalizeTag(tag);
    if (!clean || isInternalTag(clean)) {
      return;
    }
    const res = await api(
      'library.bulkTriage',
      mode === 'add' ? { docIds, addTags: [clean] } : { docIds, removeTags: [clean] }
    );
    const idSet = new Set(docIds);
    for (const doc of allDocs) {
      if (!idSet.has(doc.id)) {
        continue;
      }
      const prev = doc.meta ?? { status: 'unread', starred: false, tags: [] };
      const nextMeta = {
        ...prev,
        tags: mergeTags(prev.tags, mode === 'add' ? { add: [clean] } : { remove: [clean] })
      };
      doc.meta = nextMeta;
      if (app.doc.id === doc.id) {
        app.doc.meta = nextMeta;
      }
      broadcastDocTags(doc.id, nextMeta);
    }
    syncTags?.();
    rerender?.();
    if (docIds[0]) {
      app.notifyDocumentMutated?.(docIds[0]);
    }
    toast(
      mode === 'add'
        ? researchText.libraryBulkTagged(res.updated, clean)
        : researchText.libraryBulkUntagged(res.updated, clean)
    );
  };
  const bulk = new LibraryBulkController({
    onShowMore: () => {
      pageLimit += LIBRARY_PAGE_SIZE;
      rerender?.();
    },
    onSelectionChange: docIds => {
      floatBar.hide();
      onSelectionChange?.(docIds);
    },
    onAddTag: (docIds, tag) => applyBulkTag(docIds, tag, 'add'),
    onRemoveTag: (docIds, tag) => applyBulkTag(docIds, tag, 'remove'),
    getTagStats: () => collectLibraryTags(allDocs, allTopics),
    getSelectedTagCounts: docIds => {
      const ids = new Set(docIds);
      return collectLibraryTags(allDocs.filter(d => ids.has(d.id)));
    },
    onOpenReview: docIds => {
      closeDialog();
      app.openResearchWorkspace?.('review-table', docIds.length ? { docIds } : undefined);
    },
    onDelete: async docIds => {
      const res = await api('library.bulkDelete', { docIds });
      const deletedSet = new Set(res.deletedIds);
      const wasActive = deletedSet.has(app.doc.id);
      for (const id of res.deletedIds) {
        app.discardDocument?.(id);
        clearDocumentStorage(id);
      }
      allDocs = allDocs.filter(doc => !deletedSet.has(doc.id));
      searchCtrl.onDocsDeleted(deletedSet, search.value);
      bulk.clear();
      if (wasActive) {
        const fallback = allDocs.find(d => d.isSample)?.id ?? allDocs[0]?.id;
        if (fallback) {
          await app.navigate(fallback);
        }
      } else if (res.deletedIds.length) {
        await app.refresh();
      }
      await trash.refresh();
      syncTags?.();
      rerender?.();
      toast(researchText.libraryBulkDeleted(res.deletedIds.length, res.skippedIds.length));
    }
  });
  bulk.bindList(list);
  bulk.stripEl.append(trash.toggleBtn);
  scroll.append(list, bulk.pagerEl, searchCtrl.matchesEl);
  panel.append(search, controls, bulk.stripEl, bulk.bulkEl, status, scroll, trash.panelEl);
  const floatBar = new PaperFloatBar(
    panel,
    {
      onRead: async target => {
        if (target.doc) {
          await read(target.doc);
        }
      },
      onAskAi: async target => {
        if (target.doc) {
          await read(target.doc);
          app.openPaperChat?.();
        }
      },
      onCitations: target => {
        if (target.doc) {
          closeDialog();
          app.openResearchWorkspace?.('citations', { docId: target.doc.id });
        }
      },
      onCitationMap: target => {
        if (target.doc) {
          closeDialog();
          app.openResearchWorkspace?.('citation-map', { seedDocId: target.doc.id });
        }
      }
    },
    { placement: 'outside', isSuppressed: () => bulk.hasSelection() || isTagPopoverOpen() }
  );

  let pendingCounts: Record<string, number> = {};
  void api('doc.resources.list', {})
    .then(res => {
      if (!isOpen() || !res.pendingCounts) {
        return;
      }
      pendingCounts = res.pendingCounts;
      if (Object.keys(pendingCounts).length) {
        rerender?.();
      }
    })
    .catch(() => undefined);

  void Promise.all([
    api('library.list', {}),
    api('topics.list', {}).catch(() => ({ topics: [] })),
    api('library.listTrash', {}).catch(() => ({ items: [] }))
  ])
    .then(([{ docs }, { topics }, { items }]) => {
      if (!isOpen()) {
        return;
      }
      allDocs = docs;
      allTopics = topics;
      trash.setItems(items);
      const editions = new Map<string, DocumentInfo[]>();
      const order = new Map(allDocs.map((d, i) => [d.id, i]));
      for (const doc of [...allDocs].reverse()) {
        const key = doc.title.toLocaleLowerCase();
        const group = editions.get(key);
        if (group) {
          group.push(doc);
        } else {
          editions.set(key, [doc]);
        }
      }
      let editingId = '';
      let confirmingId = '';
      let focusAction: { id: string; kind: 'rename' | 'delete' } | null = null;

      function syncTagOptions(): void {
        const prev = desiredTag || tagSelect.value;
        const stats = collectLibraryTags(allDocs, allTopics);
        const sorted = [...stats].sort((a, b) =>
          (a.label ?? a.tag).localeCompare(b.label ?? b.tag)
        );
        tagSelect.replaceChildren(
          new Option(researchText.triageTagAll(), ''),
          ...sorted.map(s => new Option(s.label ?? s.tag, s.tag))
        );
        const match = sorted.find(s => s.tag.toLocaleLowerCase() === prev.toLocaleLowerCase());
        tagSelect.value = match ? match.tag : '';
        desiredTag = tagSelect.value;
        if (prev && !match) {
          persistFilters();
        }
      }
      syncTags = syncTagOptions;
      syncTagOptions();

      function render(): void {
        if (trash.isShowing()) {
          return;
        }
        const { eligible, shown } = filterLibraryDocs(allDocs, {
          query: search.value,
          status: statusSelect.value,
          type: typeSelect.value,
          tag: tagSelect.value,
          sortBy: sortSelect.value,
          order
        });
        const page = slicePage(shown, pageLimit);
        lastEligibleIds = new Set(eligible.map(d => d.id));
        lastShownIds = new Set(shown.map(d => d.id));
        floatBar.hide();
        list.replaceChildren();
        syncSearchView();

        for (const doc of page.items) {
          if (editingId === doc.id) {
            const { form, input } = buildLibraryRenameForm(
              doc,
              title => {
                doc.title = title;
                if (app.doc.id === doc.id) {
                  app.doc.title = title;
                  byId('docTitle').textContent = title;
                }
                searchCtrl.onDocRenamed(doc.id, title, search.value);
                focusAction = { id: doc.id, kind: 'rename' };
                editingId = '';
                render();
              },
              () => {
                focusAction = { id: doc.id, kind: 'rename' };
                editingId = '';
                render();
              }
            );
            list.append(form);
            input.focus();
            input.select();
            continue;
          }
          const group = editions.get(doc.title.toLocaleLowerCase()) ?? [doc];
          const details: string[] = [];
          if (doc.book) {
            const place = localBookPlace(doc.id);
            const section = place && doc.book.sections[place.page - 1];
            const count = doc.book.sections.length;
            details.push(
              section
                ? t('Continue at ', '续读 · ') + section.title
                : openStaxLocation(doc.url)
                  ? t('OpenStax book', 'OpenStax 图书')
                  : t(count + (count === 1 ? ' section' : ' sections'), count + ' 节')
            );
          } else if (doc.kind === 'pdf') {
            const total =
              doc.meta?.pageCount ||
              Number(localStorage.getItem('reader.pdf-pages.' + doc.id)) ||
              0;
            if (doc.meta?.lastPage && doc.meta.lastPage > 1 && total > 1) {
              details.push(
                t(
                  'p. ' + doc.meta.lastPage + ' / ' + total,
                  '第 ' + doc.meta.lastPage + ' / ' + total + ' 页'
                )
              );
            } else {
              details.push(
                total > 0 ? t(total + (total === 1 ? ' page' : ' pages'), total + ' 页') : 'PDF'
              );
            }
          } else if (doc.kind === 'abstract') {
            const venueYear = [
              doc.venue,
              doc.year && !doc.venue?.includes(doc.year) ? doc.year : undefined
            ]
              .filter(Boolean)
              .join(' · ');
            if (venueYear) {
              details.push(venueYear);
            }
          } else {
            details.push(doc.url ? new URL(doc.url).hostname : researchText.localDocument());
            if (doc.meta?.scrollFraction && doc.meta.scrollFraction > 0) {
              details.push(formatReadingProgress(doc.meta.scrollFraction));
            }
          }
          const compactAuthor = formatCompactAuthors(doc.authors, doc.authorList);
          if (compactAuthor) {
            details.push(compactAuthor);
          }
          if (group.length > 1) {
            details.push(
              t('Copy ' + (group.indexOf(doc) + 1), '第 ' + (group.indexOf(doc) + 1) + ' 份')
            );
          }

          const row = createDocLink(docHref(doc.id), 'doc-row library-document', () => read(doc));
          const text = el('span', 'library-row-text');
          const heading = el('span', 'library-row-heading');
          heading.append(el('strong', '', doc.title));
          if (doc.kind === 'abstract') {
            heading.append(el('span', 'library-kind-badge', abstractOnlyLabel()));
          }
          const pending = pendingCounts[doc.id] ?? 0;
          if (pending > 0) {
            const badge = el('span', 'library-res-dot', String(pending));
            badge.ariaLabel = badge.title = researchText.resourcePendingBadge(pending);
            heading.append(badge);
          }
          const detailEl = el('small', '', details.join(' · '));
          const fullAuthors = formatFullAuthors(doc.authors, doc.authorList);
          if (fullAuthors && compactAuthor !== fullAuthors) {
            detailEl.title = fullAuthors;
          }
          text.append(heading, detailEl);
          row.append(
            icon(
              doc.book
                ? 'book'
                : doc.kind === 'pdf' || doc.kind === 'abstract' || !doc.url
                  ? 'note'
                  : 'globe',
              18
            ),
            text
          );
          if (doc.id === app.doc.id) {
            row.setAttribute('aria-current', 'true');
            row.append(el('small', 'library-current', t('Open', '正在阅读')));
          }
          const main = el('div', 'library-doc-main');
          const rowTags = el('div', 'library-row-tags');
          mountTagPicker(rowTags, {
            doc,
            compact: true,
            getTaxonomy: () => collectLibraryTags(allDocs, allTopics),
            aiConfigured: app.state.settings.aiMode !== 'unconfigured',
            onMetaUpdated: meta => {
              doc.meta = meta;
              if (app.doc.id === doc.id) {
                app.doc.meta = meta;
              }
              syncTagOptions();
              app.notifyDocumentMutated?.(doc.id);
              if (
                tagSelect.value &&
                !meta.tags.some(t => t.toLocaleLowerCase() === tagSelect.value.toLocaleLowerCase())
              ) {
                render();
              }
            }
          });
          main.append(row, rowTags);

          const wrap = el('div', 'library-device-item');
          const actions = el('div', 'library-item-actions');
          const check = bulk.makeCheckbox(doc.id);
          wrap.dataset.docId = doc.id;
          if (confirmingId === doc.id) {
            const activeTag = tagSelect.value
              ? (doc.meta?.tags ?? []).find(
                  tag => tag.toLocaleLowerCase() === tagSelect.value.toLocaleLowerCase()
                )
              : undefined;
            const confirmUI = trash.buildConfirm({
              docId: doc.id,
              activeTag,
              isConfirming: () => confirmingId === doc.id,
              onRemoveTag: activeTag
                ? async () => {
                    const { meta } = await api('library.triage', {
                      docId: doc.id,
                      removeTags: [activeTag]
                    });
                    doc.meta = meta;
                    if (app.doc.id === doc.id) {
                      app.doc.meta = meta;
                    }
                    broadcastDocTags(doc.id, meta);
                    confirmingId = '';
                    syncTagOptions();
                    render();
                    app.notifyDocumentMutated?.(doc.id);
                    toast(t(`Removed from "${activeTag}".`, `已从「${activeTag}」移出。`), {
                      label: undoLabel(),
                      run: async () => {
                        const res = await api('library.triage', {
                          docId: doc.id,
                          addTags: [activeTag]
                        });
                        doc.meta = res.meta;
                        if (app.doc.id === doc.id) {
                          app.doc.meta = res.meta;
                        }
                        broadcastDocTags(doc.id, res.meta);
                        app.notifyDocumentMutated?.(doc.id);
                        if (isOpen()) {
                          syncTags?.();
                          rerender?.();
                        }
                      }
                    });
                  }
                : undefined,
              onMoveToTrash: async () => {
                const wasActive = app.doc.id === doc.id;
                await api('library.delete', { docId: doc.id });
                app.discardDocument?.(doc.id);
                clearDocumentStorage(doc.id);
                const idx = allDocs.indexOf(doc);
                if (idx >= 0) {
                  allDocs.splice(idx, 1);
                }
                searchCtrl.onDocsDeleted(doc.id, search.value);
                bulk.remove(doc.id);
                confirmingId = '';
                trash.clearPreview(doc.id);
                if (wasActive) {
                  const fallback = allDocs.find(d => d.isSample)?.id ?? allDocs[0]?.id;
                  if (fallback) {
                    await app.navigate(fallback);
                  }
                } else {
                  await app.refresh();
                }
                await trash.refresh();
                syncTagOptions();
                render();
                trash.showMovedToast(doc.id, wasActive);
              },
              onCancel: () => {
                confirmingId = '';
                focusAction = { id: doc.id, kind: 'delete' };
                render();
              }
            });
            wrap.append(check, main, confirmUI.panel);
            list.append(wrap);
            confirmUI.panel.scrollIntoView({ block: 'nearest' });
            confirmUI.cancelBtn.focus({ preventScroll: true });
            continue;
          }
          const starred = Boolean(doc.meta?.starred);
          const curStatus: DocStatus = doc.meta?.status ?? 'unread';
          const starBtn = button(
            '',
            async () => {
              doc.meta = (await api('library.triage', { docId: doc.id, starred: !starred })).meta;
              render();
            },
            'icon-btn library-star',
            'star'
          );
          starBtn.setAttribute('aria-pressed', String(starred));
          starBtn.ariaLabel = starBtn.title = starred
            ? t('Remove star', '取消星标')
            : t('Star document', '标星文档');
          const statusBtn = button(
            statusText(curStatus),
            async () => {
              doc.meta = (
                await api('library.triage', { docId: doc.id, status: nextStatus[curStatus] })
              ).meta;
              render();
            },
            'btn library-status-btn'
          );
          statusBtn.dataset.status = curStatus;
          statusBtn.ariaLabel = statusBtn.title = t(
            'Reading status: ' + statusText(curStatus),
            '阅读状态：' + statusText(curStatus)
          );
          actions.append(starBtn, statusBtn);
          if (!doc.isSample) {
            const renameBtn = button(
              '',
              () => {
                confirmingId = '';
                editingId = doc.id;
                render();
              },
              'icon-btn',
              'edit'
            );
            renameBtn.ariaLabel = renameBtn.title = t('Rename document', '重命名文档');
            const delBtn = button(
              '',
              () => {
                trash.clearPreview(doc.id);
                confirmingId = doc.id;
                render();
              },
              'icon-btn',
              'trash'
            );
            delBtn.ariaLabel = delBtn.title = t('Delete document', '删除文档');
            actions.append(renameBtn, delBtn);
            wrap.append(check, main, actions);
            list.append(wrap);
            if (focusAction?.id === doc.id) {
              const target = focusAction.kind === 'rename' ? renameBtn : delBtn;
              focusAction = null;
              target.focus({ preventScroll: true });
            }
          } else {
            wrap.append(check, main, actions);
            list.append(wrap);
          }
          floatBar.attach(wrap, { doc, inLibrary: true });
        }
        focusAction = null;
        bulk.updateView(
          new Set(allDocs.map(d => d.id)),
          page.items.map(d => d.id),
          shown.map(d => d.id),
          allDocs.length,
          page.hasMore
        );
      }
      rerender = render;
      search.addEventListener('input', () => {
        pageLimit = LIBRARY_PAGE_SIZE;
        persistFilters();
        searchCtrl.schedule(search.value);
        render();
      });
      for (const select of [statusSelect, typeSelect, tagSelect, sortSelect]) {
        select.addEventListener('change', () => {
          if (select === tagSelect) {
            desiredTag = tagSelect.value;
          }
          pageLimit = LIBRARY_PAGE_SIZE;
          persistFilters();
          render();
        });
      }
      if (search.value.trim()) {
        searchCtrl.schedule(search.value);
      }
      render();
    })
    .catch(error => {
      setStatus(message(error));
    });
  return () => {
    searchCtrl.destroy();
    closeTagPopover();
    floatBar.destroy();
  };
}
