import type { TranslationFocus } from './pdf/focus.js';
import {
  applyDrawerModal,
  bindDeskControls,
  bindPositionSelect,
  clamp,
  clampFloat,
  connectFloat,
  readDeskSettings,
  saveDeskSettings,
  syncSliderAria,
  type HighlightDisplay,
  type ReadingMode,
  type SidebarPosition
} from './desk-gestures.js';
import { parseZoom, type ZoomSetting } from './pdf-controls.js';
import { syncSidebarToggleButtons } from './reader-chrome.js';
import { runSkinLayoutTransition } from './skin/host.js';
import { byId, el, readerLabel as label } from './ui.js';

export type { ReadingMode };
export const compactReader = '(max-width: 700px), (max-width: 900px) and (max-height: 520px)';

const setDragHandle = (el: HTMLElement, on: boolean, title: string): void => {
  el.tabIndex = on ? 0 : -1;
  el.title = on ? title : '';
};

export class ReadingDesk {
  private settings = readDeskSettings();
  private narrow = matchMedia(compactReader);
  private mobileBar = matchMedia('(max-width: 520px)');
  private readingWidth = matchMedia('(max-width: 1280px)');
  private root = byId('reader');
  private returnTo?: HTMLElement;
  private discussion?: { select: HTMLSelectElement; handle: HTMLElement };
  private pdf = false;
  private book = false;
  private contents = false;
  private effectiveFocus?: TranslationFocus;

  get focus(): TranslationFocus {
    const s = this.settings.focus;
    if (s === 'column' || s === 'passage' || s === 'page') {
      return s;
    }
    return this.readingWidth.matches ? 'column' : 'page';
  }
  get zoom() {
    return parseZoom(this.settings.zoom);
  }
  get mode(): ReadingMode {
    return this.settings.mode === 'translation' || this.settings.mode === 'bilingual'
      ? this.settings.mode
      : 'source';
  }
  get isNarrow() {
    return this.narrow.matches;
  }
  get isMobileBar() {
    return this.mobileBar.matches;
  }
  get visibleLanguage(): 'original' | 'translation' {
    return this.mode === 'translation' ? 'translation' : 'original';
  }
  get notebookOpen(): boolean {
    return this.isNarrow
      ? (this.settings.drawerOpen ?? this.settings.notebookOpen ?? false)
      : (this.settings.notebookOpen ?? this.book);
  }
  get highlightDisplay(): HighlightDisplay {
    return this.settings.highlightDisplay === 'separate' ? 'separate' : 'inline';
  }
  private get position(): SidebarPosition {
    const d = this.settings.notebookDock;
    if (d === 'left' || d === 'right' || d === 'float') {
      return d;
    }
    return this.settings.notebookFloating === true ? 'float' : 'right';
  }
  private get pose(): SidebarPosition | 'sheet' {
    return this.isNarrow ? 'sheet' : this.position;
  }
  private save = () => saveDeskSettings(this.settings);
  setZoom = (v: ZoomSetting) => {
    this.settings.zoom = v;
    this.save();
  };
  setSideScale(side: 'originalScale' | 'translationScale', value: number): void {
    this.settings[side] = clamp(value, 0.75, 1.5);
    this.applyKeepingPage();
    this.save();
  }
  setMode = (mode: ReadingMode) => {
    this.settings.mode = mode;
    this.apply();
    this.save();
  };
  setFocus = (v: TranslationFocus) => {
    this.settings.focus = v;
    this.effectiveFocus = undefined;
    this.apply();
    this.save();
  };
  setEffectiveFocus = (v: TranslationFocus) => {
    this.effectiveFocus = v;
    this.root.dataset.translationView = this.pdf ? v : 'page';
  };
  setDocument = (pdf: boolean, book = false) => {
    this.pdf = pdf;
    this.book = book;
    this.effectiveFocus = undefined;
    this.apply();
  };
  setContents = (active: boolean) => {
    this.contents = active;
    syncSidebarToggleButtons(this.notebookOpen, this.contents);
  };
  showNotebook(value = true, drawerOnly = false): void {
    const rail = byId('rail');
    const active = document.activeElement;
    if (
      value &&
      active instanceof HTMLElement &&
      !rail.contains(active) &&
      active !== document.body
    ) {
      this.returnTo = active;
    }
    if (value === this.notebookOpen) {
      return;
    }
    if (drawerOnly && this.isNarrow) {
      this.settings.drawerOpen = value;
    } else {
      this.settings.notebookOpen = value;
      delete this.settings.drawerOpen;
    }
    runSkinLayoutTransition(
      () => this.applyKeepingPage(),
      () => [byId('original'), byId('translated')]
    );
    this.save();
    if (value) {
      const target = this.isNarrow
        ? byId('closeRail')
        : rail.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      target?.focus({ preventScroll: true });
    } else if (rail.contains(active) || this.isNarrow) {
      const fallback = byId(this.contents ? 'contentsToggle' : 'mobileRail');
      (this.returnTo?.getClientRects().length ? this.returnTo : fallback).focus({
        preventScroll: true
      });
    }
  }
  reset(): void {
    this.settings = { highlightDisplay: this.highlightDisplay };
    this.effectiveFocus = undefined;
    this.apply();
    this.save();
  }
  dismissDrawer(): boolean {
    if (!this.isNarrow || !this.notebookOpen) {
      return false;
    }
    this.showNotebook(false, true);
    return true;
  }
  private notebookLimits(): [number, number] {
    const max = Math.max(160, Math.min(740, this.root.clientWidth * 0.45));
    return [Math.min(235, max), max];
  }
  private applyKeepingPage(): void {
    const paper = byId('paperScroll');
    const page = byId(this.visibleLanguage === 'original' ? 'original' : 'translated');
    const offset = paper.scrollTop / Math.max(page.offsetHeight, 1);
    const tr = byId('translated');
    const tOffset = tr.scrollTop / Math.max(tr.scrollHeight, 1);
    this.apply();
    paper.scrollTop = offset * page.offsetHeight;
    if (tOffset) {
      tr.scrollTop = tOffset * tr.scrollHeight;
    }
  }
  private setPxVar(name: string, v: number | undefined): void {
    if (typeof v === 'number' && Number.isFinite(v)) {
      this.root.style.setProperty(name, v + 'px');
    } else {
      this.root.style.removeProperty(name);
    }
  }
  private apply(): void {
    const pref = this.pdf ? this.focus : 'page';
    const bi = this.mode === 'bilingual';
    this.root.dataset.translationView = this.pdf ? (this.effectiveFocus ?? pref) : 'page';
    this.root.dataset.readingMode = this.mode;
    this.root.dataset.compactLanguage = this.visibleLanguage;
    this.root.querySelector('.workspace')?.classList.toggle('single', this.mode === 'source');
    byId('originalMode').setAttribute('aria-pressed', String(this.mode === 'source'));
    byId('translationOnly').setAttribute('aria-pressed', String(this.mode === 'translation'));
    for (const side of ['originalScale', 'translationScale'] as const) {
      const value = clamp(this.settings[side] || 1, 0.75, 1.5);
      byId<HTMLSelectElement>(side).value = String(value);
      this.root.style.setProperty(
        side === 'originalScale' ? '--original-scale' : '--translation-scale',
        String(value)
      );
    }
    byId('parallel').setAttribute('aria-pressed', String(bi));
    this.applyNotebook();
    this.setPxVar('--preview-height', this.settings.previewHeight);
    const prop = clamp(this.settings.proportion ?? (pref === 'page' ? 0.5 : 0.62), 0.25, 0.76);
    this.root.style.setProperty('--source-track', prop + 'fr');
    this.root.style.setProperty('--target-track', 1 - prop + 'fr');
    const pct = Math.round(prop * 100);
    syncSliderAria(byId('pageSplit'), 25, 76, pct, label(`${pct}% original`, `原文占 ${pct}%`));
    const scope = byId<HTMLSelectElement>('translationMode');
    scope.hidden = !this.pdf;
    scope.value =
      this.effectiveFocus && this.effectiveFocus !== 'page' && this.focus === 'page'
        ? 'column'
        : this.focus;
  }
  private applyNotebook(): void {
    this.root.dataset.notebookOpen = String(this.notebookOpen);
    const rail = byId('rail');
    rail.classList.toggle('open', this.notebookOpen);
    const pose = this.pose;
    this.root.dataset.notebookPose = pose;
    applyDrawerModal(this.root, rail, pose === 'sheet' && this.notebookOpen);
    const move = label('Drag or use the arrow keys to move', '拖动或用方向键移动');
    setDragHandle(byId('notebookHandle'), pose === 'float', move);
    const poseEl = byId<HTMLSelectElement>('notebookPose');
    poseEl.hidden = pose === 'sheet';
    poseEl.value = this.position;
    if (this.discussion) {
      this.discussion.select.value = this.position;
      setDragHandle(this.discussion.handle, pose === 'float' && !this.notebookOpen, move);
    }
    syncSidebarToggleButtons(this.notebookOpen, this.contents);
    const [small, large] = this.notebookLimits();
    const w = this.settings.notebookWidth;
    this.setPxVar(
      '--rail-width',
      typeof w === 'number' && Number.isFinite(w) ? clamp(w, small, large) : undefined
    );
    this.placeFloat();
    syncSliderAria(byId('notesSplit'), small, large, rail.offsetWidth);
  }
  private setDock(next: SidebarPosition): void {
    this.settings.notebookDock = next;
    delete this.settings.notebookFloating;
    this.applyKeepingPage();
    this.save();
  }
  attachDiscussion(header: HTMLElement, signal: AbortSignal): void {
    const handle = header.querySelector('h3')!;
    const select = el('select', 'sidebar-position discussion-position');
    select.id = 'discussionPosition';
    handle.after(select);
    this.discussion = { select, handle };
    bindPositionSelect(
      select,
      label('Discussion position', '讨论栏位置'),
      this.position,
      n => this.setDock(n),
      signal
    );
    this.bindFloat(handle, byId('selectionDock'), signal);
    signal.addEventListener(
      'abort',
      () => {
        if (this.discussion?.select === select) {
          this.discussion = undefined;
        }
      },
      { once: true }
    );
    this.applyNotebook();
  }
  connect(
    onDefaultFocusChange: (mode: TranslationFocus) => void,
    onHighlightDisplay: () => void
  ): void {
    bindDeskControls(this.root, {
      settings: this.settings,
      getPose: () => this.pose,
      getPosition: () => this.position,
      highlightDisplay: this.highlightDisplay,
      limits: () => this.notebookLimits(),
      onDock: n => this.setDock(n),
      onClose: () => this.showNotebook(false),
      onHighlightDisplay,
      onPlaceFloat: () => this.placeFloat(),
      onApply: () => this.applyKeepingPage(),
      onCommit: () => this.save()
    });
    window.addEventListener('resize', () => this.apply());
    this.readingWidth.addEventListener('change', () => {
      if (!this.settings.focus) {
        onDefaultFocusChange(this.focus);
      }
    });
    this.bindFloat(byId('notebookHandle'), byId('rail'));
    this.apply();
  }
  private floatBounds = () => ({
    minX: 0,
    minY: 0,
    maxX: this.root.clientWidth,
    maxY: this.root.clientHeight
  });
  private placeFloat(): void {
    const panel =
      this.pose === 'float' ? byId(this.notebookOpen ? 'rail' : 'selectionDock') : undefined;
    if (!panel?.offsetWidth) {
      return;
    }
    const at = this.settings.notebookPosition;
    const pos = clampFloat(
      panel,
      at?.x ?? this.root.clientWidth - panel.offsetWidth - 20,
      at?.y ?? 64,
      this.floatBounds()
    );
    this.setPxVar('--float-x', pos.x);
    this.setPxVar('--float-y', pos.y);
  }
  private bindFloat(handle: HTMLElement, panel: HTMLElement, signal?: AbortSignal): void {
    connectFloat({
      handle,
      panel,
      signal,
      enabled: () => this.pose === 'float',
      bounds: this.floatBounds,
      onMove: (x, y) => {
        this.setPxVar('--float-x', x);
        this.setPxVar('--float-y', y);
      },
      onCommit: (x, y) => {
        this.settings.notebookPosition = { x, y };
        this.save();
      }
    });
  }
}
