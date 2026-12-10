import {
  readSelectionRange,
  readTranslatedLocator,
  type SavedSelectionRange,
  type TranslatedLocator
} from '../shared/source-link.js';
import { collectionsDialog } from './collections-dialog.js';
import type { DocSearch } from './doc-search.js';
import { mountFirstRunBanner } from './first-run.js';
import { bindJumpHistoryControls, type JumpHistory } from './jump-history.js';
import { libraryDialog } from './library-dialog.js';
import { discussionId } from './passage-links.js';
import { bindPdfControls, type PdfControlsHandle, type ZoomSetting } from './pdf-controls.js';
import { bindPdfDropTarget, isPdfFile } from './pdf-import.js';
import type { TranslationFocus } from './pdf/focus.js';
import type { PdfPageView } from './pdf-view.js';
import type { ReaderCapture } from './reader-capture.js';
import { bindSidebarTabs, initReaderChrome, type SidebarTab } from './reader-chrome.js';
import type { ReadingDesk, ReadingMode } from './reading-desk.js';
import type { ResearchWorkspace } from './research/workspace-shell.js';
import type { SelectionCard } from './selection-card.js';
import { settingsDialog } from './settings-dialog.js';
import { installShortcuts } from './shortcuts.js';
import {
  createSkinMenuGroup,
  mountSkinHost,
  registerSkinGlideTrack,
  runSkinLayoutTransition
} from './skin/index.js';
import {
  button,
  byId,
  message,
  readerLabel as label,
  sourceUrl,
  toast,
  type Glyph,
  type ReaderPort
} from './ui.js';

interface ReaderBindingHost {
  readonly port: ReaderPort;
  readonly desk: ReadingDesk;
  readonly jumpHistory: JumpHistory;
  readonly search: DocSearch;
  readonly card: SelectionCard;
  readonly capture: ReaderCapture;
  readonly research: ResearchWorkspace;
  isPdf(): boolean;
  pdfView(): PdfPageView | undefined;
  zoom(): ZoomSetting;
  setZoom(value: ZoomSetting): void;
  targetLanguage(): string;
  defaultDocId(): Promise<string>;
  navigateNoHistory(
    id: string,
    page?: number,
    anchor?: string,
    quote?: string,
    target?: TranslatedLocator,
    range?: SavedSelectionRange
  ): Promise<void>;
  keepSourceReply(source: URL): void;
  setReadingMode(mode: ReadingMode): void;
  selectTab(tab: SidebarTab): void;
  toggleSidebar(tab: SidebarTab): void;
  jumpInHistory(dir: 'back' | 'forward'): Promise<void>;
  attachAbstractPdf(file: File): Promise<void>;
  refreshNotebookHighlights(): void;
}

export interface ReaderBindingsHandle {
  readonly pdfControls: PdfControlsHandle;
  readonly firstRun: ReturnType<typeof mountFirstRunBanner>;
  closeMenu(restoreFocus?: boolean): void;
  syncMenuActions(): void;
  syncJumpControls(): void;
  bindWindowEvents(): void;
}

export function bindReaderControls(host: ReaderBindingHost): ReaderBindingsHandle {
  const { port, desk, jumpHistory, search, card, capture, research } = host;
  const closeMenu = (restoreFocus = false): void => {
    if (byId('menu').hidden) {
      return;
    }
    byId('menu').hidden = true;
    byId('more').setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      byId('more').focus({ preventScroll: true });
    }
  };
  const { click, openPageJump } = initReaderChrome({
    getPage: () => port.page,
    onJumpPage: page => port.navigate(port.doc.id, page),
    onStepPage: step => port.navigate(port.doc.id, port.page + step),
    onToggleSidebar: tab => host.toggleSidebar(tab),
    onCapture: () => capture.beginCapture(),
    onOpenLibrary: () => libraryDialog(port),
    onCloseMenu: () => closeMenu()
  });
  const firstRun = mountFirstRunBanner(async files => {
    await port.importFiles(files, text => toast(text));
  });
  click('readText', () => capture.toggleReadText());
  click('placePin', () => capture.togglePlacePin());
  window.addEventListener('paper-reader:reextract-matrix', event =>
    research.open('review-table', {
      docId: (event as CustomEvent<{ docId?: string }>).detail?.docId
    })
  );
  const resizePages = (value: ZoomSetting) => {
    host.setZoom(value);
    desk.setZoom(value);
    const view = host.pdfView();
    if (view) {
      view.setZoom(value);
    } else if (!host.isPdf()) {
      const n = value === 'fit-page' ? 1 : value;
      document.querySelector<HTMLElement>('.pages')!.style.width = n * 100 + '%';
      for (const sheet of document.querySelectorAll<HTMLElement>('.web-reading-sheet')) {
        sheet.style.setProperty('--article-zoom', String(n));
      }
    }
    search.paintPage();
  };
  const pdfControls = bindPdfControls({
    getZoom: () => host.zoom(),
    setZoom: resizePages,
    getTargetLanguage: () => host.targetLanguage(),
    onTargetLanguageSaved: () => port.refresh(),
    openLanguageSettings: () => settingsDialog(port, 'ai'),
    onRetranslatePage: async () => {
      await port.retranslateBlocks?.();
    },
    closeMenu: r => closeMenu(r),
    onFocusChange: (mode: TranslationFocus) => {
      desk.setFocus(mode);
      host.pdfView()?.setFocusMode(mode, true);
      search.paintPage();
    }
  });
  const setMode = (mode: ReadingMode) =>
    runSkinLayoutTransition(
      () => host.setReadingMode(mode),
      () => [byId('original')]
    );
  click('translationOnly', () => setMode('translation'));
  for (const side of ['originalScale', 'translationScale'] as const) {
    const control = byId<HTMLSelectElement>(side);
    control.ariaLabel =
      side === 'originalScale'
        ? label('Original scale', '原文大小')
        : label('Translation scale', '译文大小');
    control.title = control.ariaLabel;
    control.onchange = () => desk.setSideScale(side, Number(control.value));
  }
  click('originalMode', () => setMode('source'));
  click('parallel', () => setMode('bilingual'));
  registerSkinGlideTrack(
    document.querySelector<HTMLElement>('.rail-head [role="tablist"]')!,
    '[role="tab"][aria-selected="true"]'
  );
  registerSkinGlideTrack(
    document.querySelector<HTMLElement>('.reader-mode-switch')!,
    'button[aria-pressed="true"]'
  );
  registerSkinGlideTrack(byId('contentsPanel'), '.toc-entry[aria-current="location"]', true);
  mountSkinHost();
  bindSidebarTabs(click, tab => host.selectTab(tab));
  click('closeDialog', () => byId<HTMLDialogElement>('dialog').close());
  const stepPage = (delta: -1 | 1): boolean => {
    const limit = host.isPdf() ? port.pageCount : (port.doc.book?.sections.length ?? 0);
    if (!limit || (delta > 0 ? port.page >= limit : port.page <= 1)) {
      return false;
    }
    void port.navigate(port.doc.id, port.page + delta).catch(e => toast(message(e)));
    return true;
  };
  const shortcuts = installShortcuts({
    isCapturing: () => capture.capturing,
    isPlacingPin: () => capture.placingPin,
    isSearchOpen: () => search.isOpen,
    isMenuOpen: () => !byId('menu').hidden,
    isCardOpen: () => !byId('card').hidden,
    isRailModal: () => byId('rail').hasAttribute('aria-modal'),
    openSearch: () => search.open(),
    closeSearch: () => search.close(),
    cancelCapture: () => capture.cancelCapture(true),
    closeMenu: () => closeMenu(true),
    dismissDrawer: () => desk.dismissDrawer(),
    dismissCard: () => card.dismiss(true),
    openLibrary: () => void libraryDialog(port).catch(e => toast(message(e))),
    openPageJump,
    beginCapture: () => {
      if (!port.view?.beginRegion) {
        return false;
      }
      capture.beginCapture();
      return true;
    },
    stepPage,
    stepHistory: dir => {
      if (dir === 'back' ? jumpHistory.canBack() : jumpHistory.canForward()) {
        void host.jumpInHistory(dir).catch(e => toast(message(e)));
      }
    },
    toggleBilingual: () => setMode(desk.mode === 'bilingual' ? 'source' : 'bilingual'),
    toggleSidebar: tab => host.toggleSidebar(tab),
    stepZoom: delta => pdfControls.stepZoom(delta),
    isResearchWorkspaceOpen: () => research.isOpen(),
    toggleResearchWorkspace: () => (research.isOpen() ? void research.collapse() : research.open()),
    handleWorkspaceEscape: () => research.handleEscape()
  });
  const hiddenMenuBtn = (glyph: Glyph, restoreFocus: boolean, fn: () => void) => {
    const node = button(
      '',
      () => {
        closeMenu(restoreFocus);
        fn();
      },
      '',
      glyph
    );
    node.hidden = true;
    return node;
  };
  const menuPin = hiddenMenuBtn('pin', false, () => capture.togglePlacePin());
  const menuRead = hiddenMenuBtn('note', true, () => capture.toggleReadText());
  const jumpControls = bindJumpHistoryControls({
    history: jumpHistory,
    isMobileBar: () => desk.isMobileBar,
    closeMenu: r => closeMenu(r),
    onBack: () => host.jumpInHistory('back'),
    onForward: () => host.jumpInHistory('forward')
  });
  const skinMenu = createSkinMenuGroup(() => closeMenu(true));
  const syncMenuActions = (): void => {
    const narrow = desk.isMobileBar;
    const pin = byId('placePin');
    const read = byId('readText');
    menuPin.hidden = !narrow || pin.hidden;
    menuPin.lastChild!.textContent = pin.textContent;
    menuRead.hidden = !narrow || read.hidden;
    menuRead.lastChild!.textContent = read.textContent;
    skinMenu.sync();
    jumpControls.sync();
  };
  click('more', () => {
    const menu = byId('menu');
    if (!menu.hidden) {
      closeMenu(true);
      return;
    }
    syncMenuActions();
    menu.hidden = false;
    const moreRect = byId('more').getBoundingClientRect();
    const right = Math.max(6, innerWidth - moreRect.right) + 'px';
    const top = moreRect.bottom + 4 + 'px';
    menu.style.right = right;
    menu.style.top = top;
    menu.parentElement?.style.setProperty('--menu-right', right);
    menu.parentElement?.style.setProperty('--menu-top', top);
    byId('more').setAttribute('aria-expanded', 'true');
    menu.querySelector<HTMLElement>('button:not([hidden])')?.focus();
  });
  const items: [string, Glyph, () => unknown][] = [
    [label('Find in document', '文档内搜索'), 'search', () => search.open()],
    [
      label('Vocabulary and history', '生词与历史'),
      'clock',
      async () => {
        await port.refresh();
        collectionsDialog(port);
      }
    ],
    [label('Keyboard shortcuts', '快捷键'), 'keyboard', () => shortcuts.open()],
    [
      label('Reset reading layout', '重置阅读布局'),
      'columns',
      () => {
        capture.readingText = false;
        host.setReadingMode('source');
        desk.reset();
        capture.updatePageFormat();
        resizePages(1);
        pdfControls.syncZoom(1);
        host.pdfView()?.setFocusMode(desk.focus);
        toast(label('Reading layout reset.', '阅读布局已重置。'));
      }
    ],
    [label('Connections', '连接设置'), 'settings', () => settingsDialog(port)],
    [
      label('Open in new tab', '在新标签页打开'),
      'popout',
      () => window.open(sourceUrl(port.doc.id, port.page), '_blank', 'noopener')
    ]
  ];
  byId('menu').append(...jumpControls.menuButtons, menuPin, menuRead);
  for (const [title, glyph, action] of items) {
    byId('menu').append(
      button(
        title,
        async () => {
          closeMenu(true);
          await action();
        },
        '',
        glyph
      )
    );
  }
  byId('menu').append(skinMenu.element);
  desk.connect(
    mode => host.pdfView()?.setFocusMode(mode),
    () => host.refreshNotebookHighlights()
  );
  bindPdfDropTarget(
    byId('reader'),
    files => {
      if (port.doc.kind === 'abstract' && files.length === 1 && isPdfFile(files[0])) {
        void host.attachAbstractPdf(files[0]);
        return;
      }
      void port.importFiles(files, text => toast(text)).catch(e => toast(message(e)));
    },
    { isBlocked: () => research.isOpen() || Boolean(document.querySelector('dialog[open]')) }
  );
  const inMenu = (target: EventTarget | null) =>
    target instanceof Element &&
    Boolean(
      target.closest(
        desk.isMobileBar ? '.more-menu-shell,#more,#pdfThemeMenu' : '#menu,#more,#pdfThemeMenu'
      )
    );
  byId('menu').parentElement!.addEventListener('focusout', event => {
    if (
      !byId('menu').hidden &&
      event.relatedTarget instanceof HTMLElement &&
      !inMenu(event.relatedTarget)
    ) {
      closeMenu();
    }
  });
  document.addEventListener('pointerdown', e => {
    if (!(e.target instanceof Element)) {
      return;
    }
    if (!inMenu(e.target)) {
      closeMenu();
    }
    if (
      !card.hasOpenTool &&
      !e.target.closest(
        '#card,#selectionDock,#docSearch,#rail,#paperScroll,#pageFormat,#returnDiscussion,.headings,.paper-chat,.desk-split,.topbar,#mobileBar,#pdfThemeMenu,.citation-preview,.figure-pin-card,dialog'
      )
    ) {
      card.dismiss();
    }
  });
  const bindWindowEvents = () => {
    const checkNotebook = () => {
      if (!document.hidden) {
        void port.refresh().catch(error => toast(message(error)));
      }
    };
    window.addEventListener('focus', checkNotebook);
    document.addEventListener('visibilitychange', checkNotebook);
    window.addEventListener('popstate', () => {
      const current = new URL(location.href);
      const query = current.searchParams;
      if (research.syncFromHash(current.hash)) {
        return;
      }
      if (discussionId(current)) {
        void port.openNotebookSource(current).catch(error => toast(message(error)));
        return;
      }
      void Promise.resolve(query.get('doc') || host.defaultDocId())
        .then(docId =>
          host.navigateNoHistory(
            docId,
            Number(query.get('page')) || undefined,
            query.get('anchor') || undefined,
            query.get('quote') || undefined,
            readTranslatedLocator(current),
            readSelectionRange(current)
          )
        )
        .then(() => host.keepSourceReply(current))
        .catch(error => toast(message(error)));
    });
  };
  return {
    pdfControls,
    firstRun,
    closeMenu,
    syncMenuActions,
    syncJumpControls: () => jumpControls.sync(),
    bindWindowEvents
  };
}
