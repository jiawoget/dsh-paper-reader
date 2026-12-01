import { signal } from '@preact/signals';
import type { ChatExchange, ChatRequest, ChatSource, DocumentInfo } from '../shared/types.js';
import { selectedAnswer } from './answer-markdown.js';
import { settleStreamFailure } from './chat-stream.js';
import { createChatStream, type ChatStreamController } from './chat/use-chat-stream.js';
import type { DiscussionRef } from './discussion-drafts.js';
import { gatherPaperEvidence } from './paper-evidence.js';
import type { PdfDocument } from './pdf-view.js';
import { questionConnected } from './question-model.js';
import { api, apiStream, el, message, readerLabel as label, type ReaderPort } from './ui.js';

export interface PaperConversation {
  draft: string;
  exchanges: ChatExchange[];
  loaded: boolean;
  version: number;
  source?: ChatSource;
  pending?: ChatRequest;
  retry?: ChatRequest;
  issue?: string;
  stopped?: { request: ChatRequest; answer: string };
  stream: ChatStreamController;
}

export class PaperChatStore {
  readonly root = el('section', 'paper-chat');
  readonly rev = signal(0);
  doc?: DocumentInfo;
  expanded = localStorage.getItem('reader.paper-chat.open') === 'true';
  candidate?: ChatSource;
  excerpt?: { exchangeId: string; text: string };
  ratio = Number(localStorage.getItem('reader.paper-chat.ratio')) || 0.36;
  clearReset = 0;

  protected readonly convs = new Map<string, PaperConversation>();
  protected readonly events = new AbortController();
  private pdf?: PdfDocument;
  private logEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private pendingScroll?: number;
  private pendingFocus = false;

  constructor(readonly app: ReaderPort) {
    this.syncRoot();
    const opt = { signal: this.events.signal };
    document.addEventListener('selectionchange', () => this.syncSelection(), opt);
    window.addEventListener('reader-layout-reset', () => this.applyRatio(0.36, true), opt);
    window.addEventListener(
      'reader-question-drafts',
      ev => {
        if (this.expanded && (ev as CustomEvent<string>).detail === this.doc?.id) {
          this.bump();
        }
      },
      opt
    );
  }
  private syncRoot(): void {
    this.root.dataset.open = String(this.expanded);
    this.root.ariaLabel = this.doc?.book
      ? label('Section chat', '本节问答')
      : label('Paper chat', '全文问答');
    this.root.style.setProperty('--chat-height', `${Math.round(this.ratio * 100)}dvh`);
  }
  bump(docId?: string): void {
    if (!docId || docId === this.doc?.id) {
      this.syncRoot();
      this.rev.value += 1;
    }
  }
  current = () => (this.doc ? this.convs.get(this.doc.id) : undefined);
  private ready() {
    const st = this.current();
    return this.doc && st ? { doc: this.doc, st } : undefined;
  }
  render = () => this.bump();
  open = () => this.setOpen(true, true);
  abort = () => this.current()?.stream.abort();
  get readingPosition(): number | undefined {
    return this.expanded ? (this.logEl?.scrollTop ?? 0) : undefined;
  }
  location = (s: ChatSource) =>
    this.doc?.kind === 'web'
      ? s.label || label('Article', '文章')
      : label(`p. ${s.page}`, `第 ${s.page} 页`);
  summaryText(): string {
    const st = this.current();
    if (st?.source) {
      return label('Selection · ', '选段 · ') + this.location(st.source);
    }
    const n = st?.exchanges.length ?? 0;
    return n ? n + label(n === 1 ? ' exchange' : ' exchanges', ' 轮问答') : '';
  }
  setDomRefs(logEl: HTMLElement | null, inputEl: HTMLTextAreaElement | null): void {
    this.logEl = logEl;
    this.inputEl = inputEl;
    if (this.expanded && logEl && this.pendingScroll !== undefined) {
      logEl.scrollTop = this.pendingScroll;
      this.pendingScroll = undefined;
    }
    if (this.expanded && inputEl && this.pendingFocus) {
      this.pendingFocus = false;
      inputEl.focus({ preventScroll: true });
    }
  }
  setOpen(open: boolean, activate = false): void {
    this.expanded = open;
    localStorage.setItem('reader.paper-chat.open', String(open));
    this.bump();
    if (open && activate) {
      if (this.doc) {
        void this.reload(this.doc.id);
      }
      this.focusInput();
    }
  }
  private focusInput(): void {
    if (this.inputEl && this.expanded) {
      this.inputEl.focus({ preventScroll: true });
    } else {
      this.pendingFocus = true;
    }
  }
  document(doc: DocumentInfo, pdf?: PdfDocument): void {
    this.current()?.stream.cancel();
    this.clearReset += 1;
    this.excerpt = this.candidate = undefined;
    this.doc = doc;
    this.pdf = pdf;
    if (!this.convs.has(doc.id)) {
      this.convs.set(doc.id, {
        draft: '',
        exchanges: [],
        loaded: false,
        version: 0,
        stream: createChatStream()
      });
    }
    this.bump();
    if (this.expanded) {
      void this.reload(doc.id);
    }
  }
  selected(source?: ChatSource): void {
    if (source && source.docId !== this.doc?.id) {
      return;
    }
    this.candidate = source;
    const st = this.current();
    if (source && st?.source?.sourceUrl === source.sourceUrl && !st.pending) {
      st.source = source;
    }
    this.bump();
  }
  updateCurrent(
    patch: Partial<Pick<PaperConversation, 'source' | 'draft' | 'stopped'>>,
    focus = false
  ): void {
    const st = this.current();
    if (!st) {
      return;
    }
    Object.assign(st, patch);
    this.bump();
    if (focus) {
      this.focusInput();
    }
  }
  applyRatio(value: number, persist: boolean): void {
    this.ratio = Math.min(0.72, Math.max(0.2, value));
    if (persist) {
      localStorage.setItem('reader.paper-chat.ratio', String(this.ratio));
    }
    this.bump();
  }
  restorePosition(scroll: number): void {
    this.pendingScroll = scroll;
    this.setOpen(true);
    if (this.logEl) {
      this.logEl.scrollTop = scroll;
      this.pendingScroll = undefined;
    }
  }
  private syncSelection(): void {
    if (!this.expanded || !this.logEl || document.activeElement?.closest('.answer-notebook')) {
      return;
    }
    const sel = selectedAnswer(this.logEl);
    const id = sel?.body.dataset.exchangeId;
    const next = sel && id ? { exchangeId: id, text: sel.text } : undefined;
    if (this.excerpt?.exchangeId !== next?.exchangeId || this.excerpt?.text !== next?.text) {
      this.excerpt = next;
      this.bump();
    }
  }
  async reload(docId: string): Promise<void> {
    const st = this.convs.get(docId);
    if (!st) {
      return;
    }
    const ver = ++st.version;
    try {
      const { exchanges } = await api('chat.history', { docId });
      if (ver !== st.version) {
        return;
      }
      st.exchanges = exchanges;
      st.loaded = true;
      st.issue = st.retry ? st.issue : undefined;
    } catch (error) {
      if (ver === st.version) {
        st.issue = message(error);
      }
    }
    this.bump(docId);
  }
  async resume(ref: DiscussionRef, requestId?: string): Promise<void> {
    await this.app.resumeDiscussion(ref, requestId);
    this.setOpen(false);
  }
  async revealExchange(id: string): Promise<void> {
    const ctx = this.ready();
    if (!ctx) {
      return;
    }
    await this.reload(ctx.doc.id);
    if (this.doc !== ctx.doc) {
      return;
    }
    const ex = ctx.st.exchanges.find(t => t.requestId === id);
    const missing = label(
      'This discussion is unavailable in this paper.',
      '本篇论文中找不到这条问答。'
    );
    if (!ex) {
      throw Error(ctx.st.issue || missing);
    }
    if (ex.source && ex.thread !== 'paper') {
      await this.resume({ source: ex.source, thread: ex.thread }, id);
      return;
    }
    this.setOpen(true);
    await new Promise(resolve => requestAnimationFrame(resolve));
    const answer = this.logEl?.querySelector<HTMLElement>(
      `.paper-answer[data-exchange-id="${CSS.escape(id)}"]`
    );
    if (!answer) {
      throw Error(missing);
    }
    answer.scrollIntoView({ block: 'nearest' });
    answer.focus({ preventScroll: true });
  }
  async deleteExchange(requestId?: string): Promise<void> {
    const ctx = this.ready();
    if (!ctx) {
      return;
    }
    const { doc, st } = ctx;
    if (!requestId) {
      await api('chat.delete', { docId: doc.id, thread: 'paper' });
      st.exchanges = st.exchanges.filter(t => t.thread !== 'paper');
      st.stopped = st.retry = st.issue = undefined;
      this.bump(doc.id);
      void this.reload(doc.id);
      return;
    }
    const removed = st.exchanges.find(t => t.requestId === requestId);
    await api('chat.delete', { docId: doc.id, requestId });
    st.exchanges = st.exchanges.filter(t => t.requestId !== requestId);
    if (removed && removed.thread !== 'paper') {
      this.app.exchangeDeleted?.(removed.thread, requestId);
    }
    this.bump(doc.id);
  }
  async send(retry?: ChatRequest): Promise<void> {
    const ctx = this.ready();
    if (!ctx || ctx.st.pending || !questionConnected(this.app.state.settings)) {
      return;
    }
    const { doc, st } = ctx;
    const q = st.draft.trim();
    const reuse = st.retry?.question === q && st.retry.source === st.source ? st.retry : undefined;
    const req = retry ??
      reuse ?? { docId: doc.id, requestId: crypto.randomUUID(), question: q, source: st.source };
    if (!req.question) {
      return;
    }
    const cleared = !retry && q === req.question ? st.draft : undefined;
    st.draft = cleared !== undefined ? '' : st.draft;
    const sig = st.stream.start(label('Reading the paper…', '正在阅读论文…'));
    st.stopped = st.issue = st.retry = undefined;
    st.pending = req;
    this.clearReset += 1;
    this.bump();
    try {
      const questionModel = this.app.state.settings.questionModel ?? null;
      const paper = await gatherPaperEvidence(
        doc,
        this.pdf,
        req,
        st.exchanges.slice(-2).map(t => t.question),
        question => api('chat.searchTerms', { question, questionModel }).then(r => r.text)
      );
      if (sig.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { text } = await apiStream(
        'chat.ask',
        { ...req, paper, questionModel },
        d => st.stream.push(d),
        sig
      );
      st.stream.finish();
      if (!st.exchanges.some(t => t.requestId === req.requestId)) {
        st.exchanges.push({
          ...req,
          thread: 'paper',
          answer: text,
          createdAt: new Date().toISOString()
        });
      }
      st.source = st.source === req.source ? undefined : st.source;
      await this.reload(doc.id);
    } catch (error) {
      settleStreamFailure({
        aborted: sig.aborted,
        streamText: st.stream.finish(),
        restoreDraft: () => {
          st.draft = cleared !== undefined && !st.draft ? cleared : st.draft;
        },
        onStopped: answer => {
          st.stopped = { request: req, answer };
        },
        onError: () => {
          st.issue = message(error);
          st.retry = req;
        }
      });
    } finally {
      st.pending = undefined;
      this.bump(doc.id);
    }
  }
  dispose(): void {
    this.events.abort();
    this.convs.forEach(c => c.stream.cancel());
  }
}
