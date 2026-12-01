import { signal } from '@preact/signals';
import type {
  WatchlistEntry,
  WatchlistItem,
  WatchlistScope
} from '../../shared/deep-search-types.js';
import type { ArxivFormat, GraphPaper } from '../../shared/types.js';
import { api, isZhLocale, message, readerLabel as t, toast } from '../ui.js';
import { formatSourceName, saveGraphPaper } from './paper-intake.js';
import type { ResearchShellContext } from './state.js';

export interface WatchlistCallbacks {
  shell: () => ResearchShellContext | undefined;
  currentQuery: () => string;
  currentScope?: () => WatchlistScope;
  onClose: () => void;
  onUnreadChange: (count: number) => void;
  onPaperSaved?: (paper: GraphPaper, docId: string) => void;
}
export interface WatchlistState {
  open: boolean;
  entries: WatchlistEntry[];
  expanded: string[];
  savingIds: string[];
  busy: boolean;
  queryInput: string;
  statusText: string;
  statusState: string;
}

const STATUS_CLS: Record<string, string> = { failed: 'text-danger', partial_failure: 'text-warn' };
export const statusColor = (s: string): string => STATUS_CLS[s] ?? 'text-muted';
export const scopeSig = (s?: WatchlistScope): string =>
  JSON.stringify([s?.hardFilters ?? null, s?.preferences ?? null, s?.uninheritedCriteria ?? null]);

export function formatCursors(e: WatchlistEntry): string {
  const by = e.cursorsBySource;
  if (by && e.sources.length > 1) {
    const vals = e.sources.map(s => by[s] ?? e.cursorDate);
    if (new Set(vals).size > 1) {
      return e.sources.map((s, i) => `${formatSourceName(s)} ${vals[i]}`).join(' · ');
    }
  }
  return t(`Cursor ${e.cursorDate}`, `游标 ${e.cursorDate}`);
}

function checkMsg(state: string, degraded: readonly string[], n: number): string {
  const f = [...new Set(degraded)].map(formatSourceName).join(isZhLocale() ? '、' : ', ');
  if (state === 'failed') {
    return t(
      `Check failed (${f || 'sources'}). Cursors unchanged — retry when sources recover.`,
      `检查失败（${f || '数据源'}）。游标未推进，请稍后重试。`
    );
  }
  if (state === 'partial_failure' || degraded.length > 0) {
    return n > 0
      ? t(
          `Partial check: found ${n} new paper(s); ${f} failed (cursor held) — retry to catch missed items.`,
          `部分完成：发现 ${n} 篇新文献；${f} 失败（游标已保留），可重试补取遗漏文献。`
        )
      : t(
          `Partial check: ${f} failed (cursor held) — retry to check missed sources.`,
          `部分完成：${f} 失败（游标已保留），可重试补查失败源。`
        );
  }
  return n > 0
    ? t(`Found ${n} new paper(s).`, `发现 ${n} 篇新文献。`)
    : t('Up to date: no new papers since cursor.', '已是最新，游标后暂无新文献。');
}

export class WatchlistStore {
  readonly state = signal<WatchlistState>({
    open: false,
    entries: [],
    expanded: [],
    savingIds: [],
    busy: false,
    queryInput: '',
    statusText: '',
    statusState: ''
  });
  private mounted = true;
  private ver = 0;
  constructor(readonly cb: WatchlistCallbacks) {}

  patch = (next: Partial<WatchlistState>): void => {
    this.state.value = { ...this.state.value, ...next };
  };
  private setEntries(entries: WatchlistEntry[], extra?: Partial<WatchlistState>): void {
    this.patch({ entries, ...extra });
    this.cb.onUnreadChange(entries.reduce((sum, e) => sum + e.unread.length, 0));
  }
  isOpen = (): boolean => this.state.value.open;
  unmount = (): void => {
    this.mounted = false;
  };
  open = (): void => {
    if (!this.state.value.open) {
      this.patch({ open: true });
      void this.refresh();
    }
  };
  close = (): void => {
    if (this.state.value.open) {
      this.patch({ open: false });
      this.cb.onClose();
    }
  };
  toggleExpanded(id: string): void {
    const cur = this.state.value.expanded;
    this.patch({ expanded: cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id] });
  }
  openPaper = (docId: string): void => {
    void this.cb
      .shell()
      ?.inspectInReader({ docId, page: 1 })
      .catch(e => toast(message(e)));
  };
  attachFloatBar(row: HTMLElement, paper: GraphPaper): void {
    this.cb.shell()?.paperFloatBar?.attach(row, {
      paper,
      onSaved: doc => {
        this.syncPaperInLibrary(paper.id, true, doc.id);
        this.cb.onPaperSaved?.(paper, doc.id);
      }
    });
  }
  async refresh(): Promise<void> {
    if (this.state.value.busy) {
      return;
    }
    const v = ++this.ver;
    try {
      const { entries } = await api('watchlist.list', {});
      if (this.mounted && v === this.ver) {
        this.setEntries(entries);
      }
    } catch (err) {
      if (this.mounted && v === this.ver && this.isOpen()) {
        this.patch({ statusText: message(err) });
      }
    }
  }
  async watchQuery(rawQuery: string, clearInput = false, scope?: WatchlistScope): Promise<void> {
    const query = rawQuery.trim();
    if (!query || this.state.value.busy) {
      return;
    }
    const hit = this.state.value.entries.find(
      e => e.kind === 'topic' && e.query.trim().toLowerCase() === query.toLowerCase()
    );
    if (hit && (!scope || scopeSig(hit) === scopeSig(scope))) {
      toast(t('Already in Watchlist.', '该检索已在 Watchlist 中。'));
      return;
    }
    await this.runAction(async () => {
      const scopeFields = scope
        ? {
            hardFilters: scope.hardFilters ?? {},
            preferences: scope.preferences ?? [],
            uninheritedCriteria: scope.uninheritedCriteria ?? []
          }
        : undefined;
      const { entry } = await api('watchlist.save', {
        ...(hit && { id: hit.id }),
        kind: 'topic' as const,
        label: query.slice(0, 120),
        query,
        ...scopeFields
      });
      if (!this.mounted) {
        return;
      }
      const upd = t('Updated Watchlist scope.', '已更新 Watchlist 追踪范围。');
      const add = t(
        'Saved to Watchlist (zero-token tracking).',
        '已加入 Watchlist（零 Token 增量追踪）。'
      );
      this.setEntries([entry, ...this.state.value.entries.filter(e => e.id !== entry.id)], {
        statusState: '',
        statusText: hit ? upd : add,
        ...(clearInput && { queryInput: '' })
      });
      toast(hit ? upd : t('Added to Watchlist.', '已加入 Watchlist。'));
    });
  }
  syncPaperInLibrary(paperId: string, inLib: boolean, docId?: string): void {
    let changed = false;
    const hit = (it: WatchlistItem) =>
      Boolean((paperId && it.paper.id === paperId) || (docId && it.paper.docId === docId));
    const entries = this.state.value.entries.map(e => {
      if (!e.unread.some(hit)) {
        return e;
      }
      changed = true;
      const unread = e.unread.map(it =>
        hit(it)
          ? { ...it, paper: { ...it.paper, inLibrary: inLib, docId: inLib ? docId : undefined } }
          : it
      );
      return { ...e, unread };
    });
    if (changed) {
      this.patch({ entries });
    }
  }
  check(id?: string): Promise<void> {
    this.patch({
      statusState: '',
      statusText: t('Checking for new papers (zero tokens)…', '正在零 Token 增量检查新文献…')
    });
    return this.runAction(async () => {
      const res = await api('watchlist.check', id ? { id } : {});
      if (!this.mounted) {
        return;
      }
      const exp = new Set(this.state.value.expanded);
      for (const e of res.entries) {
        if (e.unread.length && (!id || e.id === id)) {
          exp.add(e.id);
        }
      }
      const st = res.status ?? (res.degraded.length ? 'partial_failure' : 'up_to_date');
      this.setEntries(res.entries, {
        expanded: [...exp],
        statusState: st,
        statusText: checkMsg(st, res.degraded, res.newItemsCount)
      });
    });
  }
  mutateEntry(id: string, remove: boolean): Promise<void> {
    return this.runAction(async () => {
      let next: WatchlistEntry[];
      if (remove) {
        await api('watchlist.delete', { id });
        next = this.state.value.entries.filter(x => x.id !== id);
      } else {
        const { entry } = await api('watchlist.markRead', { id });
        next = this.state.value.entries.map(x => (x.id === id ? entry : x));
      }
      if (this.mounted) {
        this.setEntries(next, { expanded: this.state.value.expanded.filter(x => x !== id) });
      }
    });
  }
  async saveItemPaper(item: WatchlistItem, arxivFormat?: ArxivFormat): Promise<void> {
    const p = item.paper;
    if (this.state.value.savingIds.includes(p.id)) {
      return;
    }
    const [prevIn, prevDoc] = [Boolean(p.inLibrary), p.docId];
    this.patch({ savingIds: [...this.state.value.savingIds, p.id] });
    this.syncPaperInLibrary(p.id, true, prevDoc);
    try {
      const doc = await saveGraphPaper(p, { mode: 'auto', arxivFormat }, this.cb.shell());
      if (!this.mounted) {
        return;
      }
      this.syncPaperInLibrary(p.id, true, doc.id);
      this.cb.onPaperSaved?.(p, doc.id);
    } catch (err) {
      if (!this.mounted) {
        return;
      }
      this.syncPaperInLibrary(p.id, prevIn, prevDoc);
      toast(message(err));
    } finally {
      if (this.mounted) {
        this.patch({ savingIds: this.state.value.savingIds.filter(x => x !== p.id) });
      }
    }
  }
  private async runAction(fn: () => Promise<void>): Promise<void> {
    if (this.state.value.busy) {
      return;
    }
    ++this.ver;
    this.patch({ busy: true });
    try {
      await fn();
    } catch (err) {
      if (this.mounted) {
        const text = message(err);
        this.patch({ statusState: 'failed', statusText: text });
        toast(text);
      }
    } finally {
      if (this.mounted) {
        this.patch({ busy: false });
      }
    }
  }
}
