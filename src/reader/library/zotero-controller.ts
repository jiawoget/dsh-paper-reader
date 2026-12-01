import { signal } from '@preact/signals';
import { getErrorCode, type ErrorCode } from '../../shared/errors.js';
import type * as T from '../../shared/types.js';
import { isZoteroConnectionError, zoteroBrowseProblem } from '../error-messages.js';
import { api, message, readerLabel as t, safeWeb } from '../ui.js';

export type Mode = 'web' | 'desktop';
type ReadFn = (o: T.OpenDocument) => Promise<void>;
type RowIssue = { key: string; text: string; url?: string; label?: string; busy?: boolean };
type Slot = 'probe' | 'browse' | 'cols' | 'open' | 'focus';
export type ZoteroBrowsePosition = { collection: string; query: string; library?: string };
export type OfflineState = { mode: Mode; detail: string; code?: ErrorCode; linkedIds: string[] };
export type ZoteroHost = {
  position: ZoteroBrowsePosition;
  onRead: ReadFn;
  onSettings: () => void;
  onConnected: () => void;
  onOpenLocal: () => void;
};
const EMPTY: Partial<ZoteroState> = { nextStart: null, items: [], rowIssue: null };
const initSt = (p: ZoteroBrowsePosition) => ({
  nextStart: null as number | null,
  items: [] as T.ZoteroItem[],
  rowIssue: null as RowIssue | null,
  query: p.query,
  collection: p.collection,
  collections: [] as T.Collection[],
  status: '',
  busy: false,
  mode: undefined as Mode | undefined,
  scopeError: '',
  offline: null as OfflineState | null,
  focusSeq: 0
});
export type ZoteroState = ReturnType<typeof initSt>;

export function collectionOpts(cols: readonly T.Collection[]) {
  const map = new Map(cols.map(x => [x.key, x]));
  return cols
    .map(c => {
      const path = [c.name];
      const seen = new Set([c.key]);
      for (let p = map.get(c.parentCollection ?? ''); p && !seen.has(p.key);) {
        path.unshift(p.name);
        seen.add(p.key);
        p = map.get(p.parentCollection ?? '');
      }
      return { key: c.key, label: path.join(' / ') };
    })
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

export function cachedMeta(doc: T.DocumentInfo, linked: boolean): string {
  if (doc.kind === 'abstract') {
    return t('Metadata only · reconnect for full text', '仅题录摘要 · 需重连获取全文');
  }
  const raw = doc.meta?.lastPage || Number(localStorage.getItem('reader.page.' + doc.id)) || 0;
  const page = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  const frac = doc.meta?.pageCount ? `${page}/${doc.meta.pageCount}` : String(page);
  const kind = linked ? t('Zotero copy', 'Zotero 已存副本') : t('Local copy', '本机已存副本');
  return page ? `${kind} · ${t(`p. ${frac}`, `第 ${frac} 页`)}` : kind;
}

export function pickLocalCopies(docs: T.DocumentInfo[], ids: readonly string[], q: string) {
  const rank = new Map(ids.map((id, i) => [id, i]));
  const prio = (d: T.DocumentInfo) => {
    const k = rank.has(d.id);
    return (k ? 0 : 4) + (!k && d.isSample ? 2 : 0) + (d.kind === 'abstract' ? 1 : 0);
  };
  const ndl = q.trim().toLowerCase();
  const hit = (d: T.DocumentInfo) =>
    !ndl ||
    [d.paperTitle, d.title, d.authors, d.doi, d.url].some(v => v?.toLowerCase().includes(ndl));
  const r = (id: string) => rank.get(id) ?? -1;
  const cmp = (a: T.DocumentInfo, b: T.DocumentInfo) =>
    prio(a) - prio(b) ||
    (b.meta?.lastOpenedAt ?? 0) - (a.meta?.lastOpenedAt ?? 0) ||
    (r(a.id) >= 0 ? r(a.id) - r(b.id) : (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return docs.filter(hit).sort(cmp).slice(0, 5);
}

const emptyMsg = (q: string, col: string) => {
  if (q) {
    return t('No matching items.', '没有找到符合条件的条目。');
  }
  return col
    ? t('This collection has no items.', '这个分类中还没有文献。')
    : t('Your Zotero library has no items.', '这个 Zotero 资料库中还没有文献。');
};

async function resolveItem(it: T.ZoteroItem, lib: string, s: AbortSignal, read: ReadFn) {
  let orig: string | undefined;
  const fail = (text: string, url?: string, label?: string) => ({ key: it.key, text, url, label });
  try {
    const d = await api('zotero.open', { key: it.key, library: lib }, false, s);
    if (d.kind === 'unavailable') {
      const msg = t(
        'No readable full text is available for this item. ',
        '这条文献没有可在此阅读的全文。 '
      );
      return fail(msg, d.zoteroUrl, t('View item in Zotero', '在 Zotero 查看条目'));
    }
    let opened: T.OpenDocument;
    if (d.kind === 'document') {
      opened = d;
    } else {
      orig = safeWeb(d.url);
      if (!orig) {
        throw Error(t('The item has no web address.', '这条文献没有网页地址。'));
      }
      opened = await api('web.open', { url: orig }, false, s);
      await api('zotero.link', { key: it.key, docId: opened.doc.id, library: lib }, false, s);
    }
    if (!s.aborted) {
      await read(opened);
    }
    return null;
  } catch (err) {
    if (s.aborted) {
      return null;
    }
    const text = `${orig ? message(err) : zoteroBrowseProblem(err)} `;
    return fail(text, orig, orig ? t('Open original page', '打开原网页') : undefined);
  }
}

export class ZoteroController {
  readonly st;
  private acs = new Map<Slot, AbortController>();
  private timer?: ReturnType<typeof setTimeout>;
  constructor(public host: ZoteroHost) {
    this.st = signal(initSt(host.position));
  }
  private patch = (n: Partial<ZoteroState>) => {
    this.st.value = { ...this.st.peek(), ...n };
  };
  private abort = (...ks: Slot[]) => ks.forEach(k => this.acs.get(k)?.abort());
  private sig(k: Slot) {
    this.acs.get(k)?.abort();
    const ac = new AbortController();
    this.acs.set(k, ac);
    return ac.signal;
  }
  private goOffline(err: unknown, chk?: T.ZoteroStatus | null, focus = false) {
    const c = this.st.peek();
    const mode = chk?.mode ?? c.mode ?? 'desktop';
    const offline: OfflineState = {
      mode,
      detail: chk?.detail ?? message(err),
      code: chk ? chk.code : getErrorCode(err),
      linkedIds: chk?.linkedDocIds ?? c.offline?.linkedIds ?? []
    };
    const focusSeq = c.focusSeq + (focus ? 1 : 0);
    this.patch({ ...EMPTY, mode, offline, status: '', busy: false, focusSeq });
  }
  dispose() {
    clearTimeout(this.timer);
    this.acs.forEach(a => a.abort());
    this.acs.clear();
  }
  watchReturn = () => {
    const opts = { once: true, signal: this.sig('focus') };
    window.addEventListener('focus', () => void this.start(true), opts);
  };
  async loadItems(start: number | null = 0) {
    const { query, collection: col, offline } = this.st.peek();
    if (start === null || offline) {
      return;
    }
    const s = this.sig('browse');
    const q = query.trim();
    const pos = this.host.position;
    const status = t('Loading Zotero items…', '正在读取 Zotero 条目…');
    this.patch({ ...(start ? {} : EMPTY), status, busy: true });
    try {
      const req = { query: q, collection: col || undefined, start, library: pos.library };
      const pg = await api('zotero.browse', req, false, s);
      if (s.aborted) {
        return;
      }
      this.host.onConnected();
      pos.library = pg.library;
      const prev = start ? this.st.peek().items : [];
      const seen = new Set(prev.map(x => x.key));
      const items = [...prev, ...pg.items.filter(x => !seen.has(x.key))];
      const msg = items.length || pg.nextStart !== null ? '' : emptyMsg(q, col);
      this.patch({ mode: pg.mode, items, nextStart: pg.nextStart, status: msg, busy: false });
    } catch (err) {
      if (!s.aborted) {
        await this.onBrowseErr(err, start);
      }
    }
  }
  private async onBrowseErr(err: unknown, start: number) {
    if (!start && isZoteroConnectionError(err)) {
      const s = this.sig('probe');
      const chk = await api('zotero.status', {}, false, s).catch(() => null);
      return s.aborted ? undefined : this.goOffline(err, chk);
    }
    this.patch({ status: zoteroBrowseProblem(err), busy: false });
  }
  private async loadCols() {
    const s = this.sig('cols');
    const pos = this.host.position;
    try {
      const res = await api('zotero.collections', { library: pos.library }, false, s);
      const cur = this.st.peek();
      if (s.aborted || cur.offline || (pos.library && res.library !== pos.library)) {
        return;
      }
      this.patch({ collections: res.collections, scopeError: '' });
      if (cur.collection && !res.collections.some(x => x.key === cur.collection)) {
        this.filter('collection', '');
      }
    } catch (err) {
      if (!s.aborted && !this.st.peek().offline) {
        this.patch({ scopeError: zoteroBrowseProblem(err) });
      }
    }
  }
  async start(reset: boolean, reconnect = false) {
    this.dispose();
    if (reset) {
      this.host.position.library = undefined;
    }
    const s = this.sig('probe');
    const init = { ...EMPTY, status: t('Checking Zotero connection…', '正在检查 Zotero 连接…') };
    this.patch({ ...(this.st.peek().offline ? {} : init), busy: true });
    try {
      const chk = await api('zotero.status', {}, false, s);
      if (s.aborted) {
        return;
      }
      if (!chk.connected) {
        return this.goOffline(null, chk, reconnect);
      }
      this.patch({ mode: chk.mode, offline: null, scopeError: '' });
      this.host.onConnected();
      void this.loadItems(0);
      void this.loadCols();
    } catch (err) {
      if (!s.aborted) {
        this.goOffline(err, null, reconnect);
      }
    }
  }
  filter(key: 'query' | 'collection', val: string, delay = 0) {
    const off = Boolean(this.st.peek().offline);
    if (off && key === 'collection') {
      return;
    }
    this.host.position[key] = val;
    if (off) {
      return this.patch({ [key]: val });
    }
    clearTimeout(this.timer);
    this.abort('browse', 'open');
    this.patch({ ...EMPTY, [key]: val, status: t('Searching…', '正在搜索…') });
    this.timer = delay ? setTimeout(() => void this.loadItems(0), delay) : undefined;
    if (!delay) {
      void this.loadItems(0);
    }
  }
  async openRow(item: T.ZoteroItem) {
    const s = this.sig('open');
    this.patch({ rowIssue: { key: item.key, text: t('Opening…', '正在打开…'), busy: true } });
    const res = await resolveItem(item, this.host.position.library ?? '', s, this.host.onRead);
    if (!s.aborted) {
      this.patch({ rowIssue: res });
    }
  }
}
