import type { ChatSource, JournalNote, SourceRecord } from '../shared/types.js';
import type { SelectionContext } from './selection-context.js';

export interface AnswerQuote {
  turn: number;
  text: string;
}
export interface MessageDraft {
  text: string;
  quote?: AnswerQuote;
}
export interface DiscussionRef {
  source: ChatSource;
  thread: string;
}
interface SavedQuestions extends DiscussionRef {
  active: string;
  drafts: [string, MessageDraft][];
  updated: number;
}

const prefix = (docId: string) => 'reader.question-draft.' + encodeURIComponent(docId) + '/';

function readQuestions(docId: string, thread: string): SavedQuestions | undefined {
  try {
    const raw = sessionStorage.getItem(prefix(docId) + thread);
    if (!raw) {
      return;
    }
    const saved = JSON.parse(raw) as SavedQuestions;
    if (
      saved?.thread !== thread ||
      !/^selection-[a-f\d]{64}$/u.test(thread) ||
      saved.source?.docId !== docId ||
      !Array.isArray(saved.drafts) ||
      !saved.drafts.length ||
      typeof saved.active !== 'string' ||
      !Number.isInteger(saved.source.page) ||
      saved.source.page < 1 ||
      !['source', 'translation'].includes(saved.source.side) ||
      [
        saved.source.selected,
        saved.source.original,
        saved.source.context,
        saved.source.anchor,
        saved.source.label,
        saved.source.title
      ].some(s => typeof s !== 'string') ||
      !URL.canParse(saved.source.sourceUrl)
    ) {
      return;
    }
    if (
      saved.drafts.every(
        pair =>
          Array.isArray(pair) &&
          typeof pair[0] === 'string' &&
          typeof pair[1]?.text === 'string' &&
          (!pair[1].quote ||
            (Number.isInteger(pair[1].quote.turn) && typeof pair[1].quote.text === 'string'))
      )
    ) {
      return saved;
    }
  } catch {
    /* A live conversation also keeps its drafts in memory. */
  }
  return undefined;
}

export function saveQuestions(
  ref: DiscussionRef,
  active: string,
  drafts: Map<string, MessageDraft>
): void {
  try {
    const key = prefix(ref.source.docId) + ref.thread;
    const pending = [...drafts].filter(([, draft]) => draft.text.trim());
    if (pending.length) {
      sessionStorage.setItem(
        key,
        JSON.stringify({ ...ref, active, drafts: pending, updated: Date.now() })
      );
    } else {
      sessionStorage.removeItem(key);
    }
    window.dispatchEvent(new CustomEvent('reader-question-drafts', { detail: ref.source.docId }));
  } catch {
    /* Storage can be unavailable. The current session still works. */
  }
}

export function hydrateSavedDrafts(
  docId: string,
  thread: string,
  state: { drafts: Map<string, MessageDraft>; activeDraft: string; pending?: unknown },
  draftEdited = false
): boolean {
  // INVARIANT: Only hydrate stored drafts when the composer is untouched and idle so user edits are never clobbered.
  if (draftEdited || state.pending || [...state.drafts.values()].some(draft => draft.text)) {
    return false;
  }
  const saved = readQuestions(docId, thread);
  if (!saved) {
    return false;
  }
  for (const [key, draft] of saved.drafts) {
    state.drafts.set(key, draft);
  }
  state.activeDraft = saved.drafts.some(([key]) => key === saved.active)
    ? saved.active
    : saved.drafts[0][0];
  return true;
}

export function paperQuestions(docId: string): SavedQuestions[] {
  const found: SavedQuestions[] = [];
  const start = prefix(docId);
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (!key?.startsWith(start)) {
        continue;
      }
      const saved = readQuestions(docId, key.slice(start.length));
      if (saved?.drafts.length) {
        found.push(saved);
      }
    }
  } catch {
    /* No stored drafts in this tab. */
  }
  return found.sort((a, b) => b.updated - a.updated);
}

export interface NoteDraft {
  base?: JournalNote;
  origin: Pick<SelectionContext, 'source' | 'original' | 'selection'>;
  text: string;
  start: number;
  end: number;
  createId: string;
  additional: boolean;
  saving?: Promise<void>;
  error?: string;
  conflict?: { latest?: JournalNote };
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const matchesSource = (s: SourceRecord | undefined, t: SourceRecord): boolean =>
  Boolean(
    s &&
    s.docId === t.docId &&
    s.page === t.page &&
    s.anchor === t.anchor &&
    [s.title, s.label, s.sourceUrl].every(isStr)
  );

export function restoreNoteDraft(key: string, source: SourceRecord): NoteDraft | undefined {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) {
      return undefined;
    }
    const d = JSON.parse(raw) as Partial<NoteDraft>;
    const okBase =
      d.base === undefined ||
      (matchesSource(d.base, source) &&
        [d.base.id, d.base.text, d.base.quote, d.base.createdAt, d.base.updatedAt].every(isStr));
    const okRange =
      Number.isInteger(d.start) &&
      Number.isInteger(d.end) &&
      d.start! >= 0 &&
      d.end! >= d.start! &&
      d.end! <= (d.text?.length ?? -1);
    const okOrigin = Boolean(
      d.origin &&
      matchesSource(d.origin.source, source) &&
      [d.origin.original, d.origin.selection, d.text, d.createId].every(isStr)
    );
    if (!okOrigin || typeof d.additional !== 'boolean' || !okRange || !okBase) {
      return undefined;
    }
    return {
      origin: d.origin!,
      base: d.base,
      text: d.text!,
      start: d.start!,
      end: d.end!,
      createId: d.createId!,
      additional: d.additional
    };
  } catch {
    return undefined;
  }
}

export function persistNoteDraft(key: string, draft?: NoteDraft): void {
  try {
    if (!draft) {
      sessionStorage.removeItem(key);
      return;
    }
    const { origin, base, text, start, end, createId, additional } = draft;
    sessionStorage.setItem(
      key,
      JSON.stringify({ origin, base, text, start, end, createId, additional })
    );
  } catch {}
}
