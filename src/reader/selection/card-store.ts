import { signal } from '@preact/signals';
import type { AnnotationColor } from '../../shared/annotations.js';
import type { RegionIntent, SelectionHit } from '../../shared/types.js';
import type { DiscussionRef } from '../discussion-drafts.js';
import { chatSource } from '../selection-context.js';
import { notifySkinSelectionCard } from '../skin/host.js';
import { byId, icon, message, readerLabel as label, toast, type ReaderPort } from '../ui.js';
import {
  applyCardPlacement,
  captureDiscussionPosition,
  resetCardDom,
  revealSelectionIn,
  syncCardHostVisibility,
  visiblePane
} from './card-position.js';
import { computeCardPreview, type ActiveSelection } from './card-preview.js';
import {
  dispatchCardAction,
  disposeSession,
  finalizePassageOpen,
  fitSelectionCard,
  isIdleThread,
  mountPassageHost,
  mountRegionHost,
  preparePassageSession,
  prepareRegionSession,
  type SessionPools
} from './card-session.js';
import { spliceTurnPair } from './chat-payload.js';

export type { ActiveSelection };

export class SelectionCardStore {
  readonly rev = signal(0);
  active?: ActiveSelection;
  workspace?: 'note' | 'chat';
  docked = false;
  comparing = false;
  narrow = false;
  focusTitlePending = false;
  menuCtl?: { close: (restoreFocus?: boolean) => boolean; reposition: () => void };
  private readonly pools: SessionPools;
  private readonly back = byId<HTMLButtonElement>('returnDiscussion');
  private recent?: DiscussionRef;
  private events?: AbortController;
  private opener?: HTMLButtonElement | null;
  private returnAcrossPages?: () => Promise<void>;
  private generation = 0;
  private lastPreviewSig = '';

  constructor(readonly app: ReaderPort) {
    this.pools = {
      discussions: new Map(),
      notesBySelection: new Map(),
      onEngage: ref => {
        this.recent = ref;
      },
      onNoteChanged: selKey => {
        if (this.active?.selKey === selKey) {
          this.active.chat.bump();
        }
      }
    };
    this.back.append(icon('chat', 14), label('Back to discussion', '返回讨论'));
    this.back.onclick = () => this.returnFromSource();
  }

  bump = () => void (this.rev.value += 1);
  get currentQuestion(): DiscussionRef | undefined {
    const ref = this.recent;
    const st = ref && this.pools.discussions.get(ref.thread);
    return ref?.source.docId === this.app.doc.id && st && !isIdleThread(st) ? ref : undefined;
  }
  get discussionVisible() {
    return !byId('card').hidden && this.workspace === 'chat';
  }
  get hasOpenTool() {
    return Boolean(this.active && this.workspace);
  }
  offerReturn(reopen: () => Promise<void>): void {
    this.returnAcrossPages = reopen;
    this.back.hidden = false;
  }
  discussionPosition = () => captureDiscussionPosition(byId('card'));

  returnFromSource(): void {
    if (this.back.hidden) {
      return;
    }
    const reopen = this.returnAcrossPages;
    if (reopen) {
      this.returnAcrossPages = undefined;
      this.back.hidden = true;
      void reopen().catch(err => toast(message(err)));
      return;
    }
    if (this.active) {
      this.back.hidden = true;
      syncCardHostVisibility(true);
      this.fit();
      byId('card')
        .querySelector<HTMLTextAreaElement>('.chat-composer textarea')
        ?.focus({ preventScroll: true });
    }
  }

  inspectSource(): boolean {
    if (!this.back.hidden) {
      return Boolean(this.active && !this.returnAcrossPages);
    }
    if (!this.active || byId('card').hidden || this.workspace !== 'chat') {
      return false;
    }
    this.back.hidden = false;
    syncCardHostVisibility(false);
    notifySkinSelectionCard(false);
    return true;
  }

  inspectMark = () => void (!this.inspectSource() && this.close());

  refresh(): void {
    if (this.active) {
      this.updatePreview();
      this.active.notes.refresh();
      this.active.chat.refresh();
    }
  }

  exchangeDeleted(thread: string, requestId: string): void {
    const st = this.pools.discussions.get(thread);
    if (!st) {
      return;
    }
    spliceTurnPair(st.turns, requestId);
    if (this.active?.thread === thread) {
      this.active.chat.clearSelection();
      this.active.chat.bump();
    } else if (isIdleThread(st)) {
      this.pools.discussions.delete(thread);
    }
  }

  revealIn(pane: HTMLElement): void {
    const hit = this.active?.hit;
    if (hit && hit.regionText === undefined && this.back.hidden) {
      revealSelectionIn(
        pane,
        hit,
        () => this.active?.hit === hit,
        () => this.fit()
      );
    }
  }

  dismiss(restoreFocus = false): void {
    if (this.menuCtl?.close(restoreFocus)) {
      return;
    }
    if (restoreFocus && this.workspace) {
      if (this.workspace === 'chat') {
        this.active?.chat.hide();
        if (this.active?.isRegion) {
          this.close(true, true);
          return;
        }
      }
      this.leaveTool();
      return;
    }
    this.close(true, restoreFocus);
  }

  leaveTool(): void {
    const card = byId('card');
    const trigger =
      this.workspace === 'chat'
        ? (this.opener ?? card.querySelector<HTMLButtonElement>('.selection-chat-action'))
        : card.querySelector<HTMLButtonElement>('.selection-note-action');
    this.workspace = undefined;
    delete card.dataset.workspace;
    this.fit();
    this.bump();
    trigger?.focus({ preventScroll: true });
  }

  openWorkspace(tool: 'note' | 'chat', opener?: HTMLButtonElement | null): void {
    if (tool === 'chat' && opener) {
      this.opener = opener;
    }
    this.workspace = tool;
    byId('card').dataset.workspace = tool;
    this.fit();
    this.bump();
  }

  private place(docked: boolean): void {
    const hit = this.active?.hit;
    this.docked = applyCardPlacement(docked, this.docked, () => {
      if (this.active?.hit === hit) {
        this.revealIn(visiblePane());
      }
    });
  }

  close(clearNative = true, restoreFocus = false, next?: SelectionHit): void {
    this.generation += 1;
    this.returnAcrossPages = undefined;
    this.back.hidden = true;
    this.menuCtl?.close(false);
    const prev = this.active;
    if (!prev) {
      return;
    }
    this.events?.abort();
    this.events = this.active = this.workspace = this.opener = undefined;
    this.docked = false;
    this.lastPreviewSig = '';
    const { trigger, leftRegion } = disposeSession(this.app, this.pools, prev, next);
    resetCardDom(clearNative);
    this.bump();
    if (restoreFocus) {
      (trigger?.getClientRects().length ? trigger : byId('paperScroll')).focus({
        preventScroll: true
      });
    }
    if (leftRegion) {
      this.app.regionDiscussionClosed?.(restoreFocus);
    }
  }

  private updatePreview(): void {
    if (!this.active || this.active.isRegion) {
      return;
    }
    const sig = computeCardPreview(this.app, this.active, this.workspace, this.lastPreviewSig);
    if (sig !== null) {
      this.lastPreviewSig = sig;
      this.bump();
    }
  }

  fit(): void {
    const active = this.active;
    if (!active || !this.back.hidden) {
      return;
    }
    if (active.isRegion) {
      this.place(true);
      notifySkinSelectionCard(true);
      return;
    }
    this.updatePreview();
    const gen = this.generation;
    const hit = active.hit;
    const next = fitSelectionCard({
      active,
      workspace: this.workspace,
      wasDocked: this.docked,
      isAlive: () => this.generation === gen,
      onDockedReveal: () => this.active?.hit === hit && this.revealIn(visiblePane())
    });
    this.docked = next.docked;
    if (this.comparing !== next.comparing || this.narrow !== next.narrow) {
      this.comparing = next.comparing;
      this.narrow = next.narrow;
      this.bump();
    }
    this.menuCtl?.reposition();
  }

  async openRegion(
    hit: SelectionHit,
    intent: RegionIntent,
    saved?: DiscussionRef,
    replyId?: string
  ): Promise<void> {
    const current = this.currentQuestion;
    this.close(false, false, hit);
    const gen = this.generation;
    const prepared = await prepareRegionSession(
      this.app,
      this.pools,
      hit,
      intent,
      current,
      saved,
      replyId
    );
    if (!prepared || gen !== this.generation) {
      return;
    }
    this.active = prepared.active;
    this.workspace = 'chat';
    await mountRegionHost(this.app, prepared.active, intent, prepared.replyId, () => {
      this.place(true);
      this.bump();
    });
  }

  async open(
    hit: SelectionHit,
    saved?: DiscussionRef,
    replyId?: string,
    previous?: DiscussionRef
  ): Promise<void> {
    if (hit.regionText !== undefined) {
      return this.openRegion(hit, 'ask', saved, replyId);
    }
    const current = this.currentQuestion;
    this.close(false);
    const gen = this.generation;
    const active = await preparePassageSession(this.app, this.pools, hit, current, saved, previous);
    if (!active || gen !== this.generation) {
      return;
    }
    this.app.paperSelection?.(chatSource(active.item));
    this.active = active;
    this.focusTitlePending = Boolean(hit.trigger);
    this.events = mountPassageHost(this.app, active, {
      isDocked: () => this.docked,
      onReveal: pane => this.revealIn(pane),
      onFit: () => this.fit()
    });
    this.bump();
    await finalizePassageOpen(this.app, active, saved, replyId, () => this.openWorkspace('chat'));
  }

  runAction(
    kind: 'highlight' | 'saveWord' | 'retranslate' | 'insertLink' | 'locate',
    color?: AnnotationColor
  ) {
    const a = this.active;
    if (!a) {
      return Promise.resolve();
    }
    return dispatchCardAction(this.app, a, kind, {
      color,
      isStillActive: () => this.active === a,
      onClose: () => this.close(true, true),
      onUpdated: () => {
        this.lastPreviewSig = '';
        this.updatePreview();
      }
    });
  }
}
