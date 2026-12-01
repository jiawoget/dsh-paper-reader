import type {
  LibraryChatMessage,
  LibraryChatPreset,
  LibraryChatSource,
  LibraryCitationRef
} from './research-types.js';
import type { DocumentInfo } from './types.js';

interface SavedNoteRef {
  noteId: string;
  updatedAt: string;
  docId: string;
  page: number;
}
export interface ChatTurn {
  id: string;
  question: string;
  preset?: LibraryChatPreset;
  answer: string;
  citations: LibraryCitationRef[];
  usedDocIds: string[];
  usedAbstractOnlyIds: string[];
  scopeDocIds: string[];
  sources: LibraryChatSource[];
  truncatedCount: number;
  stopped?: boolean;
  targetDocId?: string;
  savedNote?: SavedNoteRef;
}
export interface ChatScopeBranch {
  key: string;
  scopeDocIds: string[];
  turns: ChatTurn[];
  updatedAt: number;
}
interface NoteSourceEntry {
  docId: string;
  title: string;
  kind: 'fulltext' | 'abstract';
  pages: number[];
}

const cmpId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const canonicalScopeDocIds = (ids: readonly string[]): string[] =>
  [...new Set(ids.map(id => id.trim()).filter(Boolean))].sort(cmpId);
const scopeKeyFor = (ids: readonly string[]): string => canonicalScopeDocIds(ids).join('\u001f');

export function filterHistoryByScope(
  history: readonly LibraryChatMessage[],
  effectiveDocIds: readonly string[],
  allowUntagged: boolean
): LibraryChatMessage[] {
  const allowed = new Set(canonicalScopeDocIds(effectiveDocIds));
  const out: LibraryChatMessage[] = [];
  const ok = (m: LibraryChatMessage) =>
    m.scopeDocIds === undefined
      ? allowUntagged
      : m.scopeDocIds.length > 0 && m.scopeDocIds.every(id => allowed.has(id));
  for (let i = 0; i < history.length; i++) {
    const cur = history[i];
    const next = history[i + 1];
    if (cur.role === 'user' && next?.role === 'assistant') {
      if (ok(cur) && ok(next)) {
        out.push(
          { role: 'user', content: cur.content },
          { role: 'assistant', content: next.content }
        );
      }
      i++;
    } else if (ok(cur)) {
      out.push({ role: cur.role, content: cur.content });
    }
  }
  return out;
}

export function buildScopedHistory(
  turns: readonly ChatTurn[],
  effectiveDocIds: readonly string[],
  maxTurns = 5
): LibraryChatMessage[] {
  const allowed = new Set(canonicalScopeDocIds(effectiveDocIds));
  return turns
    .filter(x => x.scopeDocIds.length > 0 && x.scopeDocIds.every(id => allowed.has(id)))
    .slice(-maxTurns)
    .flatMap(x => [
      { role: 'user' as const, content: x.question, scopeDocIds: [...x.scopeDocIds] },
      { role: 'assistant' as const, content: x.answer, scopeDocIds: [...x.scopeDocIds] }
    ]);
}

const cloneTurn = (t: ChatTurn, fb: readonly string[]): ChatTurn => ({
  ...t,
  citations: (t.citations ?? []).map(c => ({ ...c })),
  usedDocIds: [...(t.usedDocIds ?? [])],
  usedAbstractOnlyIds: [...(t.usedAbstractOnlyIds ?? [])],
  scopeDocIds: canonicalScopeDocIds(
    Array.isArray(t.scopeDocIds) && t.scopeDocIds.length
      ? t.scopeDocIds
      : t.usedDocIds?.length
        ? t.usedDocIds
        : fb
  ),
  sources: Array.isArray(t.sources) ? t.sources.map(s => ({ ...s })) : [],
  savedNote: t.savedNote ? { ...t.savedNote } : undefined
});

export class LibraryChatBranchStore {
  private branches = new Map<string, ChatScopeBranch>();
  private activeKey = '';
  getActiveKey(): string {
    return this.activeKey;
  }
  getActiveTurns(): ChatTurn[] {
    return this.branches.get(this.activeKey)?.turns ?? [];
  }
  activateBranchKey(key: string): void {
    this.activeKey = key;
  }
  clearActive(): void {
    this.branches.delete(this.activeKey);
  }
  setActiveScope(docIds: readonly string[]): boolean {
    const next = scopeKeyFor(docIds);
    if (next === this.activeKey) {
      return false;
    }
    this.activeKey = next;
    return true;
  }
  recordTurn(branchDocIds: readonly string[], turn: ChatTurn): void {
    const scopeDocIds = canonicalScopeDocIds(branchDocIds);
    const key = scopeDocIds.join('\u001f');
    const existing = this.branches.get(key);
    if (existing) {
      existing.turns.push(turn);
      existing.updatedAt = Date.now();
    } else {
      this.branches.set(key, { key, scopeDocIds, turns: [turn], updatedAt: Date.now() });
    }
  }
  listSavedBranches(): ChatScopeBranch[] {
    return [...this.branches.values()]
      .filter(b => b.turns.length > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
  dropSavedNotes(drop: (docId: string) => boolean): boolean {
    let changed = false;
    for (const b of this.branches.values()) {
      for (const t of b.turns) {
        if (t.savedNote && drop(t.savedNote.docId)) {
          t.savedNote = undefined;
          changed = true;
        }
      }
    }
    return changed;
  }
  save(): { branches: ChatScopeBranch[]; activeScopeKey: string } {
    return {
      activeScopeKey: this.activeKey,
      branches: this.listSavedBranches().map(b => ({
        key: b.key,
        scopeDocIds: [...b.scopeDocIds],
        updatedAt: b.updatedAt,
        turns: b.turns.map(x => cloneTurn(x, b.scopeDocIds))
      }))
    };
  }
  restore(
    raw: { branches?: ChatScopeBranch[]; activeScopeKey?: string; turns?: ChatTurn[] },
    fallbackIds: readonly string[]
  ): void {
    this.branches.clear();
    const list = Array.isArray(raw.branches)
      ? raw.branches
      : Array.isArray(raw.turns) && raw.turns.length
        ? [
            {
              key: scopeKeyFor(fallbackIds),
              scopeDocIds: [...fallbackIds],
              turns: raw.turns,
              updatedAt: Date.now()
            }
          ]
        : [];
    for (const b of list) {
      if (!b || !Array.isArray(b.turns) || !b.turns.length) {
        continue;
      }
      const scopeDocIds = canonicalScopeDocIds(b.scopeDocIds ?? []);
      const key = scopeDocIds.join('\u001f');
      this.branches.set(key, {
        key,
        scopeDocIds,
        updatedAt: b.updatedAt ?? Date.now(),
        turns: b.turns.map(x => cloneTurn(x, scopeDocIds))
      });
    }
    this.activeKey = raw.activeScopeKey ?? scopeKeyFor(fallbackIds);
  }
}

export function resolveSaveCandidates(
  turn: Pick<ChatTurn, 'sources' | 'usedDocIds' | 'citations'>,
  allDocs: readonly DocumentInfo[],
  selectedDocs: readonly DocumentInfo[] = []
): DocumentInfo[] {
  const byId = new Map(allDocs.map(d => [d.id, d]));
  const ids = canonicalScopeDocIds([
    ...(turn.sources.length ? turn.sources.map(s => s.docId) : turn.usedDocIds),
    ...turn.citations.map(c => c.docId)
  ]);
  const found = ids.map(id => byId.get(id)).filter((d): d is DocumentInfo => Boolean(d));
  return (found.length ? found : [...selectedDocs]).sort(
    (a, b) => Number(a.kind === 'abstract') - Number(b.kind === 'abstract') || cmpId(a.id, b.id)
  );
}

export function buildCrossPaperNote(
  turn: Pick<
    ChatTurn,
    'question' | 'answer' | 'citations' | 'sources' | 'usedDocIds' | 'truncatedCount'
  >,
  target: DocumentInfo,
  zh: boolean
): { page: number; label: string; quote: string; text: string; sources: NoteSourceEntry[] } {
  const map = new Map(
    turn.sources.map(s => [
      s.docId,
      { docId: s.docId, title: s.title, kind: s.kind, pages: [] as number[] }
    ])
  );
  for (const c of turn.citations) {
    const entry = map.get(c.docId) ?? {
      docId: c.docId,
      title: c.title,
      kind: c.kind === 'abstract' ? 'abstract' : 'fulltext',
      pages: []
    };
    if (
      entry.kind !== 'abstract' &&
      typeof c.page === 'number' &&
      Number.isSafeInteger(c.page) &&
      c.page >= 1 &&
      !entry.pages.includes(c.page)
    ) {
      entry.pages.push(c.page);
    }
    map.set(c.docId, entry);
  }
  const sources = [...map.values()].map(s => ({
    ...s,
    pages: s.kind === 'abstract' ? [] : [...s.pages].sort((a, b) => a - b)
  }));
  const lines = sources.map(
    s =>
      `- ${s.title} — ${s.kind === 'abstract' ? (zh ? '仅摘要' : 'Abstract') : s.pages.length ? (zh ? `第 ${s.pages.join('、')} 页` : `p. ${s.pages.join(', ')}`) : zh ? '全文' : 'Full text'}`
  );
  const cap =
    turn.truncatedCount > 0
      ? zh
        ? `，已截断至 30 篇，另有 ${turn.truncatedCount} 篇未计入`
        : `, capped at 30; +${turn.truncatedCount} omitted`
      : '';
  const targetAbs = target.kind === 'abstract';
  const heading = zh
    ? `来源（${sources.length} 篇${cap}）：`
    : `Sources (${sources.length}${cap}):`;
  const page = targetAbs ? 1 : (sources.find(s => s.docId === target.id)?.pages[0] ?? 1);
  return {
    page,
    label: targetAbs
      ? zh
        ? '文献库对话 · 仅摘要'
        : 'Library Chat · Abstract only'
      : zh
        ? '文献库对话'
        : 'Library Chat',
    quote: turn.question.slice(0, 220),
    text: lines.length
      ? `${turn.answer.trimEnd()}\n\n---\n${heading}\n${lines.join('\n')}`
      : turn.answer,
    sources
  };
}

export function prepareTurnScope(
  selectedDocs: readonly DocumentInfo[],
  maxScope: number,
  question: string,
  preset?: LibraryChatPreset
) {
  const scopeIds = canonicalScopeDocIds(selectedDocs.map(d => d.id));
  const eff = selectedDocs.slice(0, maxScope);
  const usedIds = eff.map(d => d.id);
  const absIds = eff.filter(d => d.kind === 'abstract').map(d => d.id);
  const fallback: LibraryChatSource[] = eff.map(d => ({
    docId: d.id,
    kind: d.kind === 'abstract' ? 'abstract' : 'fulltext',
    title: d.paperTitle || d.title
  }));
  const truncatedCount = Math.max(0, selectedDocs.length - maxScope);
  const base = {
    id: crypto.randomUUID(),
    question,
    preset,
    usedDocIds: usedIds,
    usedAbstractOnlyIds: absIds,
    scopeDocIds: canonicalScopeDocIds(usedIds),
    sources: fallback
  };
  return {
    scopeIds,
    usedIds,
    makeCompleted(res: {
      answer: string;
      citations?: LibraryCitationRef[];
      usedDocIds?: string[];
      usedAbstractOnlyIds?: string[];
      scopeDocIds?: string[];
      sources?: LibraryChatSource[];
      truncatedCount?: number;
    }): ChatTurn {
      const used = res.usedDocIds ?? usedIds;
      return {
        ...base,
        answer: res.answer,
        citations: res.citations ?? [],
        usedDocIds: used,
        usedAbstractOnlyIds: res.usedAbstractOnlyIds ?? absIds,
        scopeDocIds: canonicalScopeDocIds(res.scopeDocIds ?? used),
        sources: res.sources ?? fallback,
        truncatedCount: res.truncatedCount ?? 0
      };
    },
    makeStopped(answer: string): ChatTurn {
      return { ...base, answer, citations: [], truncatedCount, stopped: true };
    }
  };
}
