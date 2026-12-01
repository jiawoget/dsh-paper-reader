import { signal } from '@preact/signals';
import { parseWorkspaceHash, pushWorkspaceHash } from '../shell-a11y.js';
import { closeTagPopover, isTagPopoverOpen } from '../tag-picker.js';
import { byId, el, message, readerLabel as label, toast } from '../ui.js';
import { dismissInfoTip } from './icons.js';
import { researchText, researchViewMeta, researchViewName, type ResearchViewId } from './labels.js';
import { createWorkspaceFloatCallbacks, PaperFloatBar } from './paper-float-bar.js';
import { clearAbstractOnly } from './paper-intake.js';
import type {
  InspectTarget,
  ResearchOpenContext,
  ResearchShellContext,
  ResearchViewLoader,
  ResearchViewModule,
  ResearchWorkspaceHost,
  ReturnAnchor,
  WorkspaceSnapshot
} from './state.js';
import { mountWorkspaceChrome, type WorkspaceUiState } from './workspace-shell-view.js';

const COMPACT_BP = 1220;
const ROOT_CLS =
  'research-workspace fixed inset-0 z-7 grid h-[100dvh] bg-desk-shell text-desk-ink overflow-hidden';

export class ResearchWorkspace {
  private readonly root = el('section', ROOT_CLS);
  readonly ui = signal<WorkspaceUiState>({
    activeView: 'deep-search',
    railCollapsed: false,
    overlayOpen: false,
    returnText: ''
  });
  private readonly loaders = new Map<ResearchViewId, ResearchViewLoader>();
  private readonly modules = new Map<ResearchViewId, ResearchViewModule>();
  private readonly loading = new Map<ResearchViewId, Promise<ResearchViewModule>>();
  private readonly railPref: Partial<Record<'dense' | 'regular', boolean>> = {};
  private readonly floatBar: PaperFloatBar;
  private main!: HTMLDivElement;
  private railToggle: HTMLButtonElement | null = null;
  private opened = false;
  private prefetched = false;
  private activeTopicTag = '';
  private returnAnchor?: ReturnAnchor;
  private snapshot?: WorkspaceSnapshot;
  private openCtx?: ResearchOpenContext;
  private activeModule?: ResearchViewModule;
  private shellCtx?: ResearchShellContext;
  private viewSeq = 0;
  private registryPromise?: Promise<void>;

  constructor(private readonly host: ResearchWorkspaceHost) {
    Object.assign(this.root, {
      id: 'researchWorkspace',
      hidden: true,
      ariaLabel: researchText.workspace()
    });
    const topbarHost = el('span', 'contents');
    byId('reader').after(this.root);
    byId('contentsToggle').after(topbarHost);
    mountWorkspaceChrome(this.root, topbarHost, {
      state: this.ui,
      onCollapse: () => void this.collapse(),
      onSelectView: v => {
        this.openCtx = undefined;
        this.patchUi({ overlayOpen: false });
        this.switchView(v);
      },
      onToggleRail: () => this.toggleRail(),
      onCloseOverlay: () => this.syncRail(false),
      onOpen: () => this.open(),
      onPrefetch: () => {
        if (!this.prefetched) {
          this.prefetched = true;
          void this.loadView(this.ui.value.activeView).catch(() => undefined);
        }
      },
      onResume: () => this.resumeFromPill(),
      onDismiss: () => {
        this.patchUi({ returnText: '' });
        this.snapshot = this.returnAnchor = undefined;
      },
      onRefs: (main, railToggle) => {
        this.main = main ?? this.main;
        this.railToggle = railToggle;
      }
    });
    this.floatBar = new PaperFloatBar(
      this.root,
      createWorkspaceFloatCallbacks(() => this.shellCtx),
      { isSuppressed: () => isTagPopoverOpen() }
    );
    window.addEventListener('resize', () => this.opened && this.syncRail());
    window.addEventListener('hashchange', () => this.syncFromHash(location.hash));
  }

  private patchUi(next: Partial<WorkspaceUiState>): void {
    this.ui.value = { ...this.ui.value, ...next };
  }
  private teardownView(): void {
    closeTagPopover();
    this.floatBar.hide();
    this.activeModule?.unmount?.();
    this.activeModule = undefined;
  }
  private setVisible(open: boolean): void {
    this.opened = open;
    byId('reader').hidden = open;
    this.root.hidden = !open;
  }
  private enter(view: ResearchViewId, state?: unknown, scrollTop = 0, sync = true): void {
    this.patchUi({ returnText: '' });
    this.setVisible(true);
    this.switchView(view, state, scrollTop, sync);
    this.main.focus({ preventScroll: true });
  }
  registerView(id: ResearchViewId, loader: ResearchViewLoader): void {
    this.loaders.set(id, loader);
  }
  isOpen = (): boolean => this.opened;
  syncFromHash(hash: string, replace = false): boolean {
    const t = parseWorkspaceHash(hash);
    if (!t) {
      return false;
    }
    if (t.mode !== 'research') {
      if (!this.opened) {
        return false;
      }
      void this.collapse(false);
      return true;
    }
    if (!this.opened) {
      if (this.snapshot?.activeView === t.view) {
        this.resumeFromPill(false);
      } else {
        this.open(t.view, undefined, false);
      }
    } else if (this.ui.value.activeView !== t.view) {
      this.switchView(t.view, undefined, 0, false);
    }
    if (replace) {
      pushWorkspaceHash(t.view, true);
    }
    return true;
  }
  notifyDocumentMutated(docId: string, deleted = false): void {
    if (deleted) {
      clearAbstractOnly(docId);
      if (this.returnAnchor?.doc === docId) {
        this.returnAnchor = undefined;
      }
    }
    this.activeModule?.onDocumentMutated?.(docId, deleted);
  }
  open(view?: ResearchViewId, ctx?: ResearchOpenContext, sync = true): void {
    if (!this.opened && !view && !ctx && this.snapshot) {
      this.resumeFromPill(sync);
      return;
    }
    this.host.prepareOpen();
    if (!this.opened && !this.returnAnchor) {
      this.returnAnchor = this.host.capturePosition();
    }
    this.openCtx = ctx;
    if (ctx?.topic !== undefined) {
      this.activeTopicTag = ctx.topic;
    }
    this.enter(view ?? this.ui.value.activeView, undefined, 0, sync);
  }
  async collapse(sync = true): Promise<void> {
    if (!this.opened) {
      return;
    }
    ++this.viewSeq;
    this.teardownView();
    this.shellCtx = this.snapshot = undefined;
    this.setVisible(false);
    this.patchUi({ overlayOpen: false, returnText: '' });
    const anchor = this.returnAnchor;
    this.returnAnchor = undefined;
    if (anchor) {
      await this.host.restorePosition(anchor).catch(err => toast(message(err)));
    }
    if (sync) {
      pushWorkspaceHash('reader');
    }
    this.host.focusAfterCollapse();
  }
  async inspectInReader(target: InspectTarget): Promise<void> {
    const [seq, view] = [++this.viewSeq, this.ui.value.activeView];
    this.snapshot = {
      activeView: view,
      viewState: this.activeModule?.saveState?.(),
      scrollTop: this.main.scrollTop
    };
    this.teardownView();
    this.setVisible(false);
    this.patchUi({ overlayOpen: false });
    pushWorkspaceHash('reader');
    try {
      await this.host.inspectFromWorkspace(target, this.returnAnchor);
    } catch (error) {
      if (seq === this.viewSeq && this.snapshot) {
        this.resumeFromPill();
      }
      throw error;
    }
    if (seq === this.viewSeq && this.snapshot) {
      this.patchUi({ returnText: researchText.returnTo(researchViewName(view)) });
    }
  }
  handleEscape(): boolean {
    if (!this.opened) {
      return false;
    }
    if (dismissInfoTip()) {
      return true;
    }
    if (this.ui.value.overlayOpen) {
      this.floatBar.hide();
      this.syncRail(false);
      this.railToggle?.focus({ preventScroll: true });
      return true;
    }
    const el = document.activeElement;
    if (
      el instanceof Element &&
      el.closest('#researchWorkspace') &&
      el.matches('input,textarea,select,[contenteditable]:not([contenteditable="false"])')
    ) {
      return false;
    }
    if (this.activeModule?.handleEscape?.() || !this.floatBar.root.hidden) {
      this.floatBar.hide();
      return true;
    }
    void this.collapse();
    return true;
  }
  private resumeFromPill(sync = true): void {
    this.host.prepareOpen();
    const snap = this.snapshot;
    this.snapshot = undefined;
    this.enter(
      snap?.activeView ?? this.ui.value.activeView,
      snap?.viewState,
      snap?.scrollTop ?? 0,
      sync
    );
  }
  private toggleRail(): void {
    if (innerWidth <= COMPACT_BP) {
      this.syncRail(!this.ui.value.overlayOpen);
      return;
    }
    const k = researchViewMeta(this.ui.value.activeView).dense ? 'dense' : 'regular';
    this.railPref[k] = !(this.railPref[k] ?? k === 'dense');
    this.syncRail();
  }
  private syncRail(nextOverlay?: boolean): void {
    const compact = innerWidth <= COMPACT_BP;
    const dense = researchViewMeta(this.ui.value.activeView).dense;
    const railCollapsed = compact ? true : (this.railPref[dense ? 'dense' : 'regular'] ?? dense);
    const overlayOpen = compact ? (nextOverlay ?? this.ui.value.overlayOpen) : false;
    this.root.dataset.railCollapsed = String(railCollapsed);
    this.root.dataset.railOverlay = overlayOpen ? 'open' : 'closed';
    this.patchUi({ railCollapsed, overlayOpen });
  }
  private loadView(view: ResearchViewId): Promise<ResearchViewModule> {
    const hit = this.modules.get(view) ?? this.loading.get(view);
    if (hit) {
      return Promise.resolve(hit);
    }
    const task = (async () => {
      try {
        if (!this.loaders.size) {
          this.registryPromise ??= import('./index.js').then(
            ({ registerResearchViews }) => registerResearchViews(this),
            err => {
              this.registryPromise = undefined;
              throw err;
            }
          );
          await this.registryPromise;
        }
        const loader = this.loaders.get(view);
        if (!loader) {
          throw new Error(`Unknown research view: ${view}`);
        }
        const mod = await loader();
        this.modules.set(view, mod);
        return mod;
      } finally {
        this.loading.delete(view);
      }
    })();
    this.loading.set(view, task);
    return task;
  }
  private async mountModule(mod: ResearchViewModule, seq: number, state?: unknown, top = 0) {
    this.main.replaceChildren();
    this.activeModule = mod;
    const h = this.host;
    const ctx: ResearchShellContext = {
      ...h,
      activeDocId: () => h.activeDocId(),
      activeTopic: () => this.activeTopicTag,
      setActiveTopic: tag => (this.activeTopicTag = tag),
      openContext: () => this.openCtx,
      openView: (n, c) => this.open(n, c),
      inspectInReader: t => this.inspectInReader(t),
      notifyDocumentMutated: (id, del) => this.notifyDocumentMutated(id, del),
      refreshNotebook: id => h.refreshNotebook?.(id),
      paperFloatBar: this.floatBar,
      openSettings: tab => h.openSettings?.(tab),
      arxivFormat: () => h.arxivFormat?.() ?? 'html'
    };
    this.shellCtx = ctx;
    await Promise.resolve(mod.mount(this.main, ctx, state)).then(
      () => seq === this.viewSeq && (this.main.scrollTop = top),
      err => seq === this.viewSeq && toast(message(err))
    );
  }
  private switchView(view: ResearchViewId, state?: unknown, scrollTop = 0, sync = true): void {
    const seq = ++this.viewSeq;
    this.teardownView();
    this.patchUi({ activeView: view });
    if (sync) {
      pushWorkspaceHash(view);
    }
    this.syncRail();
    this.main.replaceChildren();
    const mod = this.modules.get(view);
    if (mod) {
      void this.mountModule(mod, seq, state, scrollTop);
      return;
    }
    this.main.append(el('p', 'hint', label('Loading…', '正在加载…')));
    void this.loadView(view).then(
      m => seq === this.viewSeq && this.opened && void this.mountModule(m, seq, state, scrollTop),
      err => {
        if (seq === this.viewSeq && this.opened) {
          const text = message(err);
          this.main.replaceChildren(el('p', 'hint', text));
          toast(text);
        }
      }
    );
  }
}
