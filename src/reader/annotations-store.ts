import { signal } from '@preact/signals';
import type { AnnotationColor, PaperAnnotation } from '../shared/annotations.js';
import type { BookInfo, SourceRecord } from '../shared/types.js';
import {
  DEFAULT_ANNOTATION_FILTER as EMPTY_FILTER,
  compareAnnotations,
  deleteAnnotationApi,
  loadStoredDrafts,
  newHighlightDraft,
  newPinDraft,
  reconcileDraftMap,
  reconcileOtherDocDraft,
  restoreMarkFocus,
  saveAnnotationApi,
  saveStoredDrafts,
  visibleQuote,
  type AnnotationControls,
  type AnnotationEditorState,
  type AnnotationFilter,
  type AnnotationPoint
} from './annotation-meta.js';
import { byId, message, readerLabel as label, toast, undoLabel } from './ui.js';

export type { AnnotationControls, AnnotationEditorState };

export class AnnotationsStore {
  readonly version = signal(0);
  readonly filter = signal<AnnotationFilter>({ ...EMPTY_FILTER });
  readonly editor = signal<AnnotationEditorState | null>(null);
  docId = '';
  book?: BookInfo;
  problem = '';
  revision = 0;
  private records = new Map<string, PaperAnnotation>();
  private drafts = new Map<string, PaperAnnotation>();
  private lastTrigger?: HTMLElement;
  private returnFromInline?: () => void;
  private highlightQueue = Promise.resolve();
  private seq = 0;

  constructor(readonly controls: AnnotationControls) {}

  private remember = () => saveStoredDrafts(this.docId, this.drafts);
  private syncView = () => {
    this.remember();
    this.version.value++;
    this.controls.repaintPage();
  };
  private patchEd(patch: Partial<AnnotationEditorState>): void {
    if (this.editor.value) {
      this.editor.value = { ...this.editor.value, ...patch };
    }
  }
  switchDocument(id: string, book?: BookInfo): void {
    this.book = book;
    if (this.docId === id) {
      return;
    }
    this.closeEditor(false);
    this.docId = id;
    this.records.clear();
    this.problem = '';
    this.filter.value = { ...EMPTY_FILTER };
    this.drafts = loadStoredDrafts(id);
    this.revision++;
    this.version.value++;
  }
  accept(items: PaperAnnotation[] | undefined, error = ''): void {
    this.problem = error;
    if (items) {
      this.records = new Map(items.map(i => [i.id, i]));
    }
    this.version.value++;
    this.controls.repaintPage();
  }
  all = (): PaperAnnotation[] => [...new Map([...this.records, ...this.drafts]).values()];
  isDraft = (id: string) => this.drafts.has(id);
  onPage = (page: number) => this.all().filter(i => i.page === page);
  savedHighlights = () =>
    [...this.records.values()].filter(i => i.kind === 'highlight').sort(compareAnnotations);
  pinAt = (page: number, anchor: string) =>
    this.onPage(page).find(i => i.kind === 'pin' && i.anchor === anchor);
  triggerFor = (id: string) => this.controls.trigger(id) ?? this.lastTrigger;
  setFilter = (p: Partial<AnnotationFilter>) => {
    this.filter.value = { ...this.filter.value, ...p };
  };
  resetFilters = () => {
    this.filter.value = { ...EMPTY_FILTER };
  };
  highlight(source: SourceRecord, quote: string, color: AnnotationColor = 'yellow'): Promise<void> {
    const run = this.highlightQueue.then(() => this.applyHighlight(source, quote, color));
    this.highlightQueue = run.catch(() => {});
    return run;
  }
  private async applyHighlight(
    source: SourceRecord,
    quote: string,
    color: AnnotationColor
  ): Promise<void> {
    if (this.docId !== source.docId) {
      return;
    }
    const existing = this.all().find(
      n => n.kind === 'highlight' && n.sourceUrl === source.sourceUrl && n.quote === quote
    );
    if (existing && existing.color === color) {
      this.open(existing.id, undefined, true);
      return;
    }
    const note = existing ? { ...existing, color } : newHighlightDraft(source, quote, color);
    this.drafts.set(note.id, note);
    this.remember();
    this.revision++;
    try {
      const saved = await this.write(note);
      if (this.docId !== saved.docId) {
        return;
      }
      if (existing) {
        toast(label('Highlight color updated.', '已更新高亮颜色。'));
        return;
      }
      toast(label('Highlight saved.', '已保存高亮。'), {
        label: undoLabel(),
        run: () => {
          const cur = this.drafts.get(saved.id) ?? this.records.get(saved.id) ?? saved;
          return this.remove(cur, Boolean(cur.text.trim()));
        }
      });
    } catch (error) {
      if (this.docId === note.docId) {
        this.syncView();
        this.open(note.id, undefined, true);
        this.patchEd({ error: message(error) });
      }
      throw error;
    }
  }
  addPin(doc: { id: string; title: string }, page: number, point: AnnotationPoint): void {
    const note = newPinDraft(doc, page, point);
    this.drafts.set(note.id, note);
    this.revision++;
    this.syncView();
    this.open(note.id, this.controls.trigger(note.id), false);
  }
  open(id: string, trigger?: HTMLElement, rail = false): void {
    const note = this.drafts.get(id) ?? this.records.get(id);
    if (!note) {
      return;
    }
    this.closeEditor(false);
    this.lastTrigger = trigger;
    const inRail =
      rail || note.kind === 'highlight' || byId('reader').dataset.notebookPose === 'sheet';
    if (inRail) {
      this.controls.showIndex();
    }
    this.editor.value = {
      note: { ...note },
      inRail,
      saving: false,
      error: '',
      deletedConflict: false,
      confirmRemove: false,
      token: ++this.seq
    };
  }
  openInline(id: string, trigger: HTMLElement, back: () => void): void {
    this.open(id, trigger, true);
    if (this.editor.value?.note.id === id) {
      this.returnFromInline = back;
    }
  }
  dockEditor(selection?: readonly [number, number]): void {
    const cur = this.editor.value;
    if (cur && !cur.inRail) {
      this.controls.showIndex();
      this.editor.value = { ...cur, inRail: true, selection };
    }
  }
  closePageEditor = () => {
    if (this.editor.value && !this.editor.value.inRail) {
      this.closeEditor(false);
    }
  };
  closeEditor(focus: boolean, root?: HTMLElement): void {
    const cur = this.editor.value;
    if (!cur) {
      return;
    }
    const back = this.returnFromInline;
    const prev = this.lastTrigger;
    this.returnFromInline = this.lastTrigger = undefined;
    this.editor.value = null;
    if (!focus) {
      return;
    }
    if (back) {
      back();
    } else {
      restoreMarkFocus(cur.inRail, cur.note.id, root, this.controls.trigger(cur.note.id), prev);
    }
  }
  updateDraft(patch: Partial<Pick<PaperAnnotation, 'text' | 'color'>>): void {
    const cur = this.editor.value;
    if (!cur) {
      return;
    }
    const note = { ...cur.note, ...patch };
    this.drafts.set(note.id, { ...note });
    this.remember();
    this.editor.value = { ...cur, note };
    if (patch.color !== undefined) {
      this.controls.repaintPage();
    }
  }
  requestRemove = (confirmRemove: boolean) => this.patchEd({ confirmRemove });
  resolveConflict(action: 'saved' | 'draft' | 'restore'): void {
    const cur = this.editor.value;
    if (!cur) {
      return;
    }
    if (action === 'saved' && cur.conflict) {
      this.drafts.delete(cur.conflict.id);
      this.remember();
      this.controls.repaintPage();
      this.open(cur.conflict.id, this.lastTrigger, cur.inRail);
      return;
    }
    const updatedAt = action === 'draft' && cur.conflict ? cur.conflict.updatedAt : '';
    const note = { ...cur.note, updatedAt };
    this.drafts.set(note.id, { ...note });
    this.remember();
    const error =
      action === 'draft'
        ? label('Review your draft and save again.', '请核对草稿后重新保存。')
        : label('Save to restore this mark.', '点击保存即可恢复此标记。');
    this.patchEd({ note, conflict: undefined, deletedConflict: false, error });
  }
  async write(note: PaperAnnotation): Promise<PaperAnnotation> {
    const annotation = await saveAnnotationApi(note);
    if (this.docId === note.docId) {
      this.revision++;
      this.records.set(note.id, annotation);
      reconcileDraftMap(this.drafts, note, annotation);
      const act = this.editor.value;
      if (act?.note.id === note.id && act.note.updatedAt === note.updatedAt) {
        this.editor.value = { ...act, note: { ...act.note, updatedAt: annotation.updatedAt } };
      }
      this.syncView();
    } else {
      reconcileOtherDocDraft(note, annotation);
    }
    return annotation;
  }
  async saveEditor(close = true, root?: HTMLElement): Promise<PaperAnnotation | undefined> {
    const cur = this.editor.value;
    if (!cur || cur.saving) {
      return undefined;
    }
    const token = cur.token;
    this.patchEd({ saving: true, confirmRemove: false });
    try {
      const saved = await this.write({ ...cur.note });
      if (this.editor.value?.token === token) {
        if (close) {
          this.closeEditor(true, root);
        } else {
          const { createdAt, updatedAt } = saved;
          this.patchEd({
            note: { ...this.editor.value.note, createdAt, updatedAt },
            saving: false
          });
        }
      }
      if (close) {
        toast(label('Mark saved.', '标记已保存。'));
      }
      return saved;
    } catch (error) {
      await this.recoverSaveError(token, cur.note, error);
      return undefined;
    }
  }
  private async recoverSaveError(
    token: number,
    note: PaperAnnotation,
    error: unknown
  ): Promise<void> {
    if (this.editor.value?.token !== token) {
      return;
    }
    this.patchEd({
      error: message(error) + label(' Your draft is kept.', ' 你的草稿已保留。'),
      conflict: undefined,
      deletedConflict: false
    });
    await this.controls.refresh().catch(() => {});
    if (this.editor.value?.token !== token) {
      return;
    }
    const latest = this.records.get(note.id);
    this.patchEd({
      saving: false,
      conflict: latest && latest.updatedAt !== note.updatedAt ? latest : undefined,
      deletedConflict: !latest && Boolean(note.updatedAt) && !this.problem
    });
  }
  async citeActive(root?: HTMLElement): Promise<void> {
    const token = this.editor.value?.token;
    const saved = await this.saveEditor(false, root);
    if (!saved || this.editor.value?.token !== token) {
      return;
    }
    this.closeEditor(false);
    await this.controls.cite(
      saved,
      visibleQuote(saved) || saved.text || label('Page note', '页边笔记')
    );
  }
  async remove(note: PaperAnnotation, undo: boolean, root?: HTMLElement): Promise<void> {
    const snap = structuredClone(note);
    await deleteAnnotationApi(snap);
    if (this.docId !== snap.docId) {
      return;
    }
    this.revision++;
    this.drafts.delete(snap.id);
    this.records.delete(snap.id);
    if (this.editor.value?.note.id === snap.id) {
      this.closeEditor(Boolean(this.returnFromInline), root);
    }
    this.syncView();
    if (!undo) {
      return;
    }
    const msg = snap.text.trim()
      ? label('Mark and comment removed.', '已移除标记及备注。')
      : label('Mark removed.', '标记已移除。');
    toast(msg, {
      label: undoLabel(),
      run: () =>
        this.write({ ...snap, updatedAt: '' }).then(() => {
          toast(label('Mark restored.', '已恢复标记。'));
        })
    });
  }
}
