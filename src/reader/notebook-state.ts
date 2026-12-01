import { Compartment } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { signal } from '@preact/signals';
import type { PaperAnnotation } from '../shared/annotations.js';
import type { JournalNote, NotebookSnapshot, SourceRecord } from '../shared/types.js';
import {
  assertFlushed,
  assertInsertable,
  createNotebookState,
  initialNotebookDraft,
  insertPassageInView,
  persistNotebookDraft,
  reconcileExternalBook,
  sameHighlights,
  visibleCursor
} from './notebook-cm.js';
import {
  notebookChapter as currentChapter,
  notebookDraftId,
  type StoredNotebookDraft
} from './notebook-drafts.js';
import { editedMarkdown, foldedSources, refreshSources } from './notebook-editor.js';
import {
  createAnswerTracker,
  findSavedAnswerRange,
  insertAnswerInView,
  loadExternalIntoView,
  mapExcerpts,
  type ExcerptRange,
  type NotebookInsertion
} from './notebook-insertions.js';
import { api, el, message, readerLabel as label, sourceUrl, toast, type ReaderPort } from './ui.js';

export type MakeChip = (app: ReaderPort, note: JournalNote, quote?: string) => HTMLAnchorElement;
export interface NotebookUiState {
  book: NotebookSnapshot;
  sourceMode: boolean;
  saving: boolean;
  dirty: boolean;
  conflict: boolean;
  reviewed: string;
  failure: string;
  notebookError: string;
  vaultConnected: boolean;
}

export class NotebookSession {
  readonly root = el('section', 'reader-notebook flex flex-col');
  readonly docId: string;
  readonly chapterId?: string;
  readonly view: EditorView;
  readonly ui;
  onDispose?: () => void;
  private readonly draftId: string;
  private readonly page: number;
  private readonly title: string;
  private readonly mode = new Compartment();
  private readonly listeners = new AbortController();
  private book: NotebookSnapshot;
  private draft: StoredNotebookDraft;
  private sourceMode: boolean;
  private highlights: readonly PaperAnnotation[] = [];
  private saving = false;
  private activeWrite?: Promise<void>;
  private excerpts = new Set<ExcerptRange>();
  private disposed = false;
  private hasCaret = false;
  private reviewed = '';
  private failure = '';
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    readonly app: ReaderPort,
    book: NotebookSnapshot,
    private readonly chip: MakeChip
  ) {
    this.book = book;
    this.docId = book.docId;
    this.chapterId = book.chapterId;
    this.page = app.page;
    this.draftId = notebookDraftId(app, this.chapterId);
    this.title = app.doc.title;
    this.draft = initialNotebookDraft(this.draftId, book);
    this.sourceMode = book.localConflict !== undefined;
    this.ui = signal<NotebookUiState>(this.uiSnap());
    this.view = new EditorView({ state: this.makeState(this.draft.text) });
    window.addEventListener('pagehide', () => this.remember(), { signal: this.listeners.signal });
    if (this.dirty) {
      this.schedule();
    }
  }

  private get dirty() {
    return this.draft.text !== this.draft.original;
  }
  belongsTo = (docId: string, chapterId?: string) =>
    this.docId === docId && this.chapterId === chapterId;
  private get current() {
    return !this.disposed && this.belongsTo(this.app.doc.id, currentChapter(this.app));
  }
  private get conflict() {
    return (
      this.book.localConflict !== undefined ||
      (this.dirty && this.draft.revision !== this.book.revision)
    );
  }
  private get canWrite() {
    return (
      !this.saving &&
      !this.app.notebookError &&
      !this.disposed &&
      (this.dirty || this.book.localConflict !== undefined) &&
      (!this.conflict || this.reviewed === this.book.revision)
    );
  }
  private uiSnap = (): NotebookUiState => ({
    book: this.book,
    sourceMode: this.sourceMode,
    saving: this.saving,
    dirty: this.dirty,
    conflict: this.conflict,
    reviewed: this.reviewed,
    failure: this.failure,
    notebookError: this.app.notebookError ?? '',
    vaultConnected: Boolean(this.app.state.settings.vaultPath)
  });
  private emitUi = () => {
    this.ui.value = this.uiSnap();
  };
  private remember = () => persistNotebookDraft(this.draftId, this.draft, this.dirty);
  private commit(reschedule = true): void {
    this.remember();
    this.emitUi();
    if (reschedule) {
      this.schedule();
    }
  }
  private displayMode() {
    return this.sourceMode
      ? []
      : foldedSources({
          note: id => this.book.notes.find(n => n.id === id),
          chip: n => this.chip(this.app, n, n.quote),
          openPassage: url => this.app.openNotebookSource(url),
          highlights: () => this.highlights,
          editHighlight: (id, trigger) => this.app.editNotebookHighlight(id, trigger),
          article: this.app.doc.kind === 'web',
          chapterTitle: this.book.chapterTitle
        });
  }
  private makeState = (text: string, cursor = 0) =>
    createNotebookState(text, cursor, {
      sourceMode: this.sourceMode,
      title: this.book.chapterTitle,
      mode: this.mode,
      display: this.displayMode(),
      onFocus: () => {
        this.hasCaret = true;
      },
      onSave: () => void this.save(),
      onChange: (oldDoc, changes) => {
        mapExcerpts(this.excerpts, changes);
        this.draft.text = editedMarkdown(this.draft.text, oldDoc, changes);
        this.failure = '';
        this.commit();
      }
    });
  toggleSourceMode(): void {
    this.sourceMode = !this.sourceMode;
    const head = this.view.state.selection.main.head;
    const cursor = visibleCursor(
      this.view.state.doc.toString(),
      head,
      this.sourceMode,
      this.book.chapterTitle
    );
    this.view.dispatch({
      effects: this.mode.reconfigure(this.displayMode()),
      ...(cursor !== head && { selection: { anchor: cursor } })
    });
    this.emitUi();
  }
  compareLatest = () => {
    this.reviewed = this.book.revision;
    this.emitUi();
  };
  useSavedFile(): void {
    this.draft = {
      revision: this.book.revision,
      original: this.book.markdown,
      text: this.book.markdown
    };
    this.reviewed = this.failure = '';
    loadExternalIntoView(this.view, this.excerpts, this.book.markdown, this.makeState);
    this.commit(false);
  }
  openInObsidian(e: MouseEvent): void {
    if (!this.book.uri || !this.book.desktopOpenAvailable) {
      return;
    }
    e.preventDefault();
    void api('notebook.open', {
      docId: this.docId,
      page: this.page,
      expectedUri: this.book.uri
    }).catch(err => toast(message(err)));
  }
  insertPassage = (source: SourceRecord, selected: string) =>
    insertPassageInView(this.view, this.app, source, selected, this.hasCaret);
  private track = (r: ExcerptRange) =>
    createAnswerTracker(
      this.view,
      this.excerpts,
      r,
      () => this.current,
      () => this.flush(),
      () => this.app.showNotebook()
    );
  savedAnswer(id: string, answer: string, originalUrl?: string): NotebookInsertion | undefined {
    const r = findSavedAnswerRange(this.view, id, answer, originalUrl);
    return r ? this.track(r) : undefined;
  }
  insertAnswer(
    source: Pick<SourceRecord, 'docId' | 'sourceUrl'>,
    citation: string,
    answer: string
  ): NotebookInsertion {
    assertInsertable(this.app, this.docId, this.chapterId, this.current, this.conflict, source);
    return this.track(
      insertAnswerInView(this.view, source.sourceUrl, citation, answer, this.hasCaret)
    );
  }
  async flush(): Promise<void> {
    await this.activeWrite;
    if (!this.current) {
      throw Error(label('Reopen Notes to save your edits.', '请重新打开「笔记」以保存修改。'));
    }
    if (this.dirty) {
      await this.save();
    }
    assertFlushed(this.app, this.conflict, this.failure);
  }
  private schedule(): void {
    clearTimeout(this.timer);
    if (this.canWrite && this.dirty && !this.conflict && !this.failure) {
      this.timer = setTimeout(() => void this.save(), 1100);
    }
  }
  save = (): Promise<void> =>
    (this.activeWrite ??= this.write().finally(() => {
      this.activeWrite = undefined;
    }));
  async saveBeforeLeaving(): Promise<void> {
    clearTimeout(this.timer);
    await this.activeWrite;
    if (this.dirty && !this.conflict && !this.app.notebookError) {
      await this.save();
    }
    this.remember();
  }
  private async write(): Promise<void> {
    clearTimeout(this.timer);
    if (!this.canWrite) {
      return;
    }
    this.saving = true;
    this.failure = '';
    this.emitUi();
    try {
      const saved = await api('notebook.write', {
        docId: this.docId,
        title: this.title,
        page: this.page,
        sourceUrl: sourceUrl(this.docId, this.page),
        markdown: this.draft.text,
        expectedRevision: this.conflict ? this.reviewed : this.draft.revision
      });
      this.book = saved;
      this.draft = { revision: saved.revision, original: saved.markdown, text: this.draft.text };
      this.reviewed = '';
      if (!this.disposed) {
        this.view.dispatch({ effects: refreshSources.of() });
        this.remember();
      }
    } catch (e) {
      this.failure = message(e);
    } finally {
      this.saving = false;
    }
    if (!this.current) {
      return;
    }
    await this.app.refresh().catch(e => {
      this.failure ||= message(e);
    });
    this.emitUi();
    this.schedule();
  }
  sync(book: NotebookSnapshot): void {
    if (this.saving) {
      return;
    }
    const sameRev = book.revision === this.book.revision;
    this.book = book;
    if (sameRev) {
      this.emitUi();
      return;
    }
    this.reviewed = '';
    const next = reconcileExternalBook(this.draft, book);
    this.draft = next.draft;
    if (next.reload) {
      loadExternalIntoView(this.view, this.excerpts, book.markdown, this.makeState);
    }
    if (next.clearFailure) {
      this.failure = '';
    }
    this.commit();
  }
  setHighlights(items: readonly PaperAnnotation[]): void {
    if (!sameHighlights(items, this.highlights)) {
      this.highlights = items;
      this.view.dispatch({ effects: refreshSources.of() });
    }
  }
  currentMarkdown = () => this.draft.text;
  attach(parent: HTMLElement): void {
    if (this.root.parentElement !== parent) {
      parent.replaceChildren(this.root);
      this.view.requestMeasure();
    }
    this.view.dispatch({ effects: refreshSources.of() });
    this.emitUi();
  }
  destroy(remember = true): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.listeners.abort();
    if (remember) {
      this.remember();
    }
    this.onDispose?.();
    this.view.destroy();
    this.root.remove();
  }
}
