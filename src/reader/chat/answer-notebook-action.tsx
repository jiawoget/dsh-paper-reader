import { signal, type Signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { ChatSource } from '../../shared/types.js';
import { noteSourceAnchor } from '../../shared/chat-grounding.js';
import {
  goToNoteChapter,
  loadedNotebook,
  loadNotebook,
  type NotebookInsertion
} from '../notebook-loader.js';
import { paperNotebook } from '../notes-panel.js';
import { markdownPassageLabel } from '../passage-links.js';
import { isScreenshotAnchor } from '../selection-context.js';
import { isZhLocale, message, readerLabel as label, undoLabel, type ReaderPort } from '../ui.js';

export type AnswerNotebookSource = ChatSource | Pick<ChatSource, 'docId' | 'sourceUrl'>;

interface SaveRecord {
  entries: Map<string, NotebookInsertion>;
  listeners: Set<() => void>;
  rev: Signal<number>;
  last?: string;
  busy: boolean;
  loadingNotebook: boolean;
  error: string;
  retry?: { text: string; entry?: NotebookInsertion };
  undoFailed: boolean;
}

const records = new WeakMap<ReaderPort, Map<string, SaveRecord>>();

function getRecord(app: ReaderPort, requestId: string): SaveRecord {
  const book = records.get(app) ?? new Map<string, SaveRecord>();
  records.set(app, book);
  const existing = book.get(requestId);
  if (existing) {
    return existing;
  }
  const state: SaveRecord = {
    entries: new Map(),
    listeners: new Set(),
    rev: signal(0),
    busy: false,
    loadingNotebook: false,
    error: '',
    undoFailed: false
  };
  book.set(requestId, state);
  return state;
}

function notify(state: SaveRecord): void {
  state.rev.value += 1;
  state.listeners.forEach(fn => fn());
}

function buildCitation(app: ReaderPort, source: AnswerNotebookSource): string {
  if (!('selected' in source)) {
    return label('Paper chat', '全文问答');
  }
  const { place, caption } = noteSourceAnchor(source, {
    isScreenshot: isScreenshotAnchor(source.anchor),
    bookSection: app.doc.book?.sections[source.page - 1]?.title,
    isWeb: app.doc.kind === 'web',
    zh: isZhLocale()
  });
  return markdownPassageLabel(place, caption);
}

export function getAnswerNotebookController(
  app: ReaderPort,
  source: AnswerNotebookSource,
  answer: string,
  requestId: string
) {
  const st = getRecord(app, requestId);
  const entryFor = (excerpt?: string) =>
    st.entries.get(excerpt || answer) ?? st.entries.get(st.last ?? '');

  const restoreSaved = (excerpt?: string, onLoaded?: () => void): void => {
    let changed = false;
    for (const [text, entry] of st.entries) {
      if (!entry.mounted()) {
        st.entries.delete(text);
        changed = true;
      }
    }
    const text = excerpt || answer;
    const sync = () => {
      const saved = paperNotebook(app)?.savedAnswer(requestId, text);
      if (saved) {
        st.entries.set(text, saved);
        return true;
      }
      return false;
    };
    if (!st.entries.has(text) && app.notebook?.markdown.includes(requestId)) {
      if (!loadedNotebook()) {
        if (!st.loadingNotebook) {
          st.loadingNotebook = true;
          void loadNotebook().then(
            () => {
              st.loadingNotebook = false;
              if (sync()) {
                notify(st);
              }
              onLoaded?.();
            },
            () => {
              st.loadingNotebook = false;
            }
          );
        }
      } else if (sync()) {
        changed = true;
      }
    }
    if (changed) {
      notify(st);
    }
  };

  const save = async (excerpt?: string): Promise<void> => {
    if (st.busy) {
      return;
    }
    st.busy = true;
    const attempt = st.retry ?? { text: excerpt || answer };
    st.error = '';
    notify(st);
    try {
      if (!attempt.entry) {
        await goToNoteChapter(app, source);
        const editor = paperNotebook(app);
        if (!editor) {
          throw Error(label('Open Notes and try again.', '请打开本篇笔记后重试。'));
        }
        const url = new URL(source.sourceUrl);
        if (!url.searchParams.has('discussion')) {
          url.searchParams.set('reply', requestId);
        }
        attempt.entry =
          st.entries.get(attempt.text) ??
          editor.savedAnswer(requestId, attempt.text, source.sourceUrl) ??
          editor.insertAnswer(
            { docId: source.docId, sourceUrl: url.href },
            buildCitation(app, source),
            attempt.text
          );
        st.entries.set(attempt.text, attempt.entry);
        st.last = attempt.text;
      }
      await attempt.entry.persist();
      st.retry = undefined;
    } catch (error) {
      st.retry = attempt;
      st.error = message(error);
    } finally {
      st.busy = false;
      notify(st);
    }
  };

  const remove = async (excerpt?: string): Promise<void> => {
    const entry = entryFor(excerpt);
    if (!entry || st.busy) {
      return;
    }
    st.busy = true;
    notify(st);
    try {
      await entry.undo();
      for (const [text, saved] of st.entries) {
        if (saved === entry) {
          st.entries.delete(text);
        }
      }
      st.last = [...st.entries.keys()].at(-1);
      st.retry = undefined;
      st.error = '';
      st.undoFailed = false;
    } catch (error) {
      st.error = message(error);
      st.undoFailed = true;
    } finally {
      st.busy = false;
      notify(st);
    }
  };

  const snapshot = (excerpt?: string) => {
    const entry = entryFor(excerpt);
    let addLabel = excerpt
      ? label('Save selection', '记下选句')
      : label('Add to Notes', '记入笔记');
    if (st.error && !st.undoFailed) {
      addLabel = label('Retry', '重试');
    }
    let feedbackText = entry ? label('Added', '已记入') : '';
    if (st.busy) {
      feedbackText = label('Saving…', '保存中…');
    } else if (st.error) {
      feedbackText = st.error;
    }
    return {
      addHidden: (st.entries.has(excerpt || answer) && !st.error) || st.undoFailed,
      addLabel,
      feedbackText,
      busy: st.busy,
      entry
    };
  };

  return {
    rev: st.rev,
    subscribe: (fn: () => void) => {
      st.listeners.add(fn);
      return () => st.listeners.delete(fn);
    },
    restoreSaved,
    save,
    remove,
    snapshot
  };
}

export function AnswerNotebookButton(p: {
  app: ReaderPort;
  source: AnswerNotebookSource;
  answer: string;
  requestId: string;
  excerpt?: string;
  notebookRevision?: string;
}) {
  const ctrl = getAnswerNotebookController(p.app, p.source, p.answer, p.requestId);
  void ctrl.rev.value;
  useEffect(() => {
    ctrl.restoreSaved(p.excerpt);
  }, [p.app, p.requestId, p.excerpt, p.notebookRevision]);
  const snap = ctrl.snapshot(p.excerpt);
  const onDown = (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.closest('button')) {
      e.preventDefault();
    }
  };
  return (
    <div class="answer-notebook" onMouseDown={onDown}>
      <button
        type="button"
        class="text-btn"
        hidden={snap.addHidden}
        disabled={snap.busy}
        onClick={() => void ctrl.save(p.excerpt)}
      >
        {snap.addLabel}
      </button>
      <span class="answer-notebook-status" role="status" hidden={!snap.feedbackText}>
        {snap.feedbackText}
      </span>
      <button
        type="button"
        class="text-btn"
        hidden={!snap.entry}
        disabled={snap.busy}
        onClick={() => void ctrl.remove(p.excerpt)}
      >
        {undoLabel()}
      </button>
      <button
        type="button"
        class="text-btn"
        hidden={!snap.entry}
        onClick={() => snap.entry?.reveal()}
      >
        {label('View', '查看')}
      </button>
    </div>
  );
}
