import { isolateHistory } from '@codemirror/commands';
import type { ChangeDesc, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { notebookBodyEnd, passageDefinitions, passageLinks } from './passage-links.js';
import { readerLabel as label } from './ui.js';

export interface NotebookInsertion {
  mounted(): boolean;
  persist(): Promise<void>;
  undo(): Promise<void>;
  reveal(): void;
}
export interface ExcerptRange {
  from: number;
  to: number;
  text: string;
}

const quotedAnswer = (text: string) =>
  text
    .trim()
    .split(/\r\n?|\n/u)
    .map(l => (l ? '> ' + l : '>'))
    .join('\n') + '\n>\n> AI · ';

function paragraphGap(left: string, right: string): string {
  if (!left || !right) {
    return '';
  }
  const n =
    (left.match(/\n{1,2}$/u)?.[0].length ?? 0) + (right.match(/^\n{1,2}/u)?.[0].length ?? 0);
  return '\n'.repeat(Math.max(0, 2 - n));
}

export function mapExcerpts(excerpts: Set<ExcerptRange>, changes: ChangeDesc): void {
  for (const r of excerpts) {
    r.from = changes.mapPos(r.from, 1);
    r.to = changes.mapPos(r.to, -1);
  }
}

export function loadExternalIntoView(
  view: EditorView,
  excerpts: Set<ExcerptRange>,
  text: string,
  makeState: (text: string, cursor: number) => EditorState
): void {
  const prev = view.state.doc.toString();
  const next = text.replace(/\r\n?/gu, '\n');
  let start = 0;
  let oldEnd = prev.length;
  let newEnd = next.length;
  while (start < oldEnd && start < newEnd && prev[start] === next[start]) {
    start++;
  }
  while (oldEnd > start && newEnd > start && prev[oldEnd - 1] === next[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const delta = newEnd - oldEnd;
  for (const r of excerpts) {
    if (r.to <= start) {
      continue;
    }
    if (r.from >= oldEnd) {
      r.from += delta;
      r.to += delta;
    } else {
      excerpts.delete(r);
    }
  }
  const head = view.state.selection.main.head;
  let cursor = Math.min(head, newEnd);
  if (head < start) {
    cursor = head;
  } else if (head >= oldEnd) {
    cursor = head + delta;
  }
  const top = view.scrollDOM.scrollTop;
  view.setState(makeState(text, cursor));
  view.scrollDOM.scrollTop = top;
}

function expandBreaks(text: string, from: number, to: number, raw: string): ExcerptRange {
  // INVARIANT: Undo survives reload without guessing which surrounding blank lines the reader wrote.
  const m = /^([0-2])([0-2])$/u.exec(raw);
  if (m) {
    const before = Number(m[1]);
    const after = Number(m[2]);
    if (text.slice(from - before, from) === '\n'.repeat(before)) {
      from -= before;
    }
    if (text.slice(to, to + after) === '\n'.repeat(after)) {
      to += after;
    }
  }
  return { from, to, text: text.slice(from, to) };
}

export function findSavedAnswerRange(
  view: EditorView,
  id: string,
  answer: string,
  originalUrl?: string
): ExcerptRange | undefined {
  const text = view.state.doc.toString();
  const prefix = quotedAnswer(answer);
  if (!text.includes(prefix)) {
    return undefined;
  }
  const orig = originalUrl && URL.parse(originalUrl);
  for (const link of passageLinks(text, [])) {
    const stored = link.url.searchParams.get('reply') || link.url.searchParams.get('discussion');
    const same = stored
      ? stored === id
      : Boolean(orig && link.url.pathname === orig.pathname && link.url.search === orig.search);
    const from = link.from - prefix.length;
    const okBound =
      !from ||
      (text[from - 1] === '\n' &&
        !text.slice(text.lastIndexOf('\n', from - 2) + 1, from - 1).startsWith('>'));
    if (same && from >= 0 && text.startsWith(prefix, from) && okBound) {
      return expandBreaks(text, from, link.to, link.url.searchParams.get('noteBreaks') ?? '');
    }
  }
  return undefined;
}

export function insertAnswerInView(
  view: EditorView,
  sourceUrlValue: string,
  citation: string,
  answer: string,
  hasCaret: boolean
): ExcerptRange {
  const url = new URL(sourceUrlValue);
  const { state } = view;
  const md = state.doc.toString();
  const at = hasCaret ? state.selection.main.head : notebookBodyEnd(md, passageDefinitions(md));
  const quote = quotedAnswer(answer);
  const before = paragraphGap(md.slice(0, at), quote);
  const after = paragraphGap(')', md.slice(at));
  url.searchParams.set('noteBreaks', String(before.length) + String(after.length));
  const inserted = before + quote + '[' + citation + '](<' + url.href + '>)' + after;
  const range: ExcerptRange = { from: at, to: at + inserted.length, text: inserted };
  view.dispatch({
    changes: { from: at, insert: inserted },
    selection: { anchor: range.to },
    annotations: isolateHistory.of('full'),
    userEvent: 'input.paste'
  });
  if (view.state.sliceDoc(range.from, range.to) !== inserted) {
    throw Error(
      label(
        'Choose a writing position in Notes and try again.',
        '请在「笔记」中选择插入位置后重试。'
      )
    );
  }
  return range;
}

export function createAnswerTracker(
  view: EditorView,
  excerpts: Set<ExcerptRange>,
  range: ExcerptRange,
  isCurrent: () => boolean,
  flush: () => Promise<void>,
  showNotebook: () => void
): NotebookInsertion {
  excerpts.add(range);
  let removed = false;
  const active = () => isCurrent() && excerpts.has(range) && range.from <= range.to;
  return {
    mounted: isCurrent,
    persist: flush,
    undo: async () => {
      if (!removed) {
        if (!active() || view.state.sliceDoc(range.from, range.to) !== range.text) {
          throw Error(
            label(
              'This excerpt was edited. Open Notes to review it.',
              '该摘录已被修改，请打开「笔记」查看。'
            )
          );
        }
        excerpts.delete(range);
        const list = [...excerpts];
        const next = list.find(o => o.from === range.to);
        const prev = list.find(o => o.to === range.from);
        const doc = view.state.doc;
        const gap =
          next || prev
            ? paragraphGap(
                doc.sliceString(Math.max(0, range.from - 2), range.from),
                doc.sliceString(range.to, Math.min(doc.length, range.to + 2))
              )
            : '';
        view.dispatch({
          changes: { from: range.from, to: range.to, insert: gap },
          annotations: isolateHistory.of('full'),
          userEvent: 'delete'
        });
        if (next) {
          next.from -= gap.length;
          next.text = gap + next.text;
        } else if (prev) {
          prev.to += gap.length;
          prev.text += gap;
        }
        removed = true;
      }
      await flush();
    },
    reveal: () => {
      if (!isCurrent()) {
        throw Error(label('Reopen Notes to view the excerpt.', '请重新打开「笔记」以查看此摘录。'));
      }
      showNotebook();
      if (!active()) {
        return;
      }
      const start = Math.min(range.to, range.from + range.text.indexOf('>'));
      view.dispatch({ effects: EditorView.scrollIntoView(start, { y: 'center' }) });
      view.scrollDOM.tabIndex = -1;
      view.scrollDOM.focus({ preventScroll: true });
    }
  };
}
