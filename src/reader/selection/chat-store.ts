import { signal } from '@preact/signals';
import type { ChatSource } from '../../shared/types.js';
import { selectedAnswer } from '../answer-markdown.js';
import { settleStreamFailure } from '../chat/use-chat-stream.js';
import {
  hydrateSavedDrafts,
  saveQuestions,
  type AnswerQuote,
  type DiscussionRef,
  type MessageDraft
} from '../discussion-drafts.js';
import { questionConnected } from '../question-model.js';
import { chatSource, materialKey, type SelectionContext } from '../selection-context.js';
import {
  api,
  apiStream,
  byId,
  message,
  readerLabel as label,
  toast,
  type ReaderPort
} from '../ui.js';
import {
  buildSelectionAiPayload,
  commitAiReply,
  earlierSourcesFor,
  focusReplyInLog,
  materialCaption,
  restoreChatHistory,
  spliceTurnPair,
  type ChatPendingRequest,
  type ChatState
} from './chat-payload.js';
import type { SelectionNotesStore } from './notes-store.js';

const quoteKey = (quote: AnswerQuote) => JSON.stringify([quote.turn, quote.text]);

export class SelectionChatStore {
  readonly rev = signal(0);
  openState = false;
  selected?: AnswerQuote;
  draftExcerpt?: AnswerQuote;
  clearReset = 0;

  private readonly events = new AbortController();
  private dragging = false;
  private draftEdited = false;
  private logEl: HTMLElement | null = null;
  private pendingFocus?: 'input' | 'log' | { replyId: string };

  constructor(
    readonly app: ReaderPort,
    readonly item: SelectionContext,
    readonly thread: string,
    readonly state: ChatState,
    readonly notes: SelectionNotesStore,
    private readonly engage: () => void,
    readonly previous?: DiscussionRef
  ) {
    const opt = { signal: this.events.signal };
    document.addEventListener(
      'pointerup',
      () => {
        if (this.dragging) {
          this.dragging = false;
          this.captureSelection();
        }
      },
      opt
    );
    document.addEventListener(
      'pointercancel',
      () => {
        this.dragging = false;
      },
      opt
    );
    document.addEventListener(
      'selectionchange',
      () => {
        if (!this.dragging) {
          this.captureSelection();
        }
      },
      opt
    );
  }

  bump = () => void (this.rev.value += 1);
  onLogPointerDown = () => {
    this.dragging = true;
  };
  draft = (): MessageDraft => this.state.drafts.get(this.state.activeDraft)!;
  explainPrompt = () =>
    this.item.hit.regionText === undefined
      ? label('Explain this passage.', '解释这段原文。')
      : label('Explain this screenshot.', '解释这张截图。');
  earlierSources = (current = chatSource(this.item)) =>
    earlierSourcesFor(this.state.turns, current);
  sourceCaption = (source: ChatSource) =>
    materialCaption(this.state.turns, chatSource(this.item), source);
  abort = () => this.state.stream.abort();
  hide = () => {
    this.openState = false;
    this.bump();
  };
  toggleIsolated = () => {
    this.state.isolated = !this.state.isolated;
    this.bump();
  };
  deleteStopped = () => {
    this.state.stopped = undefined;
    this.bump();
  };
  setActiveDraft = (key: string) => {
    this.state.activeDraft = key;
    this.pendingFocus = 'input';
    this.bump();
  };
  setDraftText = (text: string) => {
    this.draft().text = text;
    this.rememberDraft();
    this.bump();
  };

  setDomRefs(log: HTMLElement | null, input: HTMLTextAreaElement | null): void {
    this.logEl = log;
    if (!this.openState || !this.pendingFocus) {
      return;
    }
    const target = this.pendingFocus;
    if (target === 'input' && input) {
      this.pendingFocus = undefined;
      input.focus({ preventScroll: true });
    } else if (target === 'log' && log) {
      this.pendingFocus = undefined;
      log.focus({ preventScroll: true });
    } else if (typeof target === 'object' && log && focusReplyInLog(log, target.replyId)) {
      this.pendingFocus = undefined;
    }
  }

  private rememberDraft(): void {
    this.draftEdited = true;
    saveQuestions(
      { thread: this.thread, source: this.state.draftSource ?? chatSource(this.item) },
      this.state.activeDraft,
      this.state.drafts
    );
  }

  private restore(): Promise<void> {
    return restoreChatHistory(this.item.source.docId, this.thread, this.state, this.draftEdited);
  }

  open(intent: 'ask' | 'explain', remember = true, replyId?: string): void | Promise<void> {
    if (remember) {
      this.engage();
      this.state.draftSource = chatSource(this.item);
      if (this.state.restored && [...this.state.drafts.values()].some(d => d.text)) {
        this.rememberDraft();
      }
    }
    this.openState = true;
    // INVARIANT: Hydrate sessionStorage drafts synchronously before first render so reopening never flashes an empty composer.
    hydrateSavedDrafts(this.item.source.docId, this.thread, this.state, this.draftEdited);
    if (replyId) {
      this.pendingFocus = { replyId };
    } else {
      this.pendingFocus = intent === 'ask' ? 'input' : 'log';
    }
    this.bump();
    if (replyId) {
      return this.restore().then(() => {
        if (!this.events.signal.aborted) {
          this.pendingFocus = { replyId };
          this.bump();
        }
      });
    }
    void this.restore().then(
      () => this.bump(),
      err => toast(message(err))
    );
    if (intent === 'explain') {
      return this.ask({ mode: 'explain', prompt: this.explainPrompt() });
    }
  }

  clearSelection(): void {
    if (this.selected) {
      this.selected = undefined;
      this.bump();
    }
  }

  captureSelection(): void {
    if (
      !this.openState ||
      !this.logEl?.isConnected ||
      byId('card').dataset.workspace === 'note' ||
      document.activeElement?.closest('.answer-notebook')
    ) {
      return;
    }
    const sel = selectedAnswer(this.logEl);
    if (!sel) {
      this.clearSelection();
      return;
    }
    const turn = Number(sel.body.dataset.turn);
    if (this.selected?.text !== sel.text || this.selected.turn !== turn) {
      this.selected = { turn, text: sel.text };
      this.draftExcerpt = undefined;
      this.bump();
    }
  }

  useQuote(quote: AnswerQuote): void {
    const key = quoteKey(quote);
    if (!this.state.drafts.has(key)) {
      this.state.drafts.set(key, { quote, text: '' });
    }
    this.state.activeDraft = key;
    this.selected = this.draftExcerpt = undefined;
    document.getSelection()?.removeAllRanges();
    this.pendingFocus = 'input';
    this.bump();
  }

  insertQuoteIntoNote(quote: AnswerQuote, onEditNote?: () => void): void {
    this.draftExcerpt = quote;
    this.bump();
    onEditNote?.();
    this.notes.insertExcerpt(quote.text);
  }

  openSource(source: ChatSource): Promise<void> {
    const url = new URL(source.sourceUrl);
    const turn = this.state.turns.findLast(
      e => e.requestId && e.source && materialKey(e.source) === materialKey(source)
    );
    if (turn?.requestId) {
      url.searchParams.set('reply', turn.requestId);
    }
    return this.app.openNotebookSource(url);
  }

  async deleteTurn(requestId: string): Promise<void> {
    await api('chat.delete', { docId: this.item.source.docId, requestId });
    spliceTurnPair(this.state.turns, requestId);
    this.clearSelection();
    this.app.discussionChanged?.(this.item.source.docId);
    this.bump();
  }

  async clearThread(): Promise<void> {
    await api('chat.delete', { docId: this.item.source.docId, thread: this.thread });
    this.state.turns.length = 0;
    this.state.stopped = this.state.failure = undefined;
    this.clearSelection();
    this.app.discussionChanged?.(this.item.source.docId);
    this.bump();
  }

  async ask(request: ChatPendingRequest): Promise<void> {
    const { state } = this;
    if (state.pending || !questionConnected(this.app.state.settings)) {
      return;
    }
    const questionModel = this.app.state.settings.questionModel ?? null;
    const item = (request.item ??= this.item);
    const draft = request.draftKey ? state.drafts.get(request.draftKey) : undefined;
    if (draft?.text.trim() === request.prompt) {
      draft.text = '';
    }
    const sig = state.stream.start(label('Waiting for a reply…', '正在回答…'));
    state.stopped = state.failure = undefined;
    state.pending = request;
    this.clearReset += 1;
    this.bump();
    try {
      if (!request.payload && request.mode !== 'translate') {
        if (this.notes.saving) {
          request.savingNotes ??= this.notes;
        }
        await request.savingNotes?.waitForSave();
        request.savingNotes = undefined;
      }
      await this.restore();
      request.side ??= item.hit.side;
      request.requestId ??= crypto.randomUUID();
      request.payload ??= await buildSelectionAiPayload(
        this.app,
        this.thread,
        state.turns,
        request,
        item,
        Boolean(state.isolated)
      );
      if (sig.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const reply = await apiStream(
        'ai',
        { ...request.payload, questionModel },
        d => state.stream.push(d),
        sig
      );
      state.stream.finish();
      this.app.discussionChanged?.(item.source.docId);
      commitAiReply(state, request, item, reply.text, draft);
      void item.record?.(reply.text).catch(err => toast(message(err)));
    } catch (error) {
      settleStreamFailure({
        aborted: sig.aborted,
        streamText: state.stream.finish(),
        restoreDraft: () => {
          if (draft && !draft.text) {
            draft.text = request.prompt;
          }
        },
        onStopped: answer => {
          state.stopped = { request, answer };
        },
        onError: () => {
          state.failure = { request, error: message(error) };
        }
      });
    } finally {
      state.pending = undefined;
      this.rememberDraft();
      this.bump();
    }
  }

  refresh = () => {
    if (this.openState) {
      this.bump();
    }
  };
  destroy = () => {
    this.events.abort();
    this.openState = false;
    this.selected = undefined;
  };
}
