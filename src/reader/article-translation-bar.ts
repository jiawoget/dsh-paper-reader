import { targetsSimplifiedChinese } from '../shared/languages.js';
import type { LocalTranslationDiagnostic } from '../shared/types.js';
import {
  VIEWPORT_BUFFER_PX,
  canTranslateDocument,
  isBlockInWindow,
  type ActiveRun,
  type ArticleTranslationHost,
  type BarSnapshot,
  type BarState,
  type BlockPosition,
  type RunPlan,
  type TranslationCtx
} from './article-translation-scheduler.js';
import { researchText } from './research/labels.js';
import {
  activeLocalDiagnostic,
  clearLocalTranslationFailure,
  localDiagnosticTitle,
  recordLocalTranslationError,
  renderTranslationDiagnostic
} from './translation-recovery.js';
import { button, byId, el, message, readerLabel as label } from './ui.js';

type BarAction = [label: string, onClick: () => void, css?: string, pressed?: boolean];

function standbyText(mode: 'prompt' | 'stopped', done: number, total: number, missing: number) {
  if (mode === 'stopped') {
    return researchText.pausedProgress(done, total);
  }
  if (done === 0) {
    return researchText.longSectionPrompt(total);
  }
  return missing > 0
    ? researchText.longSectionProgress(done, total)
    : researchText.screenTranslated(done, total);
}

export class ArticleTranslationBar {
  private bar?: HTMLDivElement;

  constructor(
    private readonly onStateChange: ((s: BarSnapshot) => void) | undefined,
    private readonly openSettings: () => void,
    private readonly getAuto: () => boolean
  ) {}

  private mount(): HTMLDivElement {
    if (!this.bar) {
      this.bar = el('div', 'article-translation-bar');
      this.bar.hidden = true;
      this.bar.setAttribute('role', 'status');
      this.bar.setAttribute('aria-live', 'polite');
    }
    const host = byId('paperScroll');
    if (this.bar.parentElement !== host) {
      host.prepend(this.bar);
    }
    return this.bar;
  }

  private emit(state: BarState, text: string, done = 0, total = 0, visibleMissing = 0): void {
    this.onStateChange?.({
      state,
      text,
      done,
      total,
      visibleMissing,
      autoOnScroll: this.getAuto()
    });
  }

  show(
    state: Exclude<BarState, 'hidden'>,
    text: string,
    ratio: number,
    actions: BarAction[],
    done = 0,
    total = 0,
    visibleMissing = 0
  ): void {
    this.emit(state, text, done, total, visibleMissing);
    if (typeof document === 'undefined') {
      return;
    }
    const bar = this.mount();
    delete bar.dataset.diagnostic;
    bar.dataset.state = state;
    bar.style.setProperty('--progress', String(Math.max(0, Math.min(1, ratio))));
    const actionsEl = el('div', 'article-translation-actions');
    actionsEl.append(
      ...actions.map(([caption, onClick, css, pressed]) => {
        const btn = button(caption, onClick, css ?? 'btn');
        if (pressed !== undefined) {
          btn.setAttribute('aria-pressed', String(pressed));
        }
        return btn;
      })
    );
    bar.replaceChildren(el('span', 'article-translation-status', text), actionsEl);
    bar.hidden = false;
  }

  checkAvailability(
    ctx: Pick<TranslationCtx, 'settings' | 'target'>,
    targetLabel: string,
    retryLocal: boolean,
    onAbort: () => void,
    onRetryLocal: () => void,
    onSync: () => void
  ): boolean {
    const diag = activeLocalDiagnostic(ctx.settings, ctx.target, retryLocal);
    if (diag) {
      onAbort();
      this.showDiagnostic(diag, onRetryLocal);
      return false;
    }
    if (!canTranslateDocument(ctx.settings, ctx.target) && !retryLocal) {
      onAbort();
      const text =
        ctx.settings.localTranslationAvailable && !targetsSimplifiedChinese(ctx.target)
          ? researchText.translationGuidanceLocalOnly(targetLabel)
          : researchText.translationGuidanceConnect(targetLabel);
      this.show('unavailable', text, 0, [
        [label('Connections', '连接设置'), this.openSettings, 'btn primary'],
        [label('Retry', '重试'), onSync]
      ]);
      return false;
    }
    return true;
  }

  showDiagnostic(diag: LocalTranslationDiagnostic, onRetry: () => void, forceError = false): void {
    const state = forceError || diag.kind === 'load_failed' ? 'error' : 'unavailable';
    this.emit(state, localDiagnosticTitle());
    if (typeof document === 'undefined') {
      return;
    }
    const bar = this.mount();
    bar.dataset.state = state;
    bar.dataset.diagnostic = 'local-translation';
    bar.style.setProperty('--progress', '0');
    bar.replaceChildren(
      renderTranslationDiagnostic(diag, {
        onRetry: () => {
          clearLocalTranslationFailure();
          onRetry();
        },
        onSwitchOnline: this.openSettings
      })
    );
    bar.hidden = false;
  }

  private showProgress(
    state: Exclude<BarState, 'hidden'>,
    text: string,
    done: number,
    total: number,
    actions: BarAction[],
    missing = 0
  ): void {
    this.show(state, text, done / total, actions, done, total, missing);
  }

  showStandby(
    mode: 'prompt' | 'stopped',
    done: number,
    total: number,
    missing: number,
    cb: { onScreen: () => void; onResume: () => void; onAll: () => void; onToggleAuto: () => void }
  ): void {
    const actions: BarAction[] = [];
    if (missing > 0) {
      actions.push([researchText.translateScreen(), cb.onScreen, 'btn primary']);
    }
    actions.push(
      mode === 'stopped'
        ? [researchText.resumeTranslation(), cb.onResume, missing === 0 ? 'btn primary' : 'btn']
        : [researchText.translateAll(), cb.onAll],
      [
        researchText.autoTranslateScroll(),
        cb.onToggleAuto,
        'btn article-scroll-toggle',
        this.getAuto()
      ]
    );
    this.showProgress(mode, standbyText(mode, done, total, missing), done, total, actions, missing);
  }

  showPaused = (done: number, total: number, onResume: () => void) =>
    this.showProgress('stopped', researchText.pausedProgress(done, total), done, total, [
      [researchText.resumeTranslation(), onResume, 'btn primary']
    ]);

  showRunning = (done: number, total: number, missing: number, onStop: () => void) =>
    this.showProgress(
      'running',
      researchText.translatingProgress(done, total),
      done,
      total,
      [[researchText.stop(), onStop]],
      missing
    );

  showRunFailure(
    plan: RunPlan,
    error: unknown,
    onRetryLocal: () => void,
    onRetry: () => void
  ): void {
    const diag = recordLocalTranslationError(error, plan.settings, plan.target);
    if (diag) {
      this.showDiagnostic(diag, onRetryLocal, true);
      return;
    }
    this.showProgress('error', message(error), plan.completed.size, plan.all.length, [
      [label('Retry', '重试'), onRetry, 'btn primary'],
      [label('Connections', '连接设置'), this.openSettings]
    ]);
  }

  hide(): void {
    this.emit('hidden', '');
    if (this.bar) {
      this.bar.hidden = true;
      delete this.bar.dataset.state;
      delete this.bar.dataset.diagnostic;
    }
  }
}

function measureBlockPositions(): Map<string, BlockPosition> {
  const orig = byId('original');
  const pane = orig.getBoundingClientRect().height > 0 ? orig : byId('translated');
  const positions = new Map<string, BlockPosition>();
  for (const row of pane.querySelectorAll<HTMLElement>('[data-anchor]')) {
    if (row.dataset.anchor) {
      const r = row.getBoundingClientRect();
      positions.set(row.dataset.anchor, { id: row.dataset.anchor, top: r.top, bottom: r.bottom });
    }
  }
  return positions;
}

export function measureHostViewport(host: ArticleTranslationHost) {
  if (host.measureViewport) {
    return host.measureViewport();
  }
  const r = byId('paperScroll').getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, positions: measureBlockPositions() };
}

function onScrollIdle(delayMs: number, fn: (scroller: HTMLElement) => void): () => void {
  const scroller = byId('paperScroll');
  let timer = 0;
  const onScroll = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      fn(scroller);
    }, delayMs);
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });
  return () => {
    scroller.removeEventListener('scroll', onScroll);
    clearTimeout(timer);
  };
}

export function bindStandbyDom(
  onScroll: () => void,
  onClickAnchor: (anchorId: string) => void
): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  const translated = byId('translated');
  const offScroll = onScrollIdle(240, () => onScroll());
  const onClick = (e: MouseEvent) => {
    const sel = window.getSelection();
    if (
      e.defaultPrevented ||
      e.button !== 0 ||
      (sel && !sel.isCollapsed && sel.toString().trim())
    ) {
      return;
    }
    const t = e.target;
    let elem: Element | null = null;
    if (t instanceof Element) {
      elem = t;
    } else if (t instanceof Node) {
      elem = t.parentElement;
    }
    const row = elem?.closest<HTMLElement>('[data-anchor].is-untranslated');
    if (row?.dataset.anchor && translated.contains(row)) {
      onClickAnchor(row.dataset.anchor);
    }
  };
  translated.classList.add('can-click-translate');
  translated.addEventListener('click', onClick);
  return () => {
    offScroll();
    translated.removeEventListener('click', onClick);
    translated.classList.remove('can-click-translate');
  };
}

export function bindRunReprioritize(
  plan: RunPlan,
  run: ActiveRun,
  active: () => boolean,
  getInFlight: () => string[]
): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  return onScrollIdle(320, scroller => {
    const inFlight = getInFlight();
    if (!active() || !inFlight.length || run.paused || run.reprioritizing) {
      return;
    }
    const v = scroller.getBoundingClientRect();
    const pos = measureBlockPositions();
    const inView = (id: string) =>
      isBlockInWindow(pos.get(id), v.top - VIEWPORT_BUFFER_PX, v.bottom + VIEWPORT_BUFFER_PX);
    if (!inFlight.some(inView) && plan.all.some(b => !plan.completed.has(b.id) && inView(b.id))) {
      run.reprioritizing = true;
      run.ctrl.abort();
    }
  });
}
