import type { ChatExchange, ChatRequest, ChatSource, PaperEvidence } from '../shared/types.js';
import {
  createPageScorer,
  isEvidenceScope,
  paperEvidenceMeta,
  type EvidenceScope
} from '../shared/chat-grounding.js';
import { ReaderStore } from './reader-store.js';
import { getDocPages, searchDocPagesFts } from './research-store.js';
import { ReaderModel, type StreamOptions } from './reader-model.js';
import {
  address,
  inputObject,
  isObject,
  pageNumber,
  ServiceError,
  single,
  stringValue,
  type Input
} from './service-types.js';

const requestIdRe = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

function threadId(value: unknown): string {
  if (value === 'paper' || (typeof value === 'string' && /^selection-[a-f0-9]{64}$/.test(value))) {
    return value;
  }
  throw new ServiceError(400, 'Invalid conversation.');
}

function chatSource(input: unknown, docId: string): ChatSource | undefined {
  if (input === undefined) {
    return;
  }
  const source = inputObject(input);
  if (source.docId !== docId || (source.side !== 'source' && source.side !== 'translation')) {
    throw new ServiceError(400, 'This selection belongs to another document.');
  }
  return {
    docId,
    title: stringValue(source.title, 'document title', 2048),
    page: pageNumber(source.page),
    anchor: single(source.anchor, 'passage anchor', 4096),
    label: stringValue(source.label, 'label', 512),
    sourceUrl: address(source.sourceUrl),
    original: stringValue(source.original, 'original passage', 100_000),
    selected: stringValue(source.selected, 'selection', 100_000, true),
    context: stringValue(source.context, 'context', 120_000),
    side: source.side
  };
}

function evidence(value: unknown): PaperEvidence {
  const input = inputObject(value);
  const pageCount = pageNumber(input.pageCount);
  if (!Array.isArray(input.excerpts) || !input.excerpts.length || input.excerpts.length > 5000) {
    throw new ServiceError(400, 'The document needs searchable text to answer questions.');
  }
  let size = 0;
  const excerpts = input.excerpts.map(item => {
    const block = inputObject(item);
    const page = pageNumber(block.page);
    const text = stringValue(block.text, 'document evidence', 128_000, true);
    size += text.length;
    if (page > pageCount || size > 128_000) {
      throw new ServiceError(400, 'Check the size and page numbers of the paper excerpts.');
    }
    return { page, text };
  });
  return {
    title: stringValue(input.title, 'document title', 2048, true),
    pageCount,
    partial: input.partial === true,
    excerpts
  };
}

export class PaperDiscussions {
  private pending = new Map<string, { signature: string; result: Promise<{ text: string }> }>();
  constructor(
    private store: ReaderStore,
    private model: ReaderModel
  ) {}
  history(input: Input): { exchanges: ChatExchange[] } {
    return {
      exchanges: this.store.chatHistory(
        single(input.docId, 'document ID', 512, true),
        input.thread === undefined ? undefined : threadId(input.thread)
      )
    };
  }
  delete(input: Input): { deleted: number } {
    const docId = single(input.docId, 'document ID', 512, true);
    const requestId =
      input.requestId === undefined ? undefined : single(input.requestId, 'message ID', 36, true);
    if (requestId !== undefined && !requestIdRe.test(requestId)) {
      throw new ServiceError(400, 'Invalid message ID.');
    }
    const thread = input.thread === undefined ? undefined : threadId(input.thread);
    if (requestId === undefined && thread === undefined) {
      throw new ServiceError(400, 'Specify a message ID or conversation to delete.');
    }
    return { deleted: this.store.deleteChat(docId, { requestId, thread }) };
  }
  private augmentEvidence(docId: string, question: string, paper: PaperEvidence): PaperEvidence {
    const seen = new Set(paper.excerpts.map(e => e.page));
    if (!paper.partial && seen.size >= paper.pageCount) {
      return paper;
    }
    let pages: { page: number; text: string }[] = [];
    let ftsPages: number[] = [];
    try {
      this.store.withDb(false, db => {
        pages = getDocPages(db, docId);
        if (pages.length) {
          ftsPages = searchDocPagesFts(db, question, { docIds: [docId], limit: 4 }).map(
            hit => hit.page
          );
        }
      });
    } catch {
      return paper;
    }
    if (!pages.length) {
      return paper;
    }
    const ftsSet = new Set(ftsPages);
    const scorePage = createPageScorer(question);
    const candidates = pages
      .filter(p => !seen.has(p.page) && p.page <= paper.pageCount && p.text.trim())
      .map(p => ({ ...p, score: scorePage(p.page, p.text) + (ftsSet.has(p.page) ? 6 : 0) }))
      .filter(p => p.score > 0)
      .sort((a, b) => b.score - a.score || a.page - b.page);
    let size = paper.excerpts.reduce((sum, e) => sum + e.text.length, 0);
    const added: PaperEvidence['excerpts'] = [];
    for (const candidate of candidates.slice(0, 4)) {
      const text = candidate.text.slice(
        0,
        Math.min(candidate.text.length, Math.max(0, 128_000 - size))
      );
      if (!text.trim() || size + text.length > 128_000) {
        break;
      }
      added.push({ page: candidate.page, text });
      seen.add(candidate.page);
      size += text.length;
    }
    return added.length
      ? {
          ...paper,
          partial: paper.partial || seen.size < paper.pageCount,
          excerpts: [...paper.excerpts, ...added].sort((a, b) => a.page - b.page)
        }
      : paper;
  }
  ask(input: Input, options?: StreamOptions): Promise<{ text: string }> {
    return this.record(input, 'paper', async request => {
      const history = this.store
        .chatHistory(request.docId)
        .slice(-12)
        .map(turn => ({
          question: turn.question.slice(0, 4000),
          answer: turn.answer.slice(0, 6000),
          passage: turn.source?.selected.slice(0, 1500),
          page: turn.source?.page
        }));
      const paper = this.augmentEvidence(request.docId, request.question, evidence(input.paper));
      const meta = paperEvidenceMeta(paper);
      const reply = await this.model.paper(
        this.store.settings(),
        paper,
        history,
        request,
        input.questionModel,
        options
      );
      return {
        ...reply,
        evidenceScope: meta.scope,
        coverage: {
          pageCount: paper.pageCount,
          pagesUsed: meta.inspectedPages.length,
          partial: meta.uninspectedPages,
          inspectedPages: meta.inspectedPages
        }
      };
    });
  }
  passage(input: Input, options?: StreamOptions): Promise<{ text: string }> {
    if (input.record === undefined) {
      return this.model.passage(this.store.settings(), input, options);
    }
    const record = inputObject(input.record);
    const thread = threadId(record.thread);
    if (thread === 'paper' || !isObject(record.source)) {
      throw new ServiceError(400, 'A selection conversation needs a passage.');
    }
    if (input.evidenceScope !== undefined && !isEvidenceScope(input.evidenceScope)) {
      throw new ServiceError(400, 'Invalid evidence scope.');
    }
    const evidenceScope = input.evidenceScope;
    return this.record(record, thread, async () => ({
      ...(await this.model.passage(this.store.settings(), input, options)),
      evidenceScope
    }));
  }
  private record(
    input: Input,
    thread: string,
    complete: (request: ChatRequest) => Promise<{
      text: string;
      coverage?: ChatExchange['coverage'];
      evidenceScope?: EvidenceScope;
    }>
  ): Promise<{ text: string }> {
    const docId = single(input.docId, 'document ID', 512, true);
    const requestId = single(input.requestId, 'message ID', 36, true);
    if (!requestIdRe.test(requestId)) {
      throw new ServiceError(400, 'Invalid message ID.');
    }
    const question = stringValue(input.question, 'question', 16_000, true);
    const source = chatSource(input.source, docId);
    const answerQuote =
      input.answerQuote === undefined
        ? undefined
        : stringValue(input.answerQuote, 'quoted answer', 100_000, true);
    const answerTurn =
      typeof input.answerTurn === 'number' &&
      Number.isSafeInteger(input.answerTurn) &&
      input.answerTurn >= 0
        ? input.answerTurn
        : undefined;
    const request = { docId, requestId, thread, question, source, answerQuote, answerTurn };
    const identity = (entry: typeof request | ChatExchange) =>
      JSON.stringify([
        entry.docId,
        entry.thread,
        entry.question,
        entry.source,
        entry.answerQuote,
        entry.answerTurn
      ]);
    const signature = identity(request);
    const verify = (same: boolean) => {
      if (!same) {
        throw new ServiceError(409, 'This message ID was used for a different question.');
      }
    };
    const previous = this.store.chatExchange(requestId);
    if (previous) {
      verify(identity(previous) === signature);
      return Promise.resolve({ text: previous.answer });
    }
    const pending = this.pending.get(requestId);
    if (pending) {
      verify(pending.signature === signature);
      return pending.result;
    }
    const result = complete(request)
      .then(reply => {
        const saved = this.store.saveExchange({
          ...request,
          answer: reply.text,
          createdAt: new Date().toISOString(),
          coverage: reply.coverage,
          ...(reply.evidenceScope && { evidenceScope: reply.evidenceScope })
        });
        verify(identity(saved) === signature);
        return { text: saved.answer };
      })
      .finally(() => this.pending.delete(requestId));
    this.pending.set(requestId, { signature, result });
    return result;
  }
}
