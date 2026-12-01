import { DEFAULT_TARGET_LANGUAGE, targetLanguageBcp47 } from '../../shared/languages.js';
import {
  quoteLocator,
  writeSelectionRange,
  writeTranslatedLocator,
  type TranslatedLocator
} from '../../shared/source-link.js';
import type { SelectionHit, SourceRecord } from '../../shared/types.js';
import type { DiscussionRef } from '../discussion-drafts.js';
import { discussionId } from '../passage-links.js';
import type { PdfPageView } from '../pdf-view.js';
import { correspondingText, pairSelection } from '../pdf/alignment.js';
import { selectionRange } from '../saved-selection.js';
import { chatSource, type SelectionContext } from '../selection-context.js';
import { api, byId, readerLabel as label, sourceUrl, type ReaderPort } from '../ui.js';
import type { SelectionChatStore } from './chat-store.js';
import type { SelectionNotesStore } from './notes-store.js';

export interface CardPreviewData {
  unchanged?: boolean;
  tag?: string;
  showTag?: boolean;
  text?: string;
  isContext?: boolean;
  inline?: boolean;
  lang?: string;
  statusMessage?: string;
  statusActions?: Array<{ label: string; run: () => unknown }>;
}

export interface ActiveSelection {
  hit: SelectionHit;
  item: SelectionContext;
  thread: string;
  term: boolean;
  isRegion: boolean;
  selKey: string;
  notes: SelectionNotesStore;
  chat: SelectionChatStore;
  seenTranslations: Map<string, string | undefined>;
  scrollOrigin: { x: number; y: number };
  preview: CardPreviewData;
  sourceMode: boolean;
  canContinue?: DiscussionRef;
  target?: TranslatedLocator;
  range?: ReturnType<typeof selectionRange>;
}

const blockOf = (app: ReaderPort, id: string) => app.view?.blocks.find(b => b.id === id);

export function excerpt(text: string, limit: number): string {
  const normalized = text.replace(/\s+/gu, ' ').trim();
  const chars = Array.from(normalized);
  if (chars.length <= limit) {
    return normalized;
  }
  const prefix = chars.slice(0, limit).join('');
  const wordEnd = prefix.lastIndexOf(' ');
  return `${(wordEnd > limit * 0.7 ? prefix.slice(0, wordEnd) : prefix).trimEnd()}…`;
}

function isTerm(text: string): boolean {
  if (text.length > 56 || /[\r\n。！？；，、!?;:]|\.(?:\s|$)/u.test(text)) {
    return false;
  }
  const ideographs = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  return (ideographs?.length ?? 0) <= 8 && text.trim().split(/\s+/u).length <= 4;
}

export function sourceRecordFor(app: ReaderPort, hit: SelectionHit): SourceRecord {
  const { doc } = app;
  return {
    docId: doc.id,
    title: doc.title,
    page: hit.page,
    anchor: hit.id,
    label: hit.label,
    sourceUrl: sourceUrl(doc.id, hit.page, hit.id)
  };
}

function partTranslation(app: ReaderPort, part: NonNullable<SelectionHit['segments']>[number]) {
  if (part.translated) {
    return part.translated;
  }
  const cur = blockOf(app, part.id);
  return cur && (correspondingText(cur, part.original, 'original', part.offset) || cur.translation);
}

export function counterpartTextOf(app: ReaderPort, hit: SelectionHit, original: string) {
  if (hit.side === 'translation') {
    return original;
  }
  const parts = hit.segments ?? [];
  return parts.length
    ? parts
        .map(p => partTranslation(app, p))
        .filter(Boolean)
        .join('\n\n')
    : blockOf(app, hit.id)?.translation;
}

function currentContext(app: ReaderPort, hit: SelectionHit): string {
  const parts = hit.segments ?? [];
  const zh = parts.length
    ? parts
        .map(p => blockOf(app, p.id)?.translation)
        .filter(Boolean)
        .join('\n\n')
    : blockOf(app, hit.id)?.translation;
  return zh ? `Original passage\n${hit.context}\n\nTranslated passage\n${zh}` : hit.context;
}

export function buildSelectionSetup(
  app: ReaderPort,
  hit: SelectionHit,
  selection: string,
  saved?: DiscussionRef
) {
  const original =
    hit.sourceQuote || (hit.side === 'translation' ? hit.sourceText || hit.context : selection);
  const source = sourceRecordFor(app, hit);
  const url = new URL(source.sourceUrl);
  if (original) {
    url.searchParams.set('quote', quoteLocator(original));
  }
  const target =
    hit.side === 'translation' ? { text: selection, offset: hit.translatedOffset } : undefined;
  writeTranslatedLocator(url, target);
  const range = selectionRange(hit);
  writeSelectionRange(url, range);
  source.sourceUrl = saved?.source.sourceUrl ?? url.href;
  const term = !hit.image && isTerm(selection);
  const parts = hit.segments ?? [];
  const seenTranslations = new Map(parts.map(p => [p.id, blockOf(app, p.id)?.translation]));
  const translation = parts.length
    ? parts
        .map(p => p.translated)
        .filter(Boolean)
        .join('\n\n')
    : blockOf(app, hit.id)?.translation;
  const exactPair = parts.length
    ? parts.every(p => p.exactPair)
    : Boolean(blockOf(app, hit.id)?.translation && selection === blockOf(app, hit.id)?.text);
  const item: SelectionContext = {
    source,
    hit,
    original,
    selection,
    context: currentContext(app, hit),
    pairedTranslation: translation,
    exactPair,
    thread: saved?.thread,
    record: meaning =>
      api('history.add', {
        ...source,
        text: selection,
        meaning,
        context: currentContext(app, hit)
      }).then(() => app.refresh())
  };
  return { item, term, seenTranslations, target, range };
}

function counterpartTag(
  hit: SelectionHit,
  original: string,
  text: string,
  exactPair: boolean,
  isContext: boolean,
  blockTranslation?: string
): string {
  const sameBlock =
    hit.side === 'translation' ? original === hit.sourceText : text === blockTranslation;
  if (isContext) {
    return label(
      `${hit.side === 'translation' ? 'Original' : 'Translated'}${sameBlock ? ' paragraph context' : ' sentence context'}`,
      `${hit.side === 'translation' ? '原文' : '译文'}${sameBlock ? '段落' : '句子'}`
    );
  }
  if (hit.side === 'translation') {
    return label('Original passage', '对应原文');
  }
  return exactPair
    ? label('Passage translation', '选段译文')
    : label('Translated paragraph context', '所在段落的译文');
}

function syncSegmentCache(app: ReaderPort, active: ActiveSelection): void {
  for (const p of active.hit.segments ?? []) {
    const cur = blockOf(app, p.id)?.translation;
    if (cur !== active.seenTranslations.get(p.id)) {
      active.seenTranslations.set(p.id, cur);
      p.translated = undefined;
      p.exactPair = false;
    }
  }
}

function syncSourcePair(app: ReaderPort, active: ActiveSelection, text: string | undefined): void {
  const { hit, item } = active;
  if (hit.side !== 'source') {
    return;
  }
  const parts = hit.segments ?? [];
  item.pairedTranslation = text || undefined;
  item.exactPair = parts.length
    ? parts.every(p => {
        if (p.exactPair) {
          return true;
        }
        const cur = blockOf(app, p.id);
        return Boolean(cur && pairSelection(cur, p.original, 'original', p.offset).exactPair);
      })
    : Boolean(blockOf(app, hit.id)?.translation && item.selection === blockOf(app, hit.id)?.text);
}

function unavailableFallback(app: ReaderPort, hasPartial: boolean): string {
  if (app.doc.kind === 'web') {
    return label('This paragraph has no saved translation yet.', '此段还没有译文。');
  }
  return hasPartial
    ? label('Translation is unavailable for part of this selection.', '部分选段暂无译文。')
    : label('Translation for this passage is unavailable.', '此段暂无译文。');
}

function buildPreviewData(
  app: ReaderPort,
  active: ActiveSelection,
  text: string | undefined,
  sourceMode: boolean,
  status?: PdfPageView['translationStatus'],
  needsStatus = false
): CardPreviewData {
  const { hit, item, term } = active;
  const isContext = term && !item.exactPair;
  const preview: CardPreviewData = {};
  if (term && text === item.selection) {
    preview.unchanged = true;
  } else if (text) {
    preview.tag = counterpartTag(
      hit,
      item.original,
      text,
      Boolean(item.exactPair),
      isContext,
      blockOf(app, hit.id)?.translation
    );
    preview.text = sourceMode && !term ? excerpt(text, 260) : text;
    preview.isContext = isContext;
    preview.inline = sourceMode || (term && !isContext);
    preview.showTag = (sourceMode && !item.exactPair) || (term && !isContext);
    if (hit.side === 'source') {
      preview.lang =
        targetLanguageBcp47(app.state.settings.targetLanguage || DEFAULT_TARGET_LANGUAGE) ||
        undefined;
    }
  }
  if (needsStatus) {
    preview.statusMessage = status?.message || unavailableFallback(app, Boolean(text));
    preview.statusActions = status?.actions;
  }
  return preview;
}

export function computeCardPreview(
  app: ReaderPort,
  active: ActiveSelection,
  workspace: 'note' | 'chat' | undefined,
  lastSig: string
): string | null {
  const { hit, item } = active;
  syncSegmentCache(app, active);
  const sourceMode =
    byId('reader').dataset.readingMode === 'source' && hit.side === 'source' && !workspace;
  active.sourceMode = sourceMode;
  const text = counterpartTextOf(app, hit, item.original);
  const parts = hit.segments ?? [];
  const needsStatus =
    sourceMode &&
    !hit.image &&
    hit.side === 'source' &&
    (!text || parts.some(p => !partTranslation(app, p)));
  const status = needsStatus ? (app.view as PdfPageView | undefined)?.translationStatus : undefined;
  const updatedContext = currentContext(app, hit);
  if (item.context !== updatedContext) {
    item.context = updatedContext;
    app.paperSelection?.(chatSource(item));
  }
  const sig = JSON.stringify([
    text ?? '',
    sourceMode,
    status?.message ?? '',
    status?.actions.length ?? 0
  ]);
  if (sig === lastSig) {
    return null;
  }
  syncSourcePair(app, active, text);
  active.preview = buildPreviewData(app, active, text, sourceMode, status, needsStatus);
  return sig;
}

export async function resolveRegionReopen(
  docId: string,
  hit: SelectionHit,
  currentThread?: string
): Promise<{ saved?: DiscussionRef; replyId?: string }> {
  const wanted = discussionId(new URL(location.href), 'reply');
  const { exchanges } = await api('chat.history', { docId });
  const matches = exchanges.filter(
    t => t.thread !== 'paper' && t.source?.page === hit.page && t.source.anchor === hit.id
  );
  const turn =
    matches.find(e => e.requestId === wanted) ??
    matches.findLast(e => e.thread === currentThread) ??
    matches.at(-1);
  return turn?.source
    ? { saved: { source: turn.source, thread: turn.thread }, replyId: turn.requestId }
    : {};
}
