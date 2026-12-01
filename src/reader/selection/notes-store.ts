import { signal } from '@preact/signals';
import type { JournalNote } from '../../shared/types.js';
import { persistNoteDraft, restoreNoteDraft, type NoteDraft } from '../discussion-drafts.js';
import { notesForSelection, selectionKey, type SelectionContext } from '../selection-context.js';
import { api, message, readerLabel as label, toast, type ReaderPort } from '../ui.js';

export type { NoteDraft };

interface UndoEntry {
  text: string;
  start: number;
  end: number;
}
export interface NoteState {
  draft?: NoteDraft;
  opened?: boolean;
  lastSaved?: string;
}

export class SelectionNotesStore {
  readonly rev = signal(0);
  private readonly draftKey: string;
  private readonly events = new AbortController();
  private version = '';
  private rootEl: HTMLElement | null = null;
  private editorEl: HTMLTextAreaElement | null = null;
  private pendingFocus = false;
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];

  constructor(
    readonly app: ReaderPort,
    readonly item: SelectionContext,
    readonly state: NoteState,
    private readonly onChanged: () => void
  ) {
    this.draftKey = 'reader.selection-note-draft.' + selectionKey(item);
    this.state.draft ??= restoreNoteDraft(this.draftKey, item.source);
    // INVARIANT: Capture caret before pointerdown moves focus or starts an answer drag.
    document.addEventListener(
      'pointerdown',
      e => e.target !== this.editorEl && this.captureCaret(),
      { capture: true, signal: this.events.signal }
    );
    window.addEventListener('pagehide', () => this.captureCaret(), { signal: this.events.signal });
    this.version = this.savedVersion();
  }

  private bump = () => {
    this.rev.value += 1;
    this.onChanged();
  };
  private savedVersion = () =>
    this.saved()
      .map(n => n.id + n.updatedAt)
      .join();
  saved = (): JournalNote[] => notesForSelection(this.app.state.notes, this.item);
  get saving() {
    return Boolean(this.state.draft?.saving);
  }
  get acceptsExcerpt() {
    return Boolean(this.state.draft || this.state.opened);
  }
  get visible() {
    return this.saved().length > 0 || Boolean(this.state.draft);
  }

  setDomRefs(root: HTMLElement | null, editor: HTMLTextAreaElement | null): void {
    this.rootEl = root;
    this.editorEl = editor;
    const target = this.state.draft ? editor : root;
    if (this.pendingFocus && target) {
      this.pendingFocus = false;
      target.focus({ preventScroll: true });
    }
  }

  focusNote(): void {
    const target = this.state.draft ? this.editorEl : this.rootEl;
    if (target?.isConnected && target.getClientRects().length) {
      target.focus({ preventScroll: true });
    } else {
      this.pendingFocus = true;
    }
  }

  private persistDraft(): void {
    persistNoteDraft(this.draftKey, this.state.draft);
  }

  private applyDraft(text: string, start: number, end: number, fullBump = false): void {
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    Object.assign(draft, { text, start, end });
    this.persistDraft();
    if (fullBump) {
      this.bump();
    } else {
      this.rev.value += 1;
    }
  }

  clearDraft(): void {
    this.state.draft = undefined;
    this.undoStack = [];
    this.redoStack = [];
    this.persistDraft();
    this.bump();
  }

  captureCaret(field: Element | null = document.activeElement): void {
    const editor = this.editorEl;
    const draft = this.state.draft;
    const anchor = document.getSelection()?.anchorNode;
    // COMPAT: Chromium can report textarea focused after the document selection moved into an answer.
    if (
      !editor ||
      !draft ||
      field !== editor ||
      !editor.isConnected ||
      (anchor && !anchor.contains(editor) && !editor.contains(anchor))
    ) {
      return;
    }
    if (draft.start !== editor.selectionStart || draft.end !== editor.selectionEnd) {
      Object.assign(draft, { start: editor.selectionStart, end: editor.selectionEnd });
      this.persistDraft();
    }
  }

  onInput(value: string, start: number, end: number): void {
    this.undoStack = [];
    this.redoStack = [];
    this.applyDraft(value, start, end);
  }

  async show(): Promise<void> {
    const wasHidden = !this.visible;
    this.state.opened = true;
    if (wasHidden) {
      await this.app.refresh().catch(e => toast(message(e)));
      if (this.events.signal.aborted) {
        return;
      }
    }
    if (!this.state.draft && !this.saved().length) {
      this.begin();
      return;
    }
    this.bump();
    this.focusNote();
  }

  begin(base?: JournalNote): void {
    if (this.state.draft) {
      return;
    }
    const { source, original, selection } = this.item;
    const text = base?.text ?? '';
    this.undoStack = [];
    this.redoStack = [];
    this.state.draft = {
      base,
      origin: { source, original, selection },
      text,
      start: text.length,
      end: text.length,
      createId: crypto.randomUUID(),
      additional: this.saved().length > 0
    };
    this.persistDraft();
    this.state.lastSaved = undefined;
    this.pendingFocus = true;
    this.bump();
    this.focusNote();
  }

  keepDraft(): void {
    const draft = this.state.draft;
    if (!draft?.conflict) {
      return;
    }
    draft.base = draft.conflict.latest;
    draft.additional = true;
    draft.error = draft.conflict = undefined;
    this.persistDraft();
    this.bump();
    this.focusNote();
  }

  async save(): Promise<void> {
    const draft = this.state.draft;
    if (!draft || draft.saving || draft.conflict) {
      return;
    }
    const saved = Promise.withResolvers<void>();
    draft.saving = saved.promise;
    draft.error = undefined;
    this.bump();
    try {
      const text = draft.text.trim() ? draft.text : draft.origin.selection;
      const payload = draft.base
        ? { ...draft.base, text, expectedUpdatedAt: draft.base.updatedAt }
        : {
            ...draft.origin.source,
            text,
            quote: draft.origin.original,
            context: draft.origin.selection,
            createId: draft.createId,
            insert: true,
            selectionNote: !draft.additional
          };
      const { note } = await api('note.save', payload);
      this.app.state.notes = [note, ...this.app.state.notes.filter(n => n.id !== note.id)];
      this.state.lastSaved = note.id;
      this.version = this.savedVersion();
      this.clearDraft();
      await this.app.refresh().catch(e => toast(message(e)));
    } catch (error) {
      draft.error = message(error);
      await this.app.refresh().catch(e => toast(message(e)));
      const latest = draft.base
        ? this.app.state.notes.find(n => n.id === draft.base!.id)
        : this.saved()[0];
      const conflicted = draft.base
        ? latest?.updatedAt !== draft.base.updatedAt
        : Boolean(latest && !draft.additional);
      if (conflicted) {
        draft.conflict = { latest };
      }
    } finally {
      draft.saving = undefined;
      saved.resolve();
      this.bump();
    }
  }

  async waitForSave(): Promise<void> {
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    await draft.saving;
    if (draft.error) {
      throw Error(label('Save the note and retry the question.', '请先保存这条笔记，再重试提问。'));
    }
  }

  stepHistory(dir: 'undo' | 'redo'): boolean {
    const [from, to] =
      dir === 'undo' ? [this.undoStack, this.redoStack] : [this.redoStack, this.undoStack];
    const entry = from.pop();
    const editor = this.editorEl;
    if (!entry || !this.state.draft || !editor) {
      return false;
    }
    to.push({ text: editor.value, start: editor.selectionStart, end: editor.selectionEnd });
    editor.value = entry.text;
    editor.setSelectionRange(entry.start, entry.end);
    this.applyDraft(entry.text, entry.start, entry.end);
    return true;
  }

  insertExcerpt(text: string): void {
    if (this.saving) {
      return;
    }
    if (!this.state.draft) {
      this.begin();
    }
    const draft = this.state.draft;
    if (!draft) {
      return;
    }
    const { start, end } = draft;
    this.undoStack.push({ text: draft.text, start, end });
    this.redoStack = [];
    const editor = this.editorEl;
    if (editor?.isConnected) {
      editor.focus({ preventScroll: true });
      editor.setRangeText(text, start, end, 'end');
      this.applyDraft(editor.value, editor.selectionStart, editor.selectionEnd);
      return;
    }
    this.pendingFocus = true;
    this.applyDraft(
      draft.text.slice(0, start) + text + draft.text.slice(end),
      start + text.length,
      start + text.length,
      true
    );
  }

  refresh(): void {
    const next = this.savedVersion();
    if (next !== this.version) {
      this.version = next;
      this.bump();
    }
  }

  destroy(): void {
    this.captureCaret();
    this.events.abort();
  }
}
