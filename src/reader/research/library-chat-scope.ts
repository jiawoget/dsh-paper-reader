import type { ChatScopeBranch, ChatTurn } from '../../shared/library-chat-branches.js';
import { filterDocsByQuery } from '../../shared/library-relevance.js';
import type { DocumentInfo, TopicRecord } from '../../shared/types.js';
import { abstractOnlyLabel } from '../abstract-attach.js';
import { readerLabel as t, toast } from '../ui.js';
import { researchText } from './labels.js';

export interface ScopeSavedState {
  selectedIds: string[];
  filter: string;
  open: boolean;
  collapsedSections: string[];
  collapsedGroups: string[];
  scrollTop: number;
}
export interface SavedLibraryChatState {
  branches?: ChatScopeBranch[];
  activeScopeKey?: string;
  turns?: ChatTurn[];
  draft: string;
  logScrollTop: number;
  scope: ScopeSavedState;
}
export interface ScopeGroup {
  id: string;
  label: string;
  docs: DocumentInfo[];
}
export interface ScopeSection {
  id: string;
  label: string;
  groups: ScopeGroup[];
}

export const SCOPE_OVERLAY_BP = 1220;
export const SMART_CAP = 30;
export const PAGE_SIZE = 30;
export const MAX_SCOPE = 30;
export const EMPTY_SCOPE: ScopeSavedState = {
  selectedIds: [],
  filter: '',
  open: true,
  collapsedSections: [],
  collapsedGroups: [],
  scrollTop: 0
};

const grp = (id: string, label: string, docs: DocumentInfo[]): ScopeGroup => ({ id, label, docs });
const keep = (groups: ScopeGroup[]) => groups.filter(g => g.docs.length > 0);

export function buildScopeSections(
  docs: readonly DocumentInfo[],
  topics: readonly TopicRecord[]
): ScopeSection[] {
  const topicGroups: ScopeGroup[] = [];
  for (const tp of topics) {
    const key = (tp.tag || tp.name).toLocaleLowerCase();
    const list = key
      ? docs.filter(d => (d.meta?.tags ?? []).some(x => x.toLocaleLowerCase() === key))
      : [];
    if (list.length) {
      topicGroups.push(grp(`topic:${tp.id}`, tp.name, list));
    }
  }
  const byTag = new Map<string, DocumentInfo[]>();
  const untagged: DocumentInfo[] = [];
  for (const d of docs) {
    const tags = (d.meta?.tags ?? []).filter(x => Boolean(x) && !/^screen:/i.test(x));
    if (!tags.length) {
      untagged.push(d);
    }
    for (const tag of tags) {
      const list = byTag.get(tag) ?? [];
      list.push(d);
      byTag.set(tag, list);
    }
  }
  const tagGroups = [...byTag.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([tag, list]) => grp(`tag:${tag}`, tag, list));
  if (untagged.length) {
    tagGroups.push(grp('tag:__untagged__', t('Untagged', '未分类'), untagged));
  }
  const full = docs.filter(d => d.kind !== 'abstract');
  const abs = docs.filter(d => d.kind === 'abstract');
  const starred = docs.filter(d => Boolean(d.meta?.starred));
  const read = docs.filter(d => d.meta?.status === 'done' || d.meta?.status === 'reading');
  const unread = docs.filter(d => !d.meta?.status || d.meta.status === 'unread');
  return [
    { id: 'topics', label: researchText.lcTopicsSection(), groups: topicGroups },
    { id: 'tags', label: t('Collection / Tag', '课题 / 标签'), groups: tagGroups },
    {
      id: 'completeness',
      label: t('Text Completeness', '文本完整度'),
      groups: keep([
        grp('kind:full', t('Full text PDF', '全文 PDF'), full),
        grp('kind:abstract', abstractOnlyLabel(), abs)
      ])
    },
    {
      id: 'status',
      label: t('Reading Status', '阅读状态'),
      groups: keep([
        grp('status:starred', t('Starred', '星标'), starred),
        grp('status:read', t('Read', '已读'), read),
        grp('status:unread', t('Unread', '未读'), unread)
      ])
    }
  ];
}

export class LibraryChatScope {
  docs: DocumentInfo[] = [];
  topics: TopicRecord[] = [];
  selected = new Set<string>();
  collapsedSections = new Set<string>();
  collapsedGroups = new Set<string>();
  groupLimits = new Map<string, number>();
  filter = '';
  open = innerWidth > SCOPE_OVERLAY_BP;
  restoredScroll?: number;
  bodyEl: HTMLElement | null = null;
  private initialized = false;
  private autoCollapsed = false;

  constructor(private readonly onChange: () => void) {}

  notify = () => this.onChange();
  selectedDocs = () => this.docs.filter(d => this.selected.has(d.id));
  filteredDocs = () => (this.filter.trim() ? filterDocsByQuery(this.filter, this.docs) : this.docs);

  setSelectedIds(ids: readonly string[]): void {
    const valid = new Set(this.docs.map(d => d.id));
    this.selected = new Set(ids.filter(id => valid.has(id)));
    this.onChange();
  }
  private applyAutoCollapse(docs: DocumentInfo[]): void {
    if (this.autoCollapsed || docs.length <= 30) {
      return;
    }
    this.autoCollapsed = true;
    const sections = buildScopeSections(docs, this.topics);
    this.collapsedSections.add('completeness');
    this.collapsedSections.add('status');
    if (sections[0].groups.length > 0) {
      this.collapsedSections.add('tags');
    }
    for (const g of sections.flatMap(s => s.groups)) {
      if (g.docs.length > 25) {
        this.collapsedGroups.add(g.id);
      }
    }
  }
  setDocs(docs: DocumentInfo[], initTopic?: string, topics?: TopicRecord[]): void {
    this.docs = docs;
    if (topics) {
      this.topics = topics;
    }
    if (!this.initialized) {
      this.initialized = true;
      const scoped = initTopic ? docs.filter(d => d.meta?.tags?.includes(initTopic)) : [];
      this.selected = new Set((scoped.length ? scoped : docs).map(d => d.id));
    } else {
      const valid = new Set(docs.map(d => d.id));
      this.selected = new Set([...this.selected].filter(id => valid.has(id)));
    }
    this.applyAutoCollapse(docs);
    this.onChange();
  }
  removeDoc(docId: string): void {
    this.docs = this.docs.filter(d => d.id !== docId);
    this.selected.delete(docId);
    this.onChange();
  }
  saveState = (): ScopeSavedState => ({
    selectedIds: [...this.selected],
    filter: this.filter,
    open: this.open,
    collapsedSections: [...this.collapsedSections],
    collapsedGroups: [...this.collapsedGroups],
    scrollTop: this.bodyEl?.scrollTop ?? 0
  });
  restoreState(s: ScopeSavedState): void {
    this.initialized = this.autoCollapsed = true;
    this.selected = new Set(s.selectedIds ?? []);
    this.filter = s.filter ?? '';
    this.open = Boolean(s.open);
    this.collapsedSections = new Set(s.collapsedSections ?? []);
    this.collapsedGroups = new Set(s.collapsedGroups ?? []);
    this.restoredScroll = s.scrollTop ?? 0;
  }
  smart(kind: 'top' | 'starred' | 'included'): void {
    let list: DocumentInfo[];
    if (kind === 'top') {
      list = this.filteredDocs();
    } else if (kind === 'starred') {
      list = this.docs.filter(d => Boolean(d.meta?.starred));
    } else {
      list = this.docs.filter(d => (d.meta?.tags ?? []).some(x => /^screen:yes$/i.test(x)));
    }
    const ids = list.slice(0, SMART_CAP).map(d => d.id);
    if (!ids.length) {
      toast(researchText.lcSmartEmpty());
      return;
    }
    this.selected = new Set(ids);
    this.onChange();
    toast(researchText.lcSmartSelected(ids.length));
  }
  toggleIds(ids: readonly string[], on: boolean): void {
    for (const id of ids) {
      if (on) {
        this.selected.add(id);
      } else {
        this.selected.delete(id);
      }
    }
    this.onChange();
  }
  toggleCollapse(set: Set<string>, id: string): void {
    if (set.has(id)) {
      set.delete(id);
    } else {
      set.add(id);
    }
    this.onChange();
  }
  syncViewport(prevWidth: number): boolean {
    if (prevWidth > SCOPE_OVERLAY_BP && innerWidth <= SCOPE_OVERLAY_BP && this.open) {
      this.open = false;
      return true;
    }
    if (prevWidth <= SCOPE_OVERLAY_BP && innerWidth > SCOPE_OVERLAY_BP && !this.open) {
      this.open = true;
      return true;
    }
    return false;
  }
}
