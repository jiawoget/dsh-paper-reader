import { signal } from '@preact/signals';
import {
  buildCrossPaperNote,
  buildScopedHistory,
  LibraryChatBranchStore,
  prepareTurnScope,
  resolveSaveCandidates,
  type ChatScopeBranch,
  type ChatTurn
} from '../../shared/library-chat-branches.js';
import type { LibraryChatPreset, LibraryCitationRef } from '../../shared/research-types.js';
import { createChatStream } from '../chat/use-chat-stream.js';
import { api, apiStream, message, readerLabel as t, sourceUrl, toast, undoLabel } from '../ui.js';
import {
  EMPTY_SCOPE,
  LibraryChatScope,
  MAX_SCOPE,
  SCOPE_OVERLAY_BP,
  type SavedLibraryChatState
} from './library-chat-scope.js';
import { isAbortError } from './paper-intake.js';
import { asSavedState, type ResearchShellContext } from './state.js';

export class LibraryChatStore {
  readonly rev = signal(0);
  readonly stream = createChatStream();
  readonly branchStore = new LibraryChatBranchStore();
  readonly savingTurns = new Set<string>();
  shell?: ResearchShellContext;
  scope?: LibraryChatScope;
  modelPicker?: ReturnType<NonNullable<ResearchShellContext['createModelPicker']>>;
  draft = '';
  errorText = '';
  activeQuestion = '';
  pending = false;

  private mounted = false;
  private reqSeq = 0;
  private loadSeq = 0;
  private prevWidth = innerWidth;
  private events: AbortController | null = null;
  private logEl: HTMLElement | null = null;
  private scopeToggleEl: HTMLButtonElement | null = null;
  private pendingScroll?: number;
  private onHidePop?: () => boolean;
  bump = () => void (this.rev.value += 1);
  activeTurns = () => this.branchStore.getActiveTurns();
  selectedDocs = () => this.scope?.selectedDocs() ?? [];
  allDocs = () => this.scope?.docs ?? [];
  canSubmit = () =>
    !this.pending && Boolean(this.selectedDocs().length) && Boolean(this.draft.trim());
  findCitation = (turnId?: string, key?: string): LibraryCitationRef | undefined =>
    this.activeTurns()
      .find(x => x.id === turnId)
      ?.citations.find(c => c.key === key);
  setDomRefs(
    log: HTMLElement | null,
    toggle: HTMLButtonElement | null,
    hidePop?: () => boolean
  ): void {
    this.logEl = log;
    this.scopeToggleEl = toggle;
    this.onHidePop = hidePop;
    if (log && this.pendingScroll !== undefined) {
      log.scrollTop = this.pendingScroll;
      this.pendingScroll = undefined;
    }
  }
  setScopeOpen(open: boolean): void {
    if (this.scope) {
      this.scope.open = open;
    }
    this.bump();
  }
  clearActive(): void {
    this.branchStore.clearActive();
    this.errorText = '';
    this.onHidePop?.();
    this.bump();
  }
  activateBranch(branch: ChatScopeBranch): void {
    if (this.pending) {
      return;
    }
    this.scope?.setSelectedIds(branch.scopeDocIds);
    if (this.branchStore.getActiveKey() !== branch.key) {
      this.branchStore.activateBranchKey(branch.key);
      this.onHidePop?.();
      this.bump();
    }
  }
  openCitation(turnId?: string, citeKey?: string): void {
    const ref = this.findCitation(turnId, citeKey);
    if (!ref) {
      return;
    }
    this.onHidePop?.();
    void this.shell
      ?.inspectInReader({ docId: ref.docId, page: ref.page ?? 1, quote: ref.quote })
      .catch(e => toast(message(e)));
  }
  private bumpAndScroll(): void {
    this.bump();
    queueMicrotask(() => {
      if (this.logEl) {
        this.logEl.scrollTop = this.logEl.scrollHeight;
      }
    });
  }
  private async withSaving(turnId: string, run: () => Promise<void>): Promise<void> {
    this.savingTurns.add(turnId);
    this.bump();
    try {
      await run();
    } catch (err) {
      toast(message(err));
    } finally {
      this.savingTurns.delete(turnId);
      if (this.mounted) {
        this.bump();
      }
    }
  }
  async undoNote(turn: ChatTurn): Promise<void> {
    const live = this.activeTurns().find(x => x.id === turn.id);
    const saved = (live ?? turn).savedNote;
    if (!saved || this.savingTurns.has(turn.id)) {
      return;
    }
    await this.withSaving(turn.id, async () => {
      await api('note.delete', { id: saved.noteId, expectedUpdatedAt: saved.updatedAt });
      turn.savedNote = undefined;
      if (live) {
        live.savedNote = undefined;
      }
      this.shell?.refreshNotebook?.(saved.docId);
      toast(t('Removed saved note.', '已撤销存入笔记。'));
    });
  }
  async saveToNotes(turn: ChatTurn): Promise<void> {
    if (this.savingTurns.has(turn.id) || turn.savedNote) {
      return;
    }
    const candidates = resolveSaveCandidates(turn, this.allDocs(), this.selectedDocs());
    const target = candidates.find(d => d.id === turn.targetDocId) ?? candidates[0];
    if (!target) {
      toast(t('No target paper available to save this note.', '未找到可存入笔记的目标文献。'));
      return;
    }
    const built = buildCrossPaperNote(turn, target, t('en', 'zh') === 'zh');
    await this.withSaving(turn.id, async () => {
      const { note } = await api('note.save', {
        docId: target.id,
        title: target.paperTitle || target.title,
        page: built.page,
        anchor: '',
        label: built.label,
        sourceUrl: sourceUrl(target.id, built.page),
        quote: built.quote,
        text: built.text
      });
      turn.savedNote = {
        noteId: note.id,
        updatedAt: note.updatedAt,
        docId: target.id,
        page: built.page
      };
      this.shell?.refreshNotebook?.(target.id);
      const open = () =>
        this.shell?.inspectInReader({ docId: target.id, page: built.page, openNotes: true });
      toast(t('Saved to Notes.', '已存入笔记。'), [
        { label: t('View', '查看'), run: open },
        { label: undoLabel(), run: () => this.undoNote(turn) }
      ]);
    });
  }
  async runChat(questionText: string, preset?: LibraryChatPreset): Promise<void> {
    const q = questionText.trim();
    const sel = this.selectedDocs();
    if (this.pending || !q || !sel.length) {
      return;
    }
    const { scopeIds, usedIds, makeCompleted, makeStopped } = prepareTurnScope(
      sel,
      MAX_SCOPE,
      q,
      preset
    );
    this.branchStore.setActiveScope(scopeIds);
    const history = buildScopedHistory(this.activeTurns(), usedIds);
    const seq = ++this.reqSeq;
    const sig = this.stream.start(
      t('Synthesizing across selected papers…', '正在综合分析已选文献…')
    );
    this.pending = true;
    this.errorText = '';
    this.activeQuestion = q;
    this.draft = preset ? this.draft : '';
    this.onHidePop?.();
    this.bumpAndScroll();
    try {
      const payload = {
        docIds: sel.map(d => d.id),
        ...(preset ? { preset } : { question: q }),
        history,
        questionModel: this.shell?.currentQuestionModel?.() ?? null
      };
      const res = await apiStream(
        'library.chat',
        payload,
        d => {
          if (this.mounted && seq === this.reqSeq) {
            this.stream.push(d);
          }
        },
        sig
      );
      if (!this.mounted || seq !== this.reqSeq) {
        return;
      }
      this.stream.finish();
      this.pending = false;
      this.branchStore.recordTurn(scopeIds, makeCompleted(res));
    } catch (err) {
      if (!this.mounted || seq !== this.reqSeq) {
        return;
      }
      const aborted = isAbortError(err) || sig.aborted;
      const partial = this.stream.finish();
      this.pending = false;
      if (partial.trim()) {
        this.branchStore.recordTurn(scopeIds, makeStopped(partial));
      } else if (!preset && !this.draft) {
        this.draft = q;
      }
      if (!aborted) {
        this.errorText = message(err);
        toast(this.errorText);
      }
    }
    this.branchStore.setActiveScope(this.selectedDocs().map(d => d.id));
    this.bumpAndScroll();
  }
  private async loadLibrary(initTopic?: string): Promise<void> {
    const seq = ++this.loadSeq;
    try {
      const [{ docs }, { topics }] = await Promise.all([
        api('library.list', {}),
        api('topics.list', {}).catch(() => ({ topics: [] }))
      ]);
      if (!this.mounted || seq !== this.loadSeq) {
        return;
      }
      const valid = new Set(docs.map(d => d.id));
      this.scope?.setDocs(docs, initTopic, topics);
      const changed =
        this.branchStore.dropSavedNotes(id => !valid.has(id)) ||
        (!this.pending && this.activeTurns().length > 0);
      if (changed) {
        this.bump();
      }
    } catch (err) {
      if (this.mounted && seq === this.loadSeq) {
        toast(message(err));
      }
    }
  }
  mount(ctx: ResearchShellContext, initialState?: unknown): void {
    this.mounted = true;
    this.shell = ctx;
    this.prevWidth = innerWidth;
    this.events = new AbortController();
    const saved = asSavedState<SavedLibraryChatState>(initialState);
    if (saved) {
      ++this.reqSeq;
      this.stream.cancel();
      this.pending = false;
      this.errorText = '';
      this.branchStore.restore(saved, saved.scope?.selectedIds ?? []);
      this.draft = saved.draft ?? '';
      this.pendingScroll = saved.logScrollTop ?? 0;
    }
    this.modelPicker = ctx.createModelPicker?.();
    this.scope = new LibraryChatScope(() => {
      if (!this.pending && this.branchStore.setActiveScope(this.selectedDocs().map(d => d.id))) {
        this.errorText = '';
        this.onHidePop?.();
      }
      this.bump();
    });
    if (saved?.scope) {
      this.scope.restoreState(saved.scope);
    }
    window.addEventListener(
      'resize',
      () => {
        if (this.mounted && this.scope?.syncViewport(this.prevWidth)) {
          this.bump();
        }
        this.prevWidth = innerWidth;
      },
      { signal: this.events.signal }
    );
    this.bump();
    void this.loadLibrary(
      saved ? undefined : ctx.openContext()?.topic || ctx.activeTopic() || undefined
    );
  }
  unmount(): void {
    this.mounted = this.pending = false;
    ++this.loadSeq;
    ++this.reqSeq;
    this.events?.abort();
    this.events = this.logEl = this.scopeToggleEl = null;
    this.stream.cancel();
    this.onHidePop?.();
    this.modelPicker?.destroy();
    this.modelPicker = this.scope = undefined;
  }
  saveState = (): SavedLibraryChatState => ({
    ...this.branchStore.save(),
    draft: this.draft,
    logScrollTop: this.logEl?.scrollTop ?? 0,
    scope: this.scope?.saveState() ?? EMPTY_SCOPE
  });
  handleEscape(): boolean {
    if (this.onHidePop?.()) {
      return true;
    }
    if (!this.scope?.open || innerWidth > SCOPE_OVERLAY_BP) {
      return false;
    }
    this.setScopeOpen(false);
    this.scopeToggleEl?.focus({ preventScroll: true });
    return true;
  }
  onDocumentMutated(docId: string, deleted?: boolean): void {
    if (deleted) {
      this.scope?.removeDoc(docId);
      if (this.branchStore.dropSavedNotes(id => id === docId) && this.mounted) {
        this.bump();
      }
    }
    if (this.mounted) {
      void this.loadLibrary();
    }
  }
}
