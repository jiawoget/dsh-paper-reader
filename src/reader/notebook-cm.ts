import { defaultKeymap, history, historyKeymap, isolateHistory } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import {
  Compartment,
  EditorSelection,
  EditorState,
  type ChangeSet,
  type Extension,
  type Text
} from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, keymap } from '@codemirror/view';
import type { PaperAnnotation } from '../shared/annotations.js';
import type { NotebookSnapshot, SourceRecord } from '../shared/types.js';
import {
  notebookDraftKey as draftKey,
  readStoredNotebookDraft,
  type StoredNotebookDraft
} from './notebook-drafts.js';
import { foldedHeader, markdownColors } from './notebook-editor.js';
import { notebookCmTheme } from './notebook-theme.js';
import { markdownPassageLabel, notebookBodyEnd, passageDefinitions } from './passage-links.js';
import { readerLabel as label, type ReaderPort } from './ui.js';

export const pendingDrafts = new Map<string, StoredNotebookDraft>();
export const rememberedDraft = (id: string) => pendingDrafts.get(id) ?? readStoredNotebookDraft(id);
export const sameHighlights = (a: readonly PaperAnnotation[], b: readonly PaperAnnotation[]) =>
  a.length === b.length && a.every((it, i) => it.id === b[i].id && it.updatedAt === b[i].updatedAt);

export function reconcileExternalBook(
  draft: StoredNotebookDraft,
  book: NotebookSnapshot
): { draft: StoredNotebookDraft; reload: boolean; clearFailure: boolean } {
  if (draft.text === draft.original || draft.text === book.markdown) {
    return {
      draft: { revision: book.revision, original: book.markdown, text: book.markdown },
      reload: draft.text !== book.markdown,
      clearFailure: true
    };
  }
  return {
    draft: book.markdown === draft.original ? { ...draft, revision: book.revision } : draft,
    reload: false,
    clearFailure: false
  };
}

export function assertInsertable(
  app: ReaderPort,
  docId: string,
  chapterId: string | undefined,
  current: boolean,
  conflict: boolean,
  source: Pick<SourceRecord, 'docId' | 'sourceUrl'>
): void {
  const page = Number(new URL(source.sourceUrl).searchParams.get('page'));
  const ch = app.doc.book?.sections[page - 1]?.chapterId;
  if (
    source.docId !== docId ||
    !current ||
    (ch && ch !== chapterId) ||
    app.notebookError ||
    conflict
  ) {
    throw Error(
      app.notebookError ||
        label(
          'Open Notes and review the current notes before inserting.',
          '请先打开「笔记」并核对当前内容后再插入。'
        )
    );
  }
}

export function assertFlushed(app: ReaderPort, conflict: boolean, failure: string): void {
  if (app.notebookError || conflict || failure) {
    throw Error(
      app.notebookError ||
        failure ||
        label('Review the conflicting versions in Notes.', '请在「笔记」中核对冲突版本。')
    );
  }
}

export function initialNotebookDraft(id: string, book: NotebookSnapshot): StoredNotebookDraft {
  const saved = rememberedDraft(id) ?? {
    revision: book.revision,
    original: book.markdown,
    text: book.markdown
  };
  return saved.text === book.markdown || saved.original === book.markdown
    ? { ...saved, revision: book.revision, original: book.markdown }
    : saved;
}

export function persistNotebookDraft(id: string, draft: StoredNotebookDraft, dirty: boolean): void {
  if (dirty) {
    pendingDrafts.set(id, draft);
  } else {
    pendingDrafts.delete(id);
  }
  try {
    if (dirty) {
      sessionStorage.setItem(draftKey(id), JSON.stringify(draft));
    } else {
      sessionStorage.removeItem(draftKey(id));
    }
  } catch {}
}

export function wrapSelection(view: EditorView, mark: string): boolean {
  const { state } = view;
  const changes = state.changeByRange(r => {
    const rm =
      r.from >= mark.length &&
      state.sliceDoc(r.from - mark.length, r.from) === mark &&
      state.sliceDoc(r.to, r.to + mark.length) === mark;
    const sel = state.sliceDoc(r.from, r.to);
    const shift = rm ? -mark.length : mark.length;
    return {
      changes: {
        from: rm ? r.from - mark.length : r.from,
        to: rm ? r.to + mark.length : r.to,
        insert: rm ? sel : mark + sel + mark
      },
      range: EditorSelection.range(r.anchor + shift, r.head + shift)
    };
  });
  view.dispatch({ ...changes, userEvent: 'input.format' });
  view.focus();
  return true;
}

export function visibleCursor(
  text: string,
  cursor: number,
  sourceMode: boolean,
  title?: string
): number {
  const h = !sourceMode && title ? foldedHeader(text, title) : undefined;
  return h?.from === 0 ? Math.max(cursor, h.to) : cursor;
}

export function createNotebookState(
  text: string,
  cursor: number,
  opts: {
    sourceMode: boolean;
    title?: string;
    mode: Compartment;
    display: Extension;
    onFocus: () => void;
    onSave: () => void;
    onChange: (oldDoc: Text, changes: ChangeSet) => void;
  }
): EditorState {
  const norm = text.replace(/\r\n?/g, '\n');
  const anchor = Math.min(visibleCursor(norm, cursor, opts.sourceMode, opts.title), norm.length);
  return EditorState.create({
    doc: text,
    selection: { anchor },
    extensions: [
      history(),
      markdown(),
      markdownColors,
      opts.mode.of(opts.display),
      EditorView.lineWrapping,
      drawSelection(),
      notebookCmTheme,
      highlightActiveLine(),
      EditorView.contentAttributes.of({
        'aria-label': label('Notes Markdown', '笔记 Markdown'),
        'aria-multiline': 'true',
        spellcheck: 'true'
      }),
      EditorView.domEventHandlers({ focus: opts.onFocus }),
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            opts.onSave();
            return true;
          }
        },
        { key: 'Mod-b', run: v => wrapSelection(v, '**') },
        { key: 'Mod-i', run: v => wrapSelection(v, '*') },
        ...historyKeymap,
        ...defaultKeymap
      ]),
      EditorView.updateListener.of(u => {
        if (u.docChanged) {
          opts.onChange(u.startState.doc, u.changes);
        }
      })
    ]
  });
}

export function insertPassageInView(
  view: EditorView,
  app: ReaderPort,
  source: SourceRecord,
  selected: string,
  hasCaret: boolean
): void {
  const { state } = view;
  const md = state.doc.toString();
  const defs = passageDefinitions(md);
  const existing = defs.find(d => d.url.href === source.sourceUrl);
  let id = existing?.id;
  while (!id || (!existing && defs.some(d => d.id === id))) {
    id = 'p' + source.page + '-' + crypto.randomUUID().slice(0, 8);
  }
  const place =
    app.doc.book?.sections[source.page - 1]?.title ??
    (app.doc.kind === 'web' ? source.label || label('Article', '文章') : source.page);
  const link = '[' + markdownPassageLabel(place, selected) + '][' + id + ']';
  const last = state.doc.length;
  const end = notebookBodyEnd(md, defs);
  const { from, to } = hasCaret ? state.selection.main : { from: end, to: end };
  const insertion = (!hasCaret && from && md[from - 1] !== '\n' ? '\n\n' : '') + link;
  const changes = [{ from, to, insert: insertion }];
  if (!existing) {
    const before = from === last || to === last ? insertion : md;
    let gap = '\n\n';
    if (before.endsWith('\n\n')) {
      gap = '';
    } else if (before.endsWith('\n')) {
      gap = '\n';
    }
    const def = gap + '[' + id + ']: <' + source.sourceUrl + '>\n';
    if (to === last) {
      changes[0].insert += def;
    } else {
      changes.push({ from: last, to: last, insert: def });
    }
  }
  view.dispatch({
    changes,
    selection: { anchor: from + insertion.length },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.paste',
    scrollIntoView: true
  });
  view.focus();
}
