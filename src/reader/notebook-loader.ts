import type { SourceRecord } from '../shared/types.js';
import {
  clearStoredNotebookDrafts,
  notebookChapter,
  notebookDraftId,
  notebookDraftKey,
  readStoredNotebookDraft,
  type NotebookDraftHost,
  type StoredNotebookDraft
} from './notebook-drafts.js';
import type { ReaderPort } from './ui.js';
import type { NotebookInsertion } from './notebook-registry.js';

type NotebookModule = typeof import('./notebook-registry.js');

export { notebookDraftKey };
export type { NotebookDraftHost, NotebookInsertion };

let loaded: NotebookModule | undefined;
let pending: Promise<NotebookModule> | undefined;

export function loadNotebook(): Promise<NotebookModule> {
  if (loaded) {
    return Promise.resolve(loaded);
  }
  return (pending ??= import('./notebook-registry.js').then(
    mod => {
      loaded = mod;
      return mod;
    },
    err => {
      pending = undefined;
      throw err;
    }
  ));
}

export function loadedNotebook(): NotebookModule | undefined {
  return loaded;
}

export function discardNotebook(app: NotebookDraftHost, docId: string): void {
  if (loaded) {
    loaded.discardNotebook(app, docId);
  } else {
    clearStoredNotebookDrafts(docId);
  }
}

export async function leaveNotebook(
  app: ReaderPort,
  docId: string,
  chapterId?: string
): Promise<void> {
  if (loaded) {
    await loaded.leaveNotebook(app, docId, chapterId);
  }
}

export async function goToNoteChapter(
  app: ReaderPort,
  source: Pick<SourceRecord, 'docId' | 'sourceUrl'> & { page?: number }
): Promise<void> {
  const mod = await loadNotebook();
  return mod.goToNoteChapter(app, source);
}

export async function insertNotebookPassage(
  app: ReaderPort,
  source: SourceRecord,
  selected: string
): Promise<void> {
  const mod = await loadNotebook();
  return mod.insertNotebookPassage(app, source, selected);
}

export function refreshNotebookHighlights(app: ReaderPort): void {
  loaded?.refreshNotebookHighlights(app);
}

export function currentNotebookMarkdown(app: NotebookDraftHost): string | undefined {
  if (loaded) {
    return loaded.currentNotebookMarkdown(app);
  }
  const chapterId = notebookChapter(app);
  return (
    readStoredNotebookDraft(notebookDraftId(app, chapterId))?.text ??
    (app.notebook?.docId === app.doc.id && app.notebook.chapterId === chapterId
      ? app.notebook.markdown
      : undefined)
  );
}

export async function flushNotebook(
  app: NotebookDraftHost,
  saveDraft: (draft: StoredNotebookDraft, chapterId?: string) => Promise<void>
): Promise<void> {
  if (loaded) {
    await loaded.flushNotebook(app, saveDraft);
    return;
  }
  const chapterId = notebookChapter(app);
  const id = notebookDraftId(app, chapterId);
  const draft = readStoredNotebookDraft(id);
  if (draft && draft.text !== draft.original) {
    await saveDraft(draft, chapterId);
    try {
      sessionStorage.removeItem(notebookDraftKey(id));
    } catch {}
  }
}
