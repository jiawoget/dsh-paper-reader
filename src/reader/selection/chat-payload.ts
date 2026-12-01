import {
  maxPreviousMaterials,
  type ChatSource,
  type Operations,
  type ReadingSide
} from '../../shared/types.js';
import { selectionEvidenceScope, type EvidenceScope } from '../../shared/chat-grounding.js';
import { DEFAULT_TARGET_LANGUAGE } from '../../shared/languages.js';
import { createChatStream, type ChatStreamController } from '../chat/use-chat-stream.js';
import type { AnswerQuote, MessageDraft } from '../discussion-drafts.js';
import { screenshotFigureLabel } from '../pdf/region-geometry.js';
import {
  chatSource,
  isScreenshotAnchor,
  materialKey,
  notesForRecordedSource,
  notesForSelection,
  previousDiscussionSources,
  readerNoteTexts,
  selectionKey,
  type SelectionContext
} from '../selection-context.js';
import { api, readerLabel as label, type ReaderPort } from '../ui.js';
import { hydrateSavedDrafts } from '../discussion-drafts.js';
import type { SelectionNotesStore } from './notes-store.js';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  quote?: AnswerQuote;
  source?: ChatSource;
  requestId?: string;
  evidenceScope?: EvidenceScope;
}

export interface ChatPendingRequest {
  item?: SelectionContext;
  savingNotes?: SelectionNotesStore;
  requestId?: string;
  mode: Operations['ai'][0]['mode'];
  prompt: string;
  draftKey?: string;
  quote?: AnswerQuote;
  payload?: Operations['ai'][0];
  side?: ReadingSide;
}

export interface ChatState {
  restored?: Promise<void>;
  turns: ChatTurn[];
  drafts: Map<string, MessageDraft>;
  activeDraft: string;
  isolated?: boolean;
  pending?: ChatPendingRequest;
  failure?: { request: ChatPendingRequest; error: string };
  stopped?: { request: ChatPendingRequest; answer: string };
  meanings?: Record<string, string>;
  draftSource?: ChatSource;
  stream: ChatStreamController;
}

export function createChatState(): ChatState {
  return {
    turns: [],
    activeDraft: 'paper',
    drafts: new Map([['paper', { text: '' }]]),
    stream: createChatStream()
  };
}

export function shortSummary(text: string): string {
  const words = text.replace(/\s+/gu, ' ').trim();
  return words.length > 46 ? words.slice(0, 45) + '…' : words;
}

export function earlierSourcesFor(turns: readonly ChatTurn[], current: ChatSource): ChatSource[] {
  const sources = turns.flatMap(t => (t.role === 'assistant' && t.source ? [t.source] : []));
  return previousDiscussionSources(sources, current);
}

export function materialCaption(
  turns: readonly ChatTurn[],
  current: ChatSource,
  source: ChatSource
): string {
  if (!isScreenshotAnchor(source.anchor)) {
    return shortSummary(source.selected);
  }
  const ordered = new Map<string, ChatSource>();
  for (const turn of turns) {
    if (turn.source) {
      ordered.set(materialKey(turn.source), turn.source);
    }
  }
  ordered.set(materialKey(current), current);
  const name = screenshotFigureLabel(source.label);
  const matching = [...ordered.values()].filter(
    entry => isScreenshotAnchor(entry.anchor) && screenshotFigureLabel(entry.label) === name
  );
  const index = matching.findIndex(entry => materialKey(entry) === materialKey(source)) + 1;
  if (name && matching.length === 1) {
    return name;
  }
  return (name ? name + ' · ' : '') + label('Crop ', '选区 ') + index;
}

export async function buildSelectionAiPayload(
  app: ReaderPort,
  thread: string,
  turns: readonly ChatTurn[],
  request: ChatPendingRequest,
  item: SelectionContext,
  isolated: boolean
): Promise<Operations['ai'][0]> {
  const savedNotes = request.mode === 'translate' ? [] : app.state.notes;
  const history = isolated
    ? []
    : turns.slice(-16).map(turn => ({
        role: turn.role,
        content: (turn.quote
          ? 'Quoted AI answer\n' + turn.quote.text + '\n\n' + turn.content
          : turn.content
        ).slice(0, 48_000)
      }));
  const place =
    app.doc.kind === 'web' ? item.source.label || 'Article' : 'Page ' + item.source.page;
  const context = [item.source.title + ' · ' + place, item.context];
  if (item.hit.side === 'translation' && !item.context.includes(item.original)) {
    context.push('Original passage\n' + item.original);
  }
  const prior = isolated ? [] : earlierSourcesFor(turns, chatSource(item));
  if (prior.length > maxPreviousMaterials) {
    throw Error(
      label(
        'Start a separate question to use more material.',
        '这次讨论的材料已满，可从选区单独提问。'
      )
    );
  }
  const previousMaterial = prior.length
    ? await Promise.all(
        prior.map(async source => ({
          label: source.label,
          text: isScreenshotAnchor(source.anchor) ? source.context : source.selected,
          readerNotes: readerNoteTexts(notesForRecordedSource(savedNotes, source)),
          image: isScreenshotAnchor(source.anchor)
            ? await app.discussionScreenshot(source)
            : undefined
        }))
      )
    : undefined;
  const target = app.state.settings.targetLanguage || DEFAULT_TARGET_LANGUAGE;
  const evidenceScope = selectionEvidenceScope({
    isCrop: item.hit.regionText !== undefined,
    isolated,
    page: item.source.page,
    priorPages: prior.map(s => s.page)
  });
  return {
    mode: request.mode,
    text: item.selection,
    context: context.join('\n\n'),
    evidenceScope,
    ...(item.hit.regionText !== undefined && {
      image: item.hit.image,
      regionText: item.hit.regionText
    }),
    previousMaterial,
    readerNotes: readerNoteTexts(notesForSelection(savedNotes, item)),
    question: request.mode === 'followup' ? request.prompt : undefined,
    answerQuote: request.quote?.text,
    history,
    targetLanguage:
      request.mode === 'translate' && item.hit.side === 'translation' ? 'English' : target,
    record: {
      docId: item.source.docId,
      requestId: request.requestId!,
      thread,
      question: request.prompt,
      source: chatSource(item),
      answerQuote: request.quote?.text,
      answerTurn: request.quote?.turn
    }
  };
}

export function restoreChatHistory(
  docId: string,
  thread: string,
  state: ChatState,
  draftEdited: boolean
): Promise<void> {
  return (state.restored ??= (async () => {
    hydrateSavedDrafts(docId, thread, state, draftEdited);
    const { exchanges } = await api('chat.history', { docId, thread });
    if (state.turns.length) {
      return;
    }
    for (const entry of exchanges) {
      const quote = entry.answerQuote
        ? { turn: entry.answerTurn ?? 0, text: entry.answerQuote }
        : undefined;
      state.turns.push(
        { role: 'user', content: entry.question, quote, source: entry.source },
        {
          role: 'assistant',
          content: entry.answer,
          source: entry.source,
          requestId: entry.requestId,
          evidenceScope: entry.evidenceScope
        }
      );
    }
  })().catch(error => {
    state.restored = undefined;
    throw error;
  }));
}

export function focusReplyInLog(log: HTMLElement, replyId: string): boolean {
  const answer = log.querySelector<HTMLElement>(`[data-reply-id="${CSS.escape(replyId)}"]`);
  if (!answer) {
    return false;
  }
  answer.focus({ preventScroll: true });
  const question = answer.closest('.chat-turn')?.previousElementSibling;
  if (question) {
    log.scrollTop += question.getBoundingClientRect().top - log.getBoundingClientRect().top;
  } else {
    answer.scrollIntoView({ block: 'nearest' });
  }
  return true;
}

export function commitAiReply(
  state: ChatState,
  request: ChatPendingRequest,
  item: SelectionContext,
  replyText: string,
  draft?: MessageDraft
): void {
  state.turns.push(
    {
      role: 'user',
      content: request.prompt,
      quote: request.quote,
      source: request.payload?.record?.source
    },
    {
      role: 'assistant',
      content: replyText,
      source: request.payload?.record?.source,
      requestId: request.requestId,
      evidenceScope: request.payload?.evidenceScope
    }
  );
  if (request.mode !== 'followup') {
    (state.meanings ??= {})[selectionKey(item) + request.side] = replyText;
  }
  if (request.draftKey && request.quote && !draft?.text && state.activeDraft === request.draftKey) {
    state.drafts.delete(request.draftKey);
    state.activeDraft = 'paper';
  }
}

export function spliceTurnPair(turns: ChatTurn[], requestId: string): void {
  const i = turns.findIndex(t => t.role === 'assistant' && t.requestId === requestId);
  if (i >= 0) {
    const start = i > 0 && turns[i - 1].role === 'user' ? i - 1 : i;
    turns.splice(start, i - start + 1);
  }
}
