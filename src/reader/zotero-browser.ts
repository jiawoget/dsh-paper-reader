import type { Collection, DocumentInfo, OpenDocument, ZoteroItem } from '../shared/types.js';
import {
  api,
  button,
  el,
  icon,
  message,
  readerLabel as t,
  safeWeb,
  webPageError,
  zoteroStatusText
} from './ui.js';

export interface ZoteroBrowsePosition {
  collection: string;
  query: string;
  library?: string;
}
interface OfflineState {
  mode: 'web' | 'desktop';
  detail: string;
  linkedIds: string[];
}

function collectionOptions(collections: Collection[]): HTMLOptionElement[] {
  const byKey = new Map(collections.map(collection => [collection.key, collection]));
  return collections
    .map(collection => {
      const path = [collection.name];
      const visited = new Set([collection.key]);
      let parent = collection.parentCollection && byKey.get(collection.parentCollection);
      while (parent && !visited.has(parent.key)) {
        path.unshift(parent.name);
        visited.add(parent.key);
        parent = parent.parentCollection && byKey.get(parent.parentCollection);
      }
      const opt = el('option', '', path.join(' / '));
      opt.value = collection.key;
      return opt;
    })
    .sort((a, b) => a.text.localeCompare(b.text, undefined, { numeric: true }));
}

function external(url: string, name: string): HTMLAnchorElement {
  const link = el('a', 'external', name);
  link.href = url;
  if (url.startsWith('https:') || url.startsWith('http:')) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  return link;
}

function problem(error: unknown): string {
  const detail = message(error);
  if (/Open Zotero on this computer/i.test(detail)) {
    return t(
      'Open Zotero on this computer, then reconnect.',
      '请在这台电脑上打开 Zotero 后重新连接。'
    );
  }
  if (/Allow other applications|enable the local API/i.test(detail)) {
    return t(
      'In Zotero Settings → Advanced, allow other applications to communicate with Zotero, then reconnect.',
      '请在 Zotero 的「设置 → 高级」中允许其他应用与 Zotero 通信后重新连接。'
    );
  }
  if (/requires a Zotero API key/i.test(detail)) {
    return t(
      'This library needs a Zotero key with read access. Add it in Connection settings.',
      '此资料库需要读取权限。请在「连接设置」中填写 Zotero 密钥。'
    );
  }
  if (/library changed|another library|library has changed/i.test(detail)) {
    return t(
      'The Zotero library has changed. Refresh to browse it.',
      'Zotero 资料库已切换。请刷新后重新选择文献。'
    );
  }
  return zoteroStatusText(detail);
}

function isConnectionError(error: unknown): boolean {
  return /Open Zotero on this computer|Allow other applications|enable the local API|requires a Zotero API key|Enter a Zotero library ID|Could not connect|timed out|not reachable/i.test(
    message(error)
  );
}

function savedPageFor(doc: DocumentInfo): number {
  const page = doc.meta?.lastPage || Number(localStorage.getItem('reader.page.' + doc.id)) || 0;
  return Number.isFinite(page) && page > 0 ? Math.floor(page) : 0;
}

function pickLocalCopies(
  docs: readonly DocumentInfo[],
  linkedIds: readonly string[],
  query: string
): DocumentInfo[] {
  const rank = new Map(linkedIds.map((id, i) => [id, i]));
  const needle = query.trim().toLowerCase();
  const list = needle
    ? docs.filter(d =>
        [d.paperTitle, d.title, d.authors, d.doi, d.url].some(v =>
          v?.toLowerCase().includes(needle)
        )
      )
    : [...docs];
  return list
    .sort((a, b) => {
      const al = rank.has(a.id);
      const bl = rank.has(b.id);
      if (al !== bl) {
        return al ? -1 : 1;
      }
      if (!al && (a.id === 'pagedattention') !== (b.id === 'pagedattention')) {
        return a.id === 'pagedattention' ? 1 : -1;
      }
      if ((a.kind === 'abstract') !== (b.kind === 'abstract')) {
        return a.kind === 'abstract' ? 1 : -1;
      }
      const opened = (b.meta?.lastOpenedAt ?? 0) - (a.meta?.lastOpenedAt ?? 0);
      return (
        opened ||
        (al
          ? (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)
          : (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
      );
    })
    .slice(0, 5);
}

export function browseZotero(
  panel: HTMLElement,
  position: ZoteroBrowsePosition,
  read: (opened: OpenDocument) => Promise<void>,
  settings: () => void,
  onConnected?: () => void,
  openLocal?: () => void
): () => void {
  const search = el('input', 'search');
  search.type = 'search';
  search.ariaLabel = t('Search Zotero', '搜索 Zotero');
  search.placeholder = t('Search title, author or year', '搜索标题、作者或年份');
  search.value = position.query;
  const scope = el('select');
  scope.ariaLabel = t('Collection', '分类');
  const all = el('option', '', t('All items', '全部条目'));
  all.value = '';
  scope.append(all);
  const filters = el('div', 'library-filters');
  filters.append(search, scope);
  const status = el('p', 'library-status');
  status.setAttribute('role', 'status');
  const result = el('div', 'library-results');
  const more = button(t('More items', '加载更多'), () => loadItems(next), 'btn library-more');
  more.hidden = true;
  const footer = el('div', 'library-footer');
  const detail = el('span', 'library-connection');
  const refresh = button(t('Refresh', '刷新'), () => start(true), 'text-btn');
  footer.append(
    detail,
    refresh,
    button(t('Connection settings', '连接设置'), settings, 'text-btn')
  );
  panel.append(filters, status, result, more, footer);
  const live = () => Boolean(panel.closest('dialog[open]'));
  let probeVersion = 0;
  let generation = 0;
  let collectionRequest = 0;
  let opening = 0;
  let next: number | null = null;
  let mode: 'web' | 'desktop' | undefined;
  let collections: Collection[] = [];
  let scopeError = '';
  let offline: OfflineState | undefined;
  let localDocs: DocumentInfo[] | undefined;
  let reconnectBtn: HTMLButtonElement | undefined;
  let searchTimer: ReturnType<typeof setTimeout>;
  const seen = new Set<string>();

  function showLocation() {
    detail.replaceChildren();
    if (offline) {
      detail.textContent =
        offline.mode === 'desktop'
          ? t('Zotero Desktop · Disconnected', '本机 Zotero · 未连接')
          : t('Zotero Web Library · Disconnected', 'Zotero 网页资料库 · 未连接');
      return;
    }
    if (!mode) {
      return;
    }
    if (scopeError) {
      detail.textContent = scopeError;
      return;
    }
    const selected = collections.find(group => group.key === position.collection);
    const url =
      selected &&
      (mode === 'desktop'
        ? 'zotero://select/library/collections/' + selected.key
        : safeWeb(selected.webUrl));
    if (url) {
      detail.append(external(url, t('Open collection in Zotero', '在 Zotero 中打开分类')));
    } else {
      detail.textContent =
        mode === 'desktop'
          ? t('Zotero Desktop', '本机 Zotero')
          : t('Zotero Web Library', 'Zotero 网页资料库');
    }
  }

  function renderOffline(focusReconnect = false) {
    if (!offline) {
      return;
    }
    const state = offline;
    status.textContent = '';
    more.hidden = true;
    scope.disabled = true;
    result.setAttribute('aria-busy', 'false');
    showLocation();
    const wrap = el('section', 'zotero-offline');
    const heading = el(
      'p',
      'zotero-offline-title',
      state.mode === 'web'
        ? t('Zotero web library is not connected.', 'Zotero 网页资料库未连接。')
        : t('Zotero desktop is not connected.', 'Zotero 桌面端未连接。')
    );
    heading.setAttribute('role', 'status');
    const reconnect = button(
      t('Reconnect', '重新连接'),
      () => start(true, true),
      'btn primary zotero-reconnect-btn',
      'refresh'
    );
    reconnectBtn = reconnect;
    const actions = el('div', 'zotero-offline-actions');
    actions.append(
      reconnect,
      ...(openLocal
        ? [button(t('Open local library', '查看本机已存副本'), openLocal, 'btn', 'library')]
        : []),
      button(t('Zotero settings', 'Zotero 设置'), settings, 'btn', 'settings')
    );
    wrap.append(
      heading,
      el('p', 'zotero-offline-detail', problem(new Error(state.detail))),
      actions
    );
    if (localDocs?.length) {
      const linkedSet = new Set(state.linkedIds);
      const matches = pickLocalCopies(localDocs, state.linkedIds, search.value);
      const cached = el('div', 'zotero-cached');
      cached.append(
        el(
          'h3',
          'zotero-cached-heading',
          matches.some(d => linkedSet.has(d.id))
            ? t('Cached local copies', '本机已存副本')
            : t('Local library', '本机资料库')
        )
      );
      if (matches.length) {
        const list = el('div', 'zotero-cached-list');
        matches.forEach((doc, idx) => {
          const item = el('div', 'zotero-cached-item');
          const info = el('div', 'zotero-cached-info');
          const titleText = doc.paperTitle || doc.title;
          const titleEl = el('strong', '', titleText);
          titleEl.id = 'zotero-cached-title-' + idx;
          const page = savedPageFor(doc);
          const pageText = page
            ? doc.meta?.pageCount
              ? t(`p. ${page}/${doc.meta.pageCount}`, `第 ${page}/${doc.meta.pageCount} 页`)
              : t(`p. ${page}`, `第 ${page} 页`)
            : '';
          const meta =
            doc.kind === 'abstract'
              ? t('Metadata only · reconnect for full text', '仅题录摘要 · 需重连获取全文')
              : [
                  linkedSet.has(doc.id)
                    ? t('Zotero copy', 'Zotero 已存副本')
                    : t('Local copy', '本机已存副本'),
                  pageText
                ]
                  .filter(Boolean)
                  .join(' · ');
          const text = el('span', 'library-row-text');
          text.append(titleEl, el('small', '', meta));
          info.append(icon(doc.book ? 'book' : doc.kind === 'web' ? 'globe' : 'note', 18), text);
          const openBtn = button(
            t('Open', '继续阅读'),
            () => read({ doc }),
            'btn zotero-cached-open'
          );
          openBtn.setAttribute('aria-describedby', titleEl.id);
          openBtn.title = titleText;
          info.addEventListener('click', () => {
            if (!openBtn.disabled) {
              openBtn.click();
            }
          });
          item.append(info, openBtn);
          list.append(item);
        });
        cached.append(list);
      } else if (search.value.trim()) {
        const empty = el('div', 'zotero-cached-empty');
        empty.append(
          el(
            'span',
            '',
            t('No cached local copies match this search.', '没有与当前搜索匹配的本机副本。')
          ),
          button(
            t('Show all local copies', '显示全部本机副本'),
            () => {
              search.value = '';
              position.query = '';
              renderOffline();
            },
            'text-btn'
          )
        );
        cached.append(empty);
      }
      wrap.append(cached);
    }
    result.replaceChildren(wrap);
    if (focusReconnect) {
      reconnect.focus({ preventScroll: true });
    }
  }

  async function enterOffline(nextState: OfflineState, focusReconnect = false) {
    const version = probeVersion;
    offline = nextState;
    mode = nextState.mode;
    if (!localDocs) {
      localDocs = await api('library.list', {})
        .then(res => res.docs)
        .catch(() => []);
      if (!live() || version !== probeVersion) {
        return;
      }
    }
    renderOffline(focusReconnect);
  }

  function showRow(item: ZoteroItem, library: string) {
    const row = el('div', 'zotero-item');
    const issue = el('div', 'library-item-status');
    issue.setAttribute('role', 'status');
    const target =
      mode === 'desktop'
        ? 'zotero://select/library/items/' + encodeURIComponent(item.key)
        : safeWeb(item.webUrl);
    const title = item.title || item.doi || item.url || t('Untitled item', '无标题条目');
    const open = button(
      '',
      async () => {
        const version = ++opening;
        const current = () => live() && row.isConnected && version === opening;
        for (const status of result.querySelectorAll('.library-item-status')) {
          status.replaceChildren();
        }
        issue.textContent = t('Opening…', '正在打开…');
        let original: string | undefined;
        try {
          const destination = await api('zotero.open', { key: item.key, library });
          if (!current()) {
            return;
          }
          if (destination.kind === 'unavailable') {
            issue.replaceChildren(
              document.createTextNode(
                t(
                  'No readable full text is available for this item. ',
                  '这条文献没有可在此阅读的全文。 '
                )
              ),
              external(destination.zoteroUrl, t('View item in Zotero', '在 Zotero 查看条目'))
            );
            return;
          }
          if (destination.kind === 'document') {
            await read(destination);
            return;
          }
          original = safeWeb(destination.url);
          if (!original) {
            throw Error(t('The item has no web address.', '这条文献没有网页地址。'));
          }
          const opened = await api('web.open', { url: original });
          if (!current()) {
            return;
          }
          await api('zotero.link', { key: item.key, docId: opened.doc.id, library });
          if (current()) {
            await read(opened);
          }
        } catch (error) {
          if (!current()) {
            return;
          }
          issue.replaceChildren(
            document.createTextNode((original ? webPageError(error) : problem(error)) + ' ')
          );
          if (original) {
            issue.append(external(original, t('Open original page', '打开原网页')));
          }
        }
      },
      'library-document'
    );
    open.ariaLabel = title;
    const text = el('span', 'library-row-text');
    text.append(el('strong', '', title));
    const year = item.date?.match(/(?:^|\D)([12]\d{3})(?:\D|$)/)?.[1];
    const domain = safeWeb(item.url) ? new URL(item.url!).hostname : '';
    const metadata = [item.creator, year || item.date, domain].filter(Boolean);
    if (metadata.length) {
      text.append(el('small', '', metadata.join(' · ')));
    }
    open.append(icon(item.type === 'webpage' ? 'globe' : 'note', 18), text);
    row.append(open);
    if (target) {
      const link = external(target, '');
      link.className = 'library-zotero-link';
      link.title = t('Open in Zotero', '在 Zotero 中打开');
      link.ariaLabel = link.title + ' · ' + title;
      link.append(icon('popout', 16));
      row.append(link);
    }
    row.append(issue);
    result.append(row);
  }

  async function loadItems(start: number | null = 0) {
    if (start === null || !live() || offline) {
      return;
    }
    const version = ++generation;
    const query = search.value.trim();
    const collection = position.collection;
    position.query = search.value;
    if (!start) {
      result.replaceChildren();
      seen.clear();
      ++opening;
      next = null;
    }
    more.hidden = true;
    status.textContent = t('Loading Zotero items…', '正在读取 Zotero 条目…');
    result.setAttribute('aria-busy', 'true');
    try {
      const page = await api('zotero.browse', {
        query,
        collection: collection || undefined,
        start,
        library: position.library
      });
      if (!live() || version !== generation) {
        return;
      }
      onConnected?.();
      mode = page.mode;
      position.library = page.library;
      showLocation();
      for (const item of page.items) {
        if (seen.has(item.key)) {
          continue;
        }
        seen.add(item.key);
        showRow(item, page.library);
      }
      next = page.nextStart;
      more.hidden = next === null;
      status.textContent =
        seen.size || next !== null
          ? ''
          : query
            ? t('No matching items.', '没有找到符合条件的条目。')
            : collection
              ? t('This collection has no items.', '这个分类中还没有文献。')
              : t('Your Zotero library has no items.', '这个 Zotero 资料库中还没有文献。');
    } catch (error) {
      if (!live() || version !== generation) {
        return;
      }
      if (!start && isConnectionError(error)) {
        const probe = ++probeVersion;
        const check = await api('zotero.status', {}).catch(() => null);
        if (!live() || probe !== probeVersion) {
          return;
        }
        await enterOffline({
          mode: check?.mode ?? mode ?? 'desktop',
          detail: check?.detail ?? message(error),
          linkedIds: check?.linkedDocIds ?? []
        });
        return;
      }
      status.textContent = problem(error);
      if (start) {
        more.hidden = false;
      }
    } finally {
      if (live() && version === generation) {
        result.setAttribute('aria-busy', 'false');
      }
    }
  }
  async function loadCollections() {
    if (offline) {
      return;
    }
    const version = ++collectionRequest;
    try {
      const data = await api('zotero.collections', { library: position.library });
      if (
        !live() ||
        version !== collectionRequest ||
        offline ||
        (position.library && data.library !== position.library)
      ) {
        return;
      }
      collections = data.collections;
      scopeError = '';
      scope.replaceChildren(all, ...collectionOptions(collections));
      scope.value = position.collection;
      if (scope.selectedIndex < 0) {
        scope.value = '';
        position.collection = '';
        await loadItems();
      }
      showLocation();
    } catch (error) {
      if (live() && version === collectionRequest && !offline) {
        scopeError = problem(error);
        showLocation();
      }
    }
  }
  async function start(reset: boolean, fromReconnect = false) {
    clearTimeout(searchTimer);
    if (reset) {
      position.library = undefined;
      localDocs = undefined;
    }
    const version = ++probeVersion;
    ++generation;
    ++collectionRequest;
    ++opening;
    if (offline && reconnectBtn?.isConnected) {
      reconnectBtn.disabled = true;
      reconnectBtn.setAttribute('aria-busy', 'true');
      reconnectBtn.replaceChildren(icon('refresh', 14), t('Reconnecting…', '正在重连…'));
    } else {
      more.hidden = true;
      result.replaceChildren();
      status.textContent = t('Checking Zotero connection…', '正在检查 Zotero 连接…');
      result.setAttribute('aria-busy', 'true');
    }
    try {
      const check = await api('zotero.status', {});
      if (!live() || version !== probeVersion) {
        return;
      }
      mode = check.mode;
      if (!check.connected) {
        await enterOffline(
          { mode: check.mode, detail: check.detail, linkedIds: check.linkedDocIds ?? [] },
          fromReconnect
        );
        return;
      }
      offline = undefined;
      reconnectBtn = undefined;
      scope.disabled = false;
      scopeError = '';
      onConnected?.();
      void loadItems();
      void loadCollections();
    } catch (error) {
      if (live() && version === probeVersion) {
        await enterOffline(
          { mode: mode ?? 'desktop', detail: message(error), linkedIds: offline?.linkedIds ?? [] },
          fromReconnect
        );
      }
    }
  }
  function changingFilters() {
    clearTimeout(searchTimer);
    ++generation;
    ++opening;
    next = null;
    more.hidden = true;
    result.replaceChildren();
    status.textContent = t('Searching…', '正在搜索…');
  }
  search.addEventListener('input', () => {
    position.query = search.value;
    if (offline) {
      renderOffline();
      return;
    }
    changingFilters();
    searchTimer = setTimeout(() => {
      void loadItems();
    }, 180);
  });
  scope.addEventListener('change', () => {
    if (offline) {
      return;
    }
    changingFilters();
    position.collection = scope.value;
    showLocation();
    void loadItems();
  });
  function returnedFromZotero() {
    if (live()) {
      void start(true);
    }
  }
  panel.addEventListener('click', event => {
    const link = event.target instanceof Element && event.target.closest('a');
    if (link && (link.protocol === 'zotero:' || link.hostname === 'www.zotero.org')) {
      window.addEventListener('focus', returnedFromZotero, { once: true });
    }
  });
  void start(false);
  return () => {
    clearTimeout(searchTimer);
    window.removeEventListener('focus', returnedFromZotero);
  };
}
