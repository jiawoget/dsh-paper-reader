export interface ReviewCellDraft {
  value: string;
  reasoning?: string;
  baselineValue: string;
  baselineReasoning?: string;
  saveSeq: number;
  error?: string;
  saving?: boolean;
}

type DraftSnapshot = Pick<
  ReviewCellDraft,
  'value' | 'reasoning' | 'baselineValue' | 'baselineReasoning'
>;

export const reviewCellDraftKey = (tableId: string, docId: string, colId: string): string =>
  `${tableId}::${docId}::${colId}`;
const isSnapshotDirty = (d: DraftSnapshot): boolean =>
  d.value !== d.baselineValue || (d.reasoning ?? '') !== (d.baselineReasoning ?? '');
const toDraft = (d: DraftSnapshot, saveSeq: number, saving: boolean): ReviewCellDraft => ({
  value: d.value,
  ...(d.reasoning !== undefined ? { reasoning: d.reasoning } : {}),
  baselineValue: d.baselineValue,
  ...(d.baselineReasoning !== undefined ? { baselineReasoning: d.baselineReasoning } : {}),
  saveSeq,
  saving
});

export class ReviewCellDraftStore {
  private readonly drafts = new Map<string, ReviewCellDraft>();
  private readonly seqs = new Map<string, number>();

  private bumpSeq(key: string): number {
    const next = (this.seqs.get(key) ?? 0) + 1;
    this.seqs.set(key, next);
    return next;
  }
  private pruneIfClean(key: string, cur?: ReviewCellDraft): void {
    if (cur && !isSnapshotDirty(cur) && !cur.saving && !cur.error) {
      this.drafts.delete(key);
    }
  }

  getDraft(key: string): ReviewCellDraft | undefined {
    return this.drafts.get(key);
  }
  isDirty(key: string): boolean {
    const d = this.drafts.get(key);
    return Boolean(d && isSnapshotDirty(d));
  }
  hasAnyDirty(tableId: string): boolean {
    const prefix = `${tableId}::`;
    for (const key of this.drafts.keys()) {
      if (key.startsWith(prefix) && this.isDirty(key)) {
        return true;
      }
    }
    return false;
  }

  setDraft(key: string, input: DraftSnapshot): ReviewCellDraft | undefined {
    const prev = this.drafts.get(key);
    const saveSeq = this.bumpSeq(key);
    if (!isSnapshotDirty(input) && !prev?.saving) {
      this.drafts.delete(key);
      return undefined;
    }
    const next = toDraft(input, saveSeq, false);
    this.drafts.set(key, next);
    return next;
  }

  beginSave(key: string, fallback?: DraftSnapshot): number {
    const base = this.drafts.get(key) ?? fallback ?? { value: '', baselineValue: '' };
    const saveSeq = this.bumpSeq(key);
    this.drafts.set(key, toDraft(base, saveSeq, true));
    return saveSeq;
  }

  commitSave(key: string, seq: number, saved?: { value: string; reasoning?: string }): boolean {
    const cur = this.drafts.get(key);
    if (!cur) {
      return false;
    }
    if (cur.saveSeq === seq) {
      this.drafts.delete(key);
      return true;
    }
    if (saved) {
      cur.baselineValue = saved.value;
      if (saved.reasoning !== undefined) {
        cur.baselineReasoning = saved.reasoning;
      }
      this.pruneIfClean(key, cur);
    }
    return false;
  }

  failSave(key: string, seq: number, error: string): boolean {
    const cur = this.drafts.get(key);
    if (!cur || cur.saveSeq !== seq) {
      this.pruneIfClean(key, cur);
      return false;
    }
    cur.saving = false;
    cur.error = error;
    return true;
  }

  discard(key: string): boolean {
    this.bumpSeq(key);
    return this.drafts.delete(key);
  }
  discardDoc(docId: string): void {
    const needle = `::${docId}::`;
    for (const key of [...this.drafts.keys()]) {
      if (key.includes(needle)) {
        this.bumpSeq(key);
        this.drafts.delete(key);
      }
    }
  }
}
