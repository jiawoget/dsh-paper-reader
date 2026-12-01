import type { ComponentChild } from 'preact';
import type { SourceRecord } from '../shared/types.js';
import {
  clearStoredNotebookDrafts,
  notebookChapter as currentChapter,
  notebookDraftId,
  notebookDraftKey as draftKey,
  type NotebookDraftHost
} from './notebook-drafts.js';
import { pendingDrafts, rememberedDraft } from './notebook-cm.js';
import type { NotebookInsertion } from './notebook-insertions.js';
import { NotebookPanel } from './notebook-panel.js';
import { NotebookSession, type MakeChip } from './notebook-state.js';
import { readerLabel as label, type ReaderPort } from './ui.js';
import { mountIsland } from './ui-kit/mount.js';

export type { NotebookInsertion };

const editors = new WeakMap<NotebookDraftHost, NotebookSession>();

export function discardNotebook(app: NotebookDraftHost, docId: string): void {
  const ed = editors.get(app);
  if (ed && ed.docId === docId) {
    ed.destroy(false);
    editors.delete(app);
  }
  const prefix = docId + '/';
  for (const key of [...pendingDrafts.keys()]) {
    if (key === docId || key.startsWith(prefix)) {
      pendingDrafts.delete(key);
    }
  }
  clearStoredNotebookDrafts(docId);
}

export async function leaveNotebook(
  app: ReaderPort,
  docId: string,
  chapterId?: string
): Promise<void> {
  const ed = editors.get(app);
  if (ed && !ed.belongsTo(docId, chapterId)) {
    await ed.saveBeforeLeaving();
  }
}

export async function goToNoteChapter(
  app: ReaderPort,
  source: Pick<SourceRecord, 'docId' | 'sourceUrl'> & { page?: number }
): Promise<void> {
  if (app.doc.id !== source.docId || !app.doc.book) {
    return;
  }
  const page = source.page ?? Number(URL.parse(source.sourceUrl)?.searchParams.get('page'));
  const target = app.doc.book.sections[page - 1];
  if (target && currentChapter(app) !== target.chapterId) {
    await app.navigate(source.docId, page);
  }
}

export async function insertNotebookPassage(
  app: ReaderPort,
  source: SourceRecord,
  selected: string
): Promise<void> {
  await goToNoteChapter(app, source);
  app.showNotebook();
  if (!app.notebook) {
    await app.refresh();
  }
  const ed = editors.get(app);
  if (!ed?.belongsTo(source.docId, app.doc.book?.sections[source.page - 1]?.chapterId)) {
    throw Error(
      label(
        'Open the source document’s notes to insert its passage link.',
        '请先打开来源文档的笔记再插入出处链接。'
      )
    );
  }
  ed.insertPassage(source, selected);
}

export function notebookEditor(
  app: ReaderPort,
  chip: MakeChip,
  connect: () => void,
  renderPack: (connected: boolean) => ComponentChild
): NotebookSession | undefined {
  let ed = editors.get(app);
  const ch = currentChapter(app);
  if (ed && !ed.belongsTo(app.doc.id, ch)) {
    ed.destroy();
    editors.delete(app);
    ed = undefined;
  }
  const book = app.notebook;
  if (!book || book.docId !== app.doc.id || book.chapterId !== ch) {
    return undefined;
  }
  if (!ed) {
    ed = new NotebookSession(app, book, chip);
    ed.onDispose = mountIsland(
      ed.root,
      <NotebookPanel session={ed} onConnect={connect} renderPack={renderPack} />
    );
    editors.set(app, ed);
  } else {
    ed.sync(book);
  }
  ed.setHighlights(app.notebookHighlights());
  return ed;
}

export function refreshNotebookHighlights(app: ReaderPort): void {
  const ed = editors.get(app);
  if (ed?.belongsTo(app.doc.id, currentChapter(app))) {
    ed.setHighlights(app.notebookHighlights());
  }
}

export function currentNotebookMarkdown(app: NotebookDraftHost): string | undefined {
  const ch = currentChapter(app);
  const ed = editors.get(app);
  if (ed?.belongsTo(app.doc.id, ch)) {
    return ed.currentMarkdown();
  }
  const rem = rememberedDraft(notebookDraftId(app, ch))?.text;
  if (rem !== undefined) {
    return rem;
  }
  return app.notebook?.docId === app.doc.id && app.notebook.chapterId === ch
    ? app.notebook.markdown
    : undefined;
}

export async function flushNotebook(
  app: NotebookDraftHost,
  saveDraft: (
    draft: { revision: string; original: string; text: string },
    chapterId?: string
  ) => Promise<void>
): Promise<void> {
  const ch = currentChapter(app);
  const ed = editors.get(app);
  const id = notebookDraftId(app, ch);
  const draft = rememberedDraft(id);
  if (ed?.belongsTo(app.doc.id, ch)) {
    await ed.flush();
  } else if (draft && draft.text !== draft.original) {
    await saveDraft(draft, ch);
    pendingDrafts.delete(id);
    try {
      sessionStorage.removeItem(draftKey(id));
    } catch {}
  }
}
