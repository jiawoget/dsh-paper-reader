import type { AnnotationColor } from '../../shared/annotations.js';
import type { RegionIntent, SelectionHit } from '../../shared/types.js';
import type { DiscussionRef } from '../discussion-drafts.js';
import {
  chatSource,
  conversationThread,
  materialKey,
  selectionKey,
  type SelectionContext
} from '../selection-context.js';
import { notifySkinSelectionCard } from '../skin/host.js';
import { byId, message, readerLabel as label, toast, type ReaderPort } from '../ui.js';
import {
  anchorRectFor,
  applyCardPlacement,
  bindCardTracking,
  hasPassageGutter,
  positionFloatingCard,
  runHighlightAction,
  runInsertLinkAction,
  runRetranslateAction,
  runSaveWordAction,
  syncCardHostVisibility,
  visiblePane
} from './card-position.js';
import {
  buildSelectionSetup,
  counterpartTextOf,
  resolveRegionReopen,
  sourceRecordFor,
  type ActiveSelection
} from './card-preview.js';
import { createChatState, type ChatState } from './chat-payload.js';
import { SelectionChatStore } from './chat-store.js';
import { SelectionNotesStore, type NoteState } from './notes-store.js';

export interface SessionPools {
  discussions: Map<string, ChatState>;
  notesBySelection: Map<string, NoteState>;
  onEngage: (ref: DiscussionRef) => void;
  onNoteChanged: (selKey: string) => void;
}

function createSessionStores(
  app: ReaderPort,
  pools: SessionPools,
  item: SelectionContext,
  thread: string,
  previous?: DiscussionRef
) {
  const selKey = selectionKey(item);
  const chatState = pools.discussions.get(thread) ?? createChatState();
  pools.discussions.set(thread, chatState);
  const noteState = pools.notesBySelection.get(selKey) ?? {};
  pools.notesBySelection.set(selKey, noteState);
  const notes = new SelectionNotesStore(app, item, noteState, () => pools.onNoteChanged(selKey));
  const chat = new SelectionChatStore(
    app,
    item,
    thread,
    chatState,
    notes,
    () => pools.onEngage({ source: chatSource(item), thread }),
    previous
  );
  return { selKey, notes, chat };
}

export async function prepareRegionSession(
  app: ReaderPort,
  pools: SessionPools,
  hit: SelectionHit,
  intent: RegionIntent,
  currentQuestion: DiscussionRef | undefined,
  saved?: DiscussionRef,
  replyId?: string
): Promise<{ active: ActiveSelection; replyId?: string } | undefined> {
  const previous = intent === 'continue' ? currentQuestion : undefined;
  if (intent === 'continue' && !previous) {
    throw Error(label('Reopen your question and try again.', '请先打开刚才的问题，再加入截图。'));
  }
  const selection = hit.text.trim() || hit.label;
  const item: SelectionContext = {
    source: sourceRecordFor(app, hit),
    hit,
    original: hit.sourceQuote || selection,
    selection,
    context: hit.regionText ?? ''
  };
  if (intent === 'reopen' && !saved) {
    ({ saved, replyId } = await resolveRegionReopen(
      item.source.docId,
      hit,
      currentQuestion?.thread
    ));
  }
  const thread = saved?.thread ?? previous?.thread ?? (await conversationThread(item));
  const stores = createSessionStores(app, pools, item, thread, previous);
  return {
    replyId,
    active: {
      ...stores,
      hit,
      item,
      thread,
      term: false,
      isRegion: true,
      seenTranslations: new Map(),
      scrollOrigin: { x: 0, y: 0 },
      preview: {},
      sourceMode: false
    }
  };
}

export async function preparePassageSession(
  app: ReaderPort,
  pools: SessionPools,
  hit: SelectionHit,
  currentQuestion: DiscussionRef | undefined,
  saved?: DiscussionRef,
  previous?: DiscussionRef
): Promise<ActiveSelection | undefined> {
  const selection = hit.text.trim();
  if (!selection) {
    return undefined;
  }
  const setup = buildSelectionSetup(app, hit, selection, saved);
  const thread = saved?.thread ?? (await conversationThread(setup.item));
  const canContinue =
    !saved &&
    currentQuestion &&
    currentQuestion.thread !== thread &&
    materialKey(currentQuestion.source) !== materialKey(chatSource(setup.item))
      ? currentQuestion
      : undefined;
  const stores = createSessionStores(app, pools, setup.item, thread, previous);
  const paper = byId('paperScroll');
  return {
    ...setup,
    ...stores,
    hit,
    thread,
    isRegion: false,
    canContinue,
    scrollOrigin: { x: paper.scrollLeft, y: paper.scrollTop },
    preview: {},
    sourceMode: false
  };
}

export const isIdleThread = (st: ChatState): boolean =>
  !st.turns.length &&
  !st.pending &&
  !st.failure &&
  !st.stopped &&
  ![...st.drafts.values()].some(d => d.text);

export function disposeSession(
  app: ReaderPort,
  pools: Pick<SessionPools, 'discussions' | 'notesBySelection'>,
  prev: ActiveSelection,
  next?: SelectionHit
): { trigger?: HTMLElement; leftRegion: boolean } {
  const trigger = prev.hit.trigger;
  const leftRegion = prev.isRegion && next?.regionText === undefined;
  app.paperSelection?.();
  app.view?.select();
  prev.notes.destroy();
  prev.chat.destroy();
  if (!pools.notesBySelection.get(prev.selKey)?.draft) {
    pools.notesBySelection.delete(prev.selKey);
  }
  const st = pools.discussions.get(prev.thread);
  if (st && isIdleThread(st)) {
    pools.discussions.delete(prev.thread);
  }
  return { trigger, leftRegion };
}

export function fitSelectionCard(opts: {
  active: ActiveSelection;
  workspace?: 'note' | 'chat';
  wasDocked: boolean;
  isAlive: () => boolean;
  onDockedReveal: () => void;
}): { docked: boolean; comparing: boolean; narrow: boolean } {
  const card = byId('card');
  const reader = byId('reader');
  const comparing = reader.dataset.readingMode === 'bilingual';
  const narrow = reader.dataset.notebookPose === 'sheet';
  card.dataset.preview = comparing ? 'comparison' : 'translation';
  const docked = Boolean(
    opts.workspace || comparing || reader.dataset.pageFormat === 'text' || !hasPassageGutter()
  );
  applyCardPlacement(docked, opts.wasDocked, opts.onDockedReveal);
  if (!docked) {
    positionFloatingCard(
      card,
      anchorRectFor(opts.active.hit, opts.active.scrollOrigin),
      opts.isAlive
    );
  } else {
    notifySkinSelectionCard(true);
  }
  return { docked, comparing, narrow };
}

export async function mountRegionHost(
  app: ReaderPort,
  active: ActiveSelection,
  intent: RegionIntent,
  replyId: string | undefined,
  onPlace: () => void
): Promise<void> {
  const card = byId('card');
  card.dataset.selection = 'region';
  card.dataset.workspace = 'chat';
  syncCardHostVisibility(true);
  app.view?.select(active.hit);
  onPlace();
  notifySkinSelectionCard(true);
  await active.chat.open(intent === 'explain' ? 'explain' : 'ask', intent !== 'note', replyId);
  if (intent === 'note') {
    await active.notes.show();
  }
}

export function mountPassageHost(
  app: ReaderPort,
  active: ActiveSelection,
  callbacks: { isDocked: () => boolean; onReveal: (pane: HTMLElement) => void; onFit: () => void }
): AbortController {
  const card = byId('card');
  card.dataset.selection = active.term ? 'term' : 'passage';
  syncCardHostVisibility(true);
  app.view?.select(active.hit);
  const events = bindCardTracking(
    card,
    byId('paperScroll'),
    callbacks.isDocked,
    () => callbacks.onReveal(visiblePane()),
    callbacks.onFit
  );
  callbacks.onFit();
  return events;
}

export async function finalizePassageOpen(
  app: ReaderPort,
  active: ActiveSelection,
  saved: DiscussionRef | undefined,
  replyId: string | undefined,
  openChat: (opener: HTMLButtonElement | null) => void
): Promise<void> {
  const lookup = counterpartTextOf(app, active.hit, active.item.original);
  if (saved) {
    openChat(byId('card').querySelector<HTMLButtonElement>('.selection-chat-action'));
    await active.chat.open('ask', true, replyId);
  } else if (lookup && lookup !== active.item.selection) {
    void active.item
      .record?.(active.term && !active.item.exactPair ? '' : lookup)
      .catch(e => toast(message(e)));
  }
}

export function dispatchCardAction(
  app: ReaderPort,
  active: ActiveSelection,
  kind: 'highlight' | 'saveWord' | 'retranslate' | 'insertLink' | 'locate',
  opts: {
    color?: AnnotationColor;
    isStillActive: () => boolean;
    onClose: () => void;
    onUpdated: () => void;
  }
): Promise<void> {
  if (kind === 'highlight') {
    return runHighlightAction(app, active, opts.color!, opts.isStillActive, opts.onClose);
  }
  if (kind === 'saveWord') {
    return runSaveWordAction(app, active);
  }
  if (kind === 'retranslate') {
    return runRetranslateAction(app, active, opts.isStillActive, opts.onUpdated);
  }
  if (kind === 'insertLink') {
    return runInsertLinkAction(app, active);
  }
  return app.navigate(
    active.item.source.docId,
    active.item.source.page,
    active.hit.id,
    active.item.original,
    active.target,
    active.range
  );
}
