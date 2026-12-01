import type { ReaderPort } from './ui.js';

export type NotebookDraftHost = Pick<ReaderPort, 'doc' | 'page' | 'notebook'>;

export interface StoredNotebookDraft {
  revision: string;
  original: string;
  text: string;
}

export const notebookDraftKey = (id: string): string => 'reader.markdown-draft.' + id;

export const notebookChapter = (app: Pick<ReaderPort, 'doc' | 'page'>): string | undefined =>
  app.doc.book?.sections[app.page - 1]?.chapterId;

export const notebookDraftId = (
  app: Pick<ReaderPort, 'doc' | 'page'>,
  chapterId = notebookChapter(app)
): string => (chapterId ? app.doc.id + '/' + encodeURIComponent(chapterId) : app.doc.id);

export function readStoredNotebookDraft(id: string): StoredNotebookDraft | undefined {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(notebookDraftKey(id)) || 'null');
    if (
      value &&
      typeof value === 'object' &&
      'text' in value &&
      typeof value.text === 'string' &&
      'revision' in value &&
      typeof value.revision === 'string' &&
      'original' in value &&
      typeof value.original === 'string'
    ) {
      return { text: value.text, revision: value.revision, original: value.original };
    }
  } catch {}
  return undefined;
}

export function clearStoredNotebookDrafts(docId: string): void {
  try {
    const exact = notebookDraftKey(docId);
    const keyPrefix = exact + '/';
    const keys: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key && (key === exact || key.startsWith(keyPrefix))) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      sessionStorage.removeItem(key);
    }
  } catch {}
}
