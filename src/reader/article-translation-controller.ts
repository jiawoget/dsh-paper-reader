import {
  ArticleTranslationBar,
  bindRunReprioritize,
  bindStandbyDom,
  measureHostViewport
} from './article-translation-bar.js';
import {
  cancelNextFrame,
  countTranslated,
  createActiveRun,
  createTranslationPlan,
  isLongTranslationScope,
  pickVisibleBatch,
  runTranslationLoop,
  scheduleNextFrame,
  translatableBlocks,
  type ActiveRun,
  type ArticleTranslationHost,
  type RunPlan,
  type TranslationCtx
} from './article-translation-scheduler.js';
import { isAbortError } from './research/paper-intake.js';

export {
  AUTO_TRANSLATE_MAX_BLOCKS,
  AUTO_TRANSLATE_MAX_CHARS,
  VIEWPORT_BUFFER_PX,
  VIEWPORT_BURST_MAX_BLOCKS,
  VIEWPORT_BURST_MAX_CHARS,
  canTranslateDocument,
  isLongTranslationScope,
  selectTranslationBatch,
  selectViewportBatch,
  translationBatchBudget,
  type BlockPosition
} from './article-translation-scheduler.js';

interface StandbySession extends TranslationCtx {
  mode: 'prompt' | 'stopped';
  force: boolean;
  completed?: Set<string>;
  cleanup: () => void;
}
type RunOpts = { force?: boolean; done?: Set<string>; anchorId?: string; retryLocal?: boolean };

const forceMap = (force: boolean, done?: Set<string>) =>
  force ? { force: true, translated: done } : undefined;
const forceRun = (force: boolean, done?: Set<string>) =>
  force ? { force: true, done } : undefined;

export class ArticleTranslationController {
  private readonly bar: ArticleTranslationBar;
  private runId = 0;
  private raf = 0;
  private autoOnScroll = false;
  private lastDocId?: string;
  private activeRun?: ActiveRun;
  private standby?: StandbySession;

  constructor(private readonly host: ArticleTranslationHost) {
    this.bar = new ArticleTranslationBar(
      host.onStateChange,
      host.openSettings,
      () => this.autoOnScroll
    );
  }
  private context(): TranslationCtx | undefined {
    const view = this.host.view();
    if (this.host.isPdf() || !this.host.isBilingual() || !view) {
      return undefined;
    }
    const [doc, page, target] = [this.host.doc(), this.host.page(), this.host.targetLanguage()];
    return {
      doc,
      page,
      settings: this.host.settings(),
      target,
      view,
      key: `${doc.id}:${page}:${target}`
    };
  }
  private matches(c: TranslationCtx): boolean {
    const cur = this.context();
    return cur?.key === c.key && cur.view === c.view;
  }
  private retryWithRefresh = (onRetry: () => void) => () => {
    const id = ++this.runId;
    void (this.host.refreshSettings?.().catch(() => undefined) ?? Promise.resolve()).then(() => {
      if (this.runId === id) {
        onRetry();
      }
    });
  };
  private checkAvailable = (ctx: TranslationCtx, retryLocal: boolean, onRetry: () => void) =>
    this.bar.checkAvailability(
      ctx,
      this.host.targetLanguageLabel(),
      retryLocal,
      () => this.abort(),
      this.retryWithRefresh(onRetry),
      () => this.sync()
    );
  private clearStandby(): void {
    this.standby?.cleanup();
    this.standby = undefined;
  }
  private renderStandbyBar(): void {
    const s = this.standby;
    if (!s) {
      return;
    }
    const all = translatableBlocks(s.doc, s.view);
    const done = countTranslated(all, s.force, s.completed);
    if (!all.length || done >= all.length) {
      this.clearStandby();
      this.bar.hide();
      return;
    }
    const missing = pickVisibleBatch(this.measureVp(), all, forceMap(s.force, s.completed)).length;
    this.bar.showStandby(s.mode, done, all.length, missing, {
      onScreen: () => void this.translateViewport(undefined, forceRun(s.force, s.completed)),
      onResume: () => void this.start(s.force, s.completed),
      onAll: () => void this.start(false),
      onToggleAuto: () => this.setAutoOnScroll(!this.autoOnScroll)
    });
  }
  private enterStandby(
    ctx: TranslationCtx,
    mode: 'prompt' | 'stopped',
    force: boolean,
    done?: Set<string>
  ): void {
    if (!this.matches(ctx)) {
      return;
    }
    this.clearStandby();
    const all = translatableBlocks(ctx.doc, ctx.view);
    if (!all.length || countTranslated(all, force, done) >= all.length) {
      this.bar.hide();
      return;
    }
    const cleanup = bindStandbyDom(
      () => this.handleScroll(),
      id => !this.activeRun && void this.translateViewport(id, forceRun(force, done))
    );
    this.standby = { ...ctx, mode, force, completed: done, cleanup };
    this.renderStandbyBar();
  }
  private enterViewportStandby = (ctx: TranslationCtx, force: boolean, done?: Set<string>) =>
    this.enterStandby(ctx, force ? 'stopped' : 'prompt', force, force ? done : undefined);
  getAutoOnScroll = () => this.autoOnScroll;
  setAutoOnScroll(on: boolean): void {
    if (this.autoOnScroll !== on) {
      this.autoOnScroll = on;
      this.handleScroll();
    }
  }
  handleScroll(): void {
    const s = this.standby;
    if (!s || this.activeRun) {
      return;
    }
    if (!this.matches(s)) {
      this.clearStandby();
      this.bar.hide();
      return;
    }
    const all = translatableBlocks(s.doc, s.view);
    if (
      this.autoOnScroll &&
      pickVisibleBatch(this.measureVp(), all, forceMap(s.force, s.completed)).length
    ) {
      void this.translateViewport(undefined, forceRun(s.force, s.completed));
    } else {
      this.renderStandbyBar();
    }
  }
  abort(): void {
    this.runId++;
    if (this.raf) {
      cancelNextFrame(this.host, this.raf);
      this.raf = 0;
    }
    this.clearStandby();
    if (this.activeRun) {
      this.activeRun.cleanup();
      this.activeRun.paused = false;
      this.activeRun.ctrl.abort();
      this.activeRun = undefined;
    }
    this.host.view()?.setPendingBlocks?.(new Set());
    this.bar.hide();
  }
  stop = () => {
    if (this.activeRun) {
      this.activeRun.paused = true;
      this.activeRun.ctrl.abort();
    }
  };
  sync(retryLocal = false): void {
    const ctx = this.context();
    if (!ctx) {
      this.abort();
      return;
    }
    if (this.lastDocId !== ctx.doc.id) {
      this.lastDocId = ctx.doc.id;
      this.autoOnScroll = false;
    }
    const all = translatableBlocks(ctx.doc, ctx.view);
    if (!all.length || all.every(b => b.translation)) {
      this.abort();
      return;
    }
    if (
      !this.checkAvailable(ctx, retryLocal, () => this.sync(true)) ||
      this.activeRun?.key === ctx.key ||
      (this.standby?.key === ctx.key && this.standby.view === ctx.view)
    ) {
      return;
    }
    this.abort();
    const isLong = isLongTranslationScope(all);
    this.raf = scheduleNextFrame(this.host, () => {
      this.raf = 0;
      if (isLong && !retryLocal) {
        this.enterStandby(ctx, 'prompt', false);
      } else if (isLong) {
        void this.translateViewport(undefined, { retryLocal: true });
      } else {
        void this.start(false, undefined, retryLocal);
      }
    });
  }
  translateViewport = (anchorId?: string, opts?: Omit<RunOpts, 'anchorId'>) =>
    this.runBatches('viewport', { anchorId, ...opts });
  start = (force = false, done?: Set<string>, retryLocal = false) =>
    this.runBatches('all', { force, done, retryLocal });

  private measureVp = () => measureHostViewport(this.host);
  private buildPlan(mode: 'all' | 'viewport', opts: RunOpts): RunPlan | undefined {
    const ctx = this.context();
    if (!ctx) {
      return undefined;
    }
    const inherit =
      mode === 'viewport' &&
      opts.force === undefined &&
      this.standby?.key === ctx.key &&
      this.standby.view === ctx.view &&
      this.standby.force;
    const force = Boolean(inherit || opts.force);
    const doneOpt = inherit ? this.standby?.completed : opts.done;
    const onRetry = () => void this.runBatches(mode, { ...opts, retryLocal: true });
    if (!this.checkAvailable(ctx, Boolean(opts.retryLocal), onRetry)) {
      return undefined;
    }
    const built = createTranslationPlan(this.measureVp, ctx, mode, force, doneOpt, opts.anchorId);
    if (built.emptyViewport) {
      if (this.standby) {
        this.renderStandbyBar();
      } else if (isLongTranslationScope(built.all)) {
        this.enterViewportStandby(ctx, force, doneOpt);
      }
      return undefined;
    }
    this.abort();
    return built.plan;
  }
  private retryPlan(plan: RunPlan, retryLocal = false): void {
    if (plan.mode !== 'viewport') {
      void this.start(plan.force, plan.completed, retryLocal);
      return;
    }
    const opts = { ...forceRun(plan.force, plan.completed), ...(retryLocal && { retryLocal }) };
    void this.translateViewport(plan.anchorId, opts);
  }
  private settleRun(plan: RunPlan, run: ActiveRun, error?: unknown): void {
    plan.view.setPendingBlocks?.(new Set());
    if (this.activeRun === run) {
      this.activeRun = undefined;
    }
    if (error === undefined) {
      if (plan.mode === 'viewport' && plan.completed.size < plan.all.length) {
        this.enterViewportStandby(plan, plan.force, plan.completed);
      } else {
        this.bar.hide();
      }
      return;
    }
    if (!run.ctrl.signal.aborted && !isAbortError(error)) {
      const retryLocal = this.retryWithRefresh(() => this.retryPlan(plan, true));
      this.bar.showRunFailure(plan, error, retryLocal, () => this.retryPlan(plan));
      return;
    }
    if (!run.paused || (plan.mode !== 'viewport' && plan.completed.size >= plan.all.length)) {
      this.bar.hide();
    } else if (plan.mode === 'viewport') {
      this.enterViewportStandby(plan, plan.force, plan.completed);
    } else if (isLongTranslationScope(plan.all)) {
      this.enterStandby(plan, 'stopped', plan.force, plan.completed);
    } else {
      const resume = () => void this.start(plan.force, plan.completed);
      this.bar.showPaused(plan.completed.size, plan.all.length, resume);
    }
  }
  private async runBatches(mode: 'all' | 'viewport', opts: RunOpts): Promise<void> {
    const plan = this.buildPlan(mode, opts);
    if (!plan) {
      return;
    }
    const runId = ++this.runId;
    const active = () => this.runId === runId && this.matches(plan);
    const run = createActiveRun(plan.key);
    this.activeRun = run;
    try {
      await runTranslationLoop(
        this.host,
        plan,
        run,
        active,
        this.measureVp,
        n => this.bar.showRunning(plan.completed.size, plan.all.length, n, () => this.stop()),
        getInFlight => bindRunReprioritize(plan, run, active, getInFlight)
      );
      if (active()) {
        this.settleRun(plan, run);
      }
    } catch (error) {
      if (active()) {
        this.settleRun(plan, run, error);
      }
    } finally {
      run.cleanup();
      if (this.activeRun === run) {
        this.activeRun = undefined;
      }
      if (this.runId === runId && !active()) {
        if (this.host.view() === plan.view) {
          plan.view.setPendingBlocks?.(new Set());
        }
        this.bar.hide();
      }
    }
  }
}
