import type { AnnotationColor } from '../shared/annotations.js';
import { DEFAULT_TARGET_LANGUAGE } from '../shared/languages.js';
import {
  readSelectionRange,
  readTranslatedLocator,
  type SavedSelectionRange,
  type TranslatedLocator
} from '../shared/source-link.js';
import type {
  ChatSource,
  DocumentInfo,
  NotebookSnapshot,
  OpenDocument,
  PageView,
  ReaderState,
  SelectionHit,
  SourceRecord
} from '../shared/types.js';
import { AnnotationLayer } from './annotation-layer.js';
import { AnnotationWorkspace } from './annotations-panel.js';
import { trackBookPlace } from './book-position.js';
import { installCitationRegistry } from './citation-registry.js';
import { outlineLocation, ReaderContents } from './contents.js';
import type { DiscussionRef } from './discussion-drafts.js';
import { DocSearch } from './doc-search.js';
import { FigurePins } from './figure-pin.js';
import { formatIntakeToast } from './first-run.js';
import {
  captureReadingPosition,
  JumpHistory,
  restoreReadingScroll,
  type ReadingPosition
} from './jump-history.js';
import { libraryDialog } from './library-dialog.js';
import {
  discardNotebook,
  insertNotebookPassage,
  leaveNotebook,
  refreshNotebookHighlights
} from './notebook-loader.js';
import { notesPanel } from './notes-panel.js';
import { PaperChat } from './paper-chat.js';
import { discussionId } from './passage-links.js';
import type { ZoomSetting } from './pdf-controls.js';
import { importPdfFiles } from './pdf-import.js';
import type { PdfDocument, PdfPageView } from './pdf-view.js';
import { questionModelButton } from './question-model.js';
import { bindReaderControls, type ReaderBindingsHandle } from './reader-bindings.js';
import { ReaderCapture } from './reader-capture.js';
import {
  openLibraryLabel,
  SIDEBAR_TABS,
  syncSidebarChrome,
  type SidebarTab
} from './reader-chrome.js';
import {
  inspectWorkspaceTarget,
  keepSourceReply,
  loadDocumentSource,
  locateAnchorInView,
  needsTranslation,
  openNotebookSourceUrl,
  rememberReadingUrl,
  resolvePublisherAnchor,
  resolveScrollRestore,
  type LoadedSource,
  type NavigateOptions
} from './reader-navigation.js';
import {
  applyReadingMode,
  openContentsDestination,
  renderReaderPage,
  upgradeAbstractPdf
} from './reader-page-renderer.js';
import { ReaderTranslation } from './reader-translation.js';
import { ReadingDesk, type ReadingMode } from './reading-desk.js';
import { trackReadingProgress } from './reading-progress.js';
import { referencePanel } from './reference-panel.js';
import { researchText, type ResearchViewId } from './research/labels.js';
import { locateQuoteInView, type ResearchOpenContext } from './research/state.js';
import { ResearchWorkspace } from './research/workspace-shell.js';
import { SelectionCard } from './selection-card.js';
import { isScreenshotAnchor } from './selection-context.js';
import { settingsDialog } from './settings-dialog.js';
import { broadcastDocTags, closeTagPopover } from './tag-picker.js';
import { mountToastHost } from './ui-kit/toast.js';
import {
  api,
  button,
  byId,
  el,
  message,
  readerLabel as label,
  sourceUrl,
  toast,
  type ReaderPort
} from './ui.js';

function notebookSnapshotChanged(
  prev: NotebookSnapshot | undefined,
  prevError: string | undefined,
  prevVault: string,
  nextVault: string,
  book: { value?: NotebookSnapshot; error: string }
): boolean {
  return Boolean(
    prevError !== book.error ||
    prev?.revision !== book.value?.revision ||
    prev?.desktopOpenAvailable !== book.value?.desktopOpenAvailable ||
    prev?.path !== book.value?.path ||
    prevVault !== nextVault ||
    book.value?.notes.some((note, i) => note.updatedAt !== prev?.notes[i]?.updatedAt)
  );
}

class Reader implements ReaderPort {
  doc: DocumentInfo = { id: '', title: '', kind: 'pdf', defaultPage: 1 };
  page = 1;
  state: ReaderState = {
    notes: [],
    vocabulary: [],
    history: [],
    settings: {
      hasApiKey: false,
      aiMode: 'unconfigured',
      model: '',
      baseUrl: '',
      targetLanguage: DEFAULT_TARGET_LANGUAGE,
      vaultPath: '',
      hasZoteroKey: false,
      zoteroLibraryId: '',
      zoteroLibraryType: 'user'
    }
  };
  view?: PageView;
  notebook?: NotebookSnapshot;
  notebookError?: string;
  pdf?: PdfDocument;
  private loadedId = '';
  private leaveBookReading?: (save?: boolean) => void;
  private leaveProgress?: (save?: boolean) => void;
  readonly card = new SelectionCard(this);
  readonly chat = new PaperChat(this);
  readonly desk = new ReadingDesk();
  private readonly pins = new FigurePins(
    byId('reader').querySelector<HTMLElement>('.workspace')!,
    (docId, page, anchor) => this.navigate(docId, page, anchor)
  );
  readonly contents = new ReaderContents(
    dest => openContentsDestination(this, dest),
    () => this.pdfView?.outlineTop() ?? 0,
    () => settingsDialog(this)
  );
  readonly marks = new AnnotationWorkspace({
    showIndex: () => {
      this.card.inspectMark();
      this.tab = 'marks';
      this.desk.showNotebook();
      this.repaintNotes();
    },
    locate: async note => {
      const url = new URL(note.sourceUrl);
      await this.navigate(
        note.docId,
        note.page,
        note.anchor,
        note.quote,
        readTranslatedLocator(url),
        readSelectionRange(url)
      );
      if (note.docId === this.doc.id && note.page === this.page) {
        this.markLayer.locate(note);
      }
    },
    cite: (note, excerpt) => insertNotebookPassage(this, note, excerpt),
    repaintPage: () => {
      this.paintMarks();
      refreshNotebookHighlights(this);
      this.syncHighlightPreference();
    },
    trigger: id => this.markLayer.trigger(id),
    refresh: () => this.refresh()
  });
  readonly markLayer = new AnnotationLayer(
    (id, trigger) => {
      this.card.inspectMark();
      this.marks.open(id, trigger);
    },
    point => {
      this.capture.finishPin();
      this.marks.addPin(this.doc, this.page, point);
    },
    () => {
      this.capture.finishPin();
      (byId('placePin').offsetParent ? byId('placePin') : byId('more')).focus({
        preventScroll: true
      });
    }
  );
  private attachingPdf = false;
  epoch = 0;
  navigating?: number;
  private stateEpoch = 0;
  zoom: ZoomSetting = this.desk.zoom;
  bindings?: ReaderBindingsHandle;
  private tab: SidebarTab = 'notes';
  private reference?: { doc: DocumentInfo; unmount: () => void };

  get parallel(): boolean {
    return this.desk.mode !== 'source';
  }
  get pdfView(): PdfPageView | undefined {
    return this.view && 'setTextView' in this.view ? (this.view as PdfPageView) : undefined;
  }
  get pageCount(): number {
    return this.pdf?.pages || this.doc.book?.sections.length || 0;
  }

  readonly jumpHistory = new JumpHistory(() => this.bindings?.syncJumpControls());
  readonly search = new DocSearch({
    doc: () => this.doc,
    page: () => this.page,
    targetLanguage: () => this.state.settings.targetLanguage || DEFAULT_TARGET_LANGUAGE,
    view: () => this.view,
    isBilingual: () => this.parallel,
    showSource: () => this.setReadingMode('source'),
    showTranslation: () => this.setReadingMode('bilingual'),
    navigateToPage: page => this.navigate(this.doc.id, page),
    pushHistory: () => this.jumpHistory.push(this.readingPosition(false)),
    focusBlock: id => this.pdfView?.focusBlock?.(id)
  });
  readonly translation = new ReaderTranslation({
    port: this,
    search: this.search,
    card: this.card,
    isPdf: () => Boolean(this.pdf),
    isBilingual: () => this.parallel,
    isNavigating: () => Boolean(this.navigating),
    epoch: () => this.epoch,
    pdfControls: () => this.bindings?.pdfControls,
    rerenderPage: () => renderReaderPage(this, ++this.epoch)
  });
  readonly capture = new ReaderCapture({
    port: this,
    desk: this.desk,
    card: this.card,
    marks: this.marks,
    markLayer: this.markLayer,
    pins: this.pins,
    search: this.search,
    pdf: () => this.pdf,
    pdfView: () => this.pdfView,
    setReadingMode: mode => this.setReadingMode(mode),
    syncMenuActions: () => this.bindings?.syncMenuActions(),
    readingPosition: () => this.readingPosition(),
    restoreReading: pos => this.restoreReading(pos)
  });
  readonly research = new ResearchWorkspace({
    activeDocId: () => this.doc.id,
    prepareOpen: () => {
      closeTagPopover();
      this.card.close();
      this.bindings?.closeMenu();
      this.capture.cancelCapture(false);
      this.capture.cancelPin();
      this.marks.closePageEditor();
    },
    capturePosition: () => this.readingPosition(true),
    restorePosition: anchor => this.restoreReading(anchor),
    inspectFromWorkspace: (target, ret) => inspectWorkspaceTarget(this, target, ret),
    refreshNotebook: docId => {
      if (docId === this.doc.id) {
        void this.refresh().catch(() => undefined);
      }
    },
    openSettings: tab => settingsDialog(this, tab ?? 'ai'),
    arxivFormat: () => this.state.settings.arxivFormat ?? 'html',
    createModelPicker: () => questionModelButton(this),
    currentQuestionModel: () => this.state.settings.questionModel,
    aiConfigured: () => this.state.settings.aiMode !== 'unconfigured',
    syncActiveDocMeta: (docId, meta) => {
      if (this.doc.id === docId) {
        this.doc.meta = meta;
        broadcastDocTags(docId, meta);
      }
    },
    focusAfterCollapse: () =>
      (
        byId('workspaceSwitch').querySelector<HTMLElement>('.rw-sw-research') ?? byId('library')
      ).focus({
        preventScroll: true
      })
  });

  async start(): Promise<void> {
    mountToastHost();
    installCitationRegistry(() => this.pdf, {
      jumpToPage: page => this.navigate(this.doc.id, page),
      openDocument: opened => this.openDocument(opened)
    });
    byId('selectionDock').after(this.chat.root);
    this.bindings = bindReaderControls({
      port: this,
      desk: this.desk,
      jumpHistory: this.jumpHistory,
      search: this.search,
      card: this.card,
      capture: this.capture,
      research: this.research,
      isPdf: () => Boolean(this.pdf),
      pdfView: () => this.pdfView,
      zoom: () => this.zoom,
      setZoom: value => {
        this.zoom = value;
      },
      targetLanguage: () => this.translation.targetLanguage,
      defaultDocId: () => this.defaultDocId(),
      navigateNoHistory: (id, page, anchor, quote, target, range) =>
        this.navigate(id, page, anchor, quote, target, range, { skipHistory: true }),
      keepSourceReply,
      setReadingMode: mode => this.setReadingMode(mode),
      selectTab: tab => this.selectTab(tab),
      toggleSidebar: tab => this.toggleSidebar(tab),
      jumpInHistory: dir => this.jumpInHistory(dir),
      attachAbstractPdf: file => this.attachAbstractPdf(file),
      refreshNotebookHighlights: () => refreshNotebookHighlights(this)
    });
    const address = new URL(location.href);
    const params = address.searchParams;
    const id =
      params.get('doc') ||
      localStorage.getItem('reader.last-document') ||
      (await this.defaultDocId());
    await this.navigate(
      id,
      Number(params.get('page')) || undefined,
      params.get('anchor') || undefined,
      params.get('quote') || undefined,
      readTranslatedLocator(address),
      readSelectionRange(address),
      { restoreWithinPage: true }
    );
    keepSourceReply(address);
    if (discussionId(address)) {
      await this.openNotebookSource(address).catch(error => toast(message(error)));
    } else {
      this.research.syncFromHash(address.hash, true);
    }
    this.bindings.bindWindowEvents();
  }
  private async defaultDocId(): Promise<string> {
    const { docs } = await api('library.list', {});
    return docs.find(doc => doc.isSample)?.id ?? docs[0]?.id ?? '';
  }
  async refresh(): Promise<void> {
    const version = ++this.stateEpoch;
    const { doc, page } = this;
    const chapterId = doc.book?.sections[page - 1]?.chapterId;
    const markRevision = this.marks.revision;
    const [state, book, marks] = await Promise.all([
      api('state', {}),
      api('notebook.get', {
        docId: doc.id,
        title: doc.title,
        page,
        sourceUrl: sourceUrl(doc.id, page)
      }).then(
        value => ({ value, error: '' }),
        error => ({ value: undefined, error: message(error) })
      ),
      api('annotation.list', { docId: doc.id }).then(
        value => ({ items: value.annotations, error: '' }),
        error => ({ items: undefined, error: message(error) })
      )
    ]);
    if (
      version !== this.stateEpoch ||
      doc.id !== this.doc.id ||
      chapterId !== this.doc.book?.sections[this.page - 1]?.chapterId
    ) {
      return;
    }
    if (markRevision === this.marks.revision) {
      this.marks.accept(marks.items, marks.error);
    }
    const changed = notebookSnapshotChanged(
      this.notebook,
      this.notebookError,
      this.state.settings.vaultPath,
      state.settings.vaultPath,
      book
    );
    const previousTarget = this.state.settings.targetLanguage;
    const previousAiMode = this.state.settings.aiMode;
    this.state = state;
    this.translation.syncSettings(state.settings);
    this.notebookError = book.error;
    if (book.value) {
      this.notebook = book.value;
      this.state.notes = [
        ...book.value.notes,
        ...state.notes.filter(
          note =>
            note.docId !== doc.id ||
            Boolean(chapterId && doc.book?.sections[note.page - 1]?.chapterId !== chapterId)
        )
      ];
    }
    if (
      ((this.tab === 'notes' || this.tab === 'marks') && changed) ||
      (this.tab !== 'contents' && !byId('railBody').hasChildNodes())
    ) {
      this.repaintNotes();
    }
    this.card.refresh();
    this.chat.render();
    await this.translation.handleSettingsChanged(previousTarget, previousAiMode);
  }
  paperSelection = (source?: ChatSource) => this.chat.selected(source);
  documentMarks = () => this.marks.all();
  attachDiscussionPosition = (header: HTMLElement, signal: AbortSignal) =>
    this.desk.attachDiscussion(header, signal);
  openNotebookSource = (url: URL) => openNotebookSourceUrl(this, url);
  saveHighlight = (source: SourceRecord, quote: string, color?: AnnotationColor) =>
    this.marks.highlight(source, quote, color);
  paintMarks = () => this.markLayer.render(this.marks.onPage(this.page), this.view);
  discussionChanged = (docId: string) => void this.chat.reload(docId);
  exchangeDeleted = (thread: string, requestId: string) =>
    this.card.exchangeDeleted(thread, requestId);
  retranslateBlocks = (blockIds?: string[]) => this.translation.retranslateBlocks(blockIds);
  setReadingMode = (mode: ReadingMode) => applyReadingMode(this, mode);
  addDiscussionScreenshot = () => this.capture.beginCapture(true);
  discussionScreenshot = (source: ChatSource) => this.capture.discussionScreenshot(source);
  regionDiscussionClosed = (explicit: boolean) => this.capture.regionDiscussionClosed(explicit);
  openResearchWorkspace = (view?: ResearchViewId, ctx?: ResearchOpenContext) =>
    this.research.open(view, ctx);
  notifyDocumentMutated = (docId: string, deleted?: boolean) =>
    this.research.notifyDocumentMutated(docId, deleted);
  openPaperChat = () => this.chat.open();
  notebookHighlights() {
    if (this.desk.highlightDisplay !== 'inline') {
      return [];
    }
    const marks = this.marks.savedHighlights();
    const book = this.doc.book;
    const chapterId = book?.sections[this.page - 1]?.chapterId;
    return book ? marks.filter(m => book.sections[m.page - 1]?.chapterId === chapterId) : marks;
  }
  editNotebookHighlight(id: string, trigger: HTMLElement): void {
    this.marks.openInline(id, trigger, () => {
      this.showNotebook();
      const edit = byId('railBody').querySelector<HTMLElement>(
        '.notebook-highlight[data-annotation-id="' + CSS.escape(id) + '"] button:last-child'
      );
      (edit ?? byId('notesTab')).focus({ preventScroll: true });
    });
  }
  private refreshVaultNotebook(opening: boolean): void {
    if (opening && this.notebook?.path) {
      void this.refresh().catch(() => undefined);
    }
  }
  showNotebook(refresh = true): void {
    this.refreshVaultNotebook(refresh && (!this.desk.notebookOpen || this.tab !== 'notes'));
    this.tab = 'notes';
    this.desk.showNotebook();
    this.repaintNotes();
  }
  async resumeDiscussion({ source, thread }: DiscussionRef, replyId?: string): Promise<void> {
    const url = new URL(source.sourceUrl);
    const target = readTranslatedLocator(url);
    const range = readSelectionRange(url);
    const initial = this.readingPosition();
    await this.navigate(source.docId, source.page, source.anchor, source.original, target, range);
    if (this.doc.id !== source.docId || this.page !== source.page || !this.view) {
      return;
    }
    if (isScreenshotAnchor(source.anchor)) {
      if (!this.view.reopenRegion) {
        throw Error(
          label(
            'Open the original document to continue this discussion.',
            '请打开原文档继续讨论这张截图。'
          )
        );
      }
      await this.view.reopenRegion(source.anchor, hit =>
        this.card.openRegion(hit, 'ask', { source, thread }, replyId)
      );
      if (this.doc.id === source.docId && this.page === source.page) {
        this.capture.beforeCapture = initial;
      }
      return;
    }
    const block = this.view.blocks.find(entry => entry.id === source.anchor);
    const hit: SelectionHit = {
      id: source.anchor,
      page: source.page,
      side: source.side,
      label: source.label,
      text: source.selected,
      context: source.context,
      sourceQuote: source.original,
      sourceText: block?.text ?? source.original,
      sourceOffset: source.side === 'source' ? range?.start : undefined,
      translatedOffset: target?.offset,
      rect: this.view.sourceRect?.(source.anchor) ?? byId('paperScroll').getBoundingClientRect()
    };
    await this.card.open(hit, { source, thread }, replyId);
    this.view.locate(hit.id, source.original, target, range);
  }
  discardDocument(docId: string): void {
    discardNotebook(this, docId);
    this.research.notifyDocumentMutated(docId, true);
    if (this.doc.id === docId) {
      this.jumpHistory.clear();
      this.pins.clear();
      this.search.reset();
      this.leaveBookReading?.(false);
      this.leaveProgress?.(false);
      this.reference?.unmount();
      this.leaveBookReading = this.leaveProgress = undefined;
      this.notebook = this.notebookError = this.reference = undefined;
    }
  }
  showReadingSide(side: 'source' | 'translation'): void {
    const translationMode = this.desk.isNarrow ? 'translation' : 'bilingual';
    const mode = side === 'source' ? 'source' : translationMode;
    this.setReadingMode(mode);
    const modeButtons = {
      source: 'originalMode',
      translation: 'translationOnly',
      bilingual: 'parallel'
    };
    byId(modeButtons[mode]).focus({ preventScroll: true });
  }
  private syncHighlightPreference(): void {
    byId<HTMLSelectElement>('highlightDisplay').closest('label')!.hidden =
      this.tab !== 'notes' || this.marks.savedHighlights().length === 0;
  }
  repaintNotes(preserveReference = false): void {
    const body = byId('railBody');
    if (this.tab !== 'reference') {
      closeTagPopover();
      this.reference?.unmount();
      this.reference = undefined;
    }
    this.desk.setContents(this.tab === 'contents');
    const contents = syncSidebarChrome(this.tab, body);
    this.syncHighlightPreference();
    if (contents) {
      return;
    }
    if (this.tab === 'marks') {
      this.marks.attach(body, this);
    } else if (this.tab === 'notes') {
      notesPanel(this, body, this.desk.notebookOpen);
    } else {
      // INVARIANT: Keep an already-mounted Reference panel for the same document intact across page renders and repeat tab clicks so in-flight pickers are not destroyed.
      if (preserveReference && this.reference?.doc === this.doc && body.hasChildNodes()) {
        return;
      }
      this.reference?.unmount();
      body.replaceChildren();
      this.reference = { doc: this.doc, unmount: referencePanel(this, body) };
    }
  }
  openDocument(opened: OpenDocument): Promise<void> {
    const notice =
      formatIntakeToast(opened.intake) ||
      (opened.arxivFallback === 'html-to-pdf' ? researchText.arxivHtmlFallback() : '');
    if (notice) {
      toast(notice);
    }
    return this.navigate(opened.doc.id, opened.page, opened.anchor, '', undefined, undefined, {
      opened: opened.doc
    });
  }
  private prepareNavigate(
    id: string,
    page: number | undefined,
    anchor: string,
    target: TranslatedLocator | undefined,
    options?: NavigateOptions
  ): boolean {
    if (
      !options?.skipHistory &&
      this.view &&
      this.loadedId === id &&
      ((page ?? this.page) !== this.page ||
        Boolean(anchor) ||
        Boolean(options?.fromContents && byId('paperScroll').scrollTop > 4))
    ) {
      this.jumpHistory.push(this.readingPosition(false));
    }
    const readingLink = Boolean(anchor && !options?.fromContents && !outlineLocation(anchor));
    this.capture.clearForNavigate(
      readingLink || id !== this.loadedId || Boolean(options?.forceReload)
    );
    this.marks.closePageEditor();
    if (readingLink) {
      this.desk.dismissDrawer();
    }
    closeTagPopover();
    this.card.close();
    const translatedSource = needsTranslation(anchor, target);
    const revealTranslation = translatedSource && !this.parallel;
    if (revealTranslation) {
      this.setReadingMode('bilingual');
    } else if (readingLink && !translatedSource && this.desk.isNarrow) {
      this.setReadingMode('source');
    }
    return revealTranslation;
  }
  private resetSwitchedDocument(
    id: string,
    loaded: LoadedSource,
    changed: boolean,
    newNotebook: boolean,
    keepHistory?: boolean
  ): void {
    const { doc, pdf, number } = loaded;
    this.view?.dispose?.();
    this.view = undefined;
    const previous = this.pdf;
    this.pdf = pdf;
    if (previous && previous !== pdf) {
      void previous.destroy().catch(() => undefined);
    }
    this.doc = doc;
    this.loadedId = id;
    this.page = number;
    if (changed) {
      if (!keepHistory) {
        this.jumpHistory.clear();
      }
      this.pins.clear();
      const last = localStorage.getItem('reader.tab.' + doc.id);
      this.tab =
        Object.values(SIDEBAR_TABS).find(t => t === last) ?? (doc.book ? 'contents' : 'notes');
    }
    this.desk.setDocument(Boolean(pdf), Boolean(doc.book));
    this.contents.document(doc, number, pdf);
    if (newNotebook) {
      this.notebook = undefined;
      this.notebookError = undefined;
    }
    this.marks.switchDocument(id, doc.book);
    this.syncHighlightPreference();
    this.chat.document(doc, pdf);
    this.search.document(doc, pdf);
  }
  private async commitLoadedDocument(
    id: string,
    loaded: LoadedSource,
    changed: boolean,
    version: number,
    options?: NavigateOptions
  ): Promise<boolean> {
    const { doc, pdf, number } = loaded;
    const chapter = doc.book?.sections[number - 1]?.chapterId;
    const newNotebook = changed || chapter !== this.doc.book?.sections[this.page - 1]?.chapterId;
    if (newNotebook) {
      await leaveNotebook(this, id, chapter);
      if (version !== this.epoch) {
        if (changed && pdf && this.pdf !== pdf) {
          await pdf.destroy();
        }
        return false;
      }
    }
    this.leaveBookReading?.();
    this.leaveProgress?.();
    this.leaveBookReading = this.leaveProgress = undefined;
    if (!changed && !(doc.book && (number !== this.page || !this.view))) {
      return true;
    }
    this.resetSwitchedDocument(id, loaded, changed, newNotebook, options?.keepHistory);
    await this.refresh();
    return version === this.epoch;
  }
  async navigate(
    id: string,
    page?: number,
    anchor = '',
    quote = '',
    target?: TranslatedLocator,
    range?: SavedSelectionRange,
    options?: NavigateOptions
  ): Promise<void> {
    const revealTranslation = this.prepareNavigate(id, page, anchor, target, options);
    if (
      !options?.forceReload &&
      !revealTranslation &&
      this.view &&
      !this.navigating &&
      id === this.loadedId &&
      (page ?? this.page) === this.page
    ) {
      this.locateOnCurrentPage(page, anchor, quote, target, range, options?.opened);
      return;
    }
    const version = ++this.epoch;
    this.navigating = version;
    this.translation.abort();
    byId('loading').textContent = label('Opening document…', '正在打开文档…');
    byId('loading').hidden = false;
    try {
      const changed = Boolean(options?.forceReload) || id !== this.loadedId;
      const loaded = await loadDocumentSource(
        id,
        this.doc,
        this.pdf,
        changed,
        page,
        anchor,
        options,
        () => version === this.epoch
      );
      if (!loaded || !(await this.commitLoadedDocument(id, loaded, changed, version, options))) {
        return;
      }
      this.page = loaded.number;
      const resolvedAnchor = resolvePublisherAnchor(loaded.doc, anchor);
      await renderReaderPage(this, version, resolvedAnchor, quote, target, range);
      if (version === this.epoch) {
        this.trackPageProgress(
          id,
          page,
          loaded,
          changed,
          Boolean(resolvedAnchor || quote || target || range),
          options?.restoreWithinPage
        );
      }
    } catch (error) {
      if (version !== this.epoch) {
        return;
      }
      if (this.view) {
        byId('loading').hidden = true;
      } else {
        byId('loading').textContent = message(error);
      }
      throw error;
    } finally {
      if (this.navigating === version) {
        this.navigating = undefined;
      }
    }
  }
  private locateOnCurrentPage(
    page: number | undefined,
    anchor: string,
    quote: string,
    target?: TranslatedLocator,
    range?: SavedSelectionRange,
    opened?: DocumentInfo
  ): void {
    if (anchor) {
      locateAnchorInView(this, this.view!, anchor, quote, target, range);
    } else if (quote) {
      locateQuoteInView(this.view!, quote);
    } else if (this.doc.book && page && opened) {
      byId('paperScroll').scrollTop = 0;
    }
    rememberReadingUrl(this.doc.id, this.page, anchor, quote, target, range);
  }
  private trackPageProgress(
    id: string,
    page: number | undefined,
    loaded: LoadedSource,
    changed: boolean,
    hasTarget: boolean,
    restoreWithinPage?: boolean
  ): void {
    if (changed && this.doc.kind !== 'abstract') {
      void api('pages.index', { docId: id }).catch(() => undefined);
    }
    if (this.doc.book) {
      this.leaveBookReading = trackBookPlace(
        id,
        loaded.number,
        loaded.place?.page === loaded.number ? loaded.place : undefined
      );
    }
    this.leaveProgress = trackReadingProgress({
      docId: id,
      page: loaded.number,
      pageCount: this.pdf?.pages || this.doc.book?.sections.length || 1,
      restoreFraction: resolveScrollRestore(
        this.doc,
        page,
        loaded.number,
        hasTarget,
        restoreWithinPage
      )
    });
  }
  async attachAbstractPdf(file: File, rethrow = false): Promise<void> {
    if (this.attachingPdf) {
      return;
    }
    this.attachingPdf = true;
    try {
      await upgradeAbstractPdf(this, file, rethrow);
    } finally {
      this.attachingPdf = false;
    }
  }
  async importFiles(files: readonly File[], onProgress?: (text: string) => void): Promise<boolean> {
    const { imported, summary } = await importPdfFiles(files, onProgress);
    if (imported.length) {
      await this.navigate(imported.at(-1)!.id);
    }
    if (summary) {
      toast(summary);
    }
    return imported.length > 0;
  }
  readingPosition(includeChat = true): ReadingPosition {
    return captureReadingPosition(
      this.doc.id,
      this.page,
      this.desk.mode,
      this.capture.readingText,
      includeChat ? this.chat.readingPosition : undefined
    );
  }
  private async jumpInHistory(dir: 'back' | 'forward'): Promise<void> {
    const next = this.jumpHistory[dir](this.readingPosition(false));
    if (next) {
      await this.restoreReading(next);
    }
  }
  async restoreReading(initial: ReadingPosition): Promise<void> {
    if (initial.doc !== this.doc.id || initial.page !== this.page) {
      await this.navigate(initial.doc, initial.page, '', '', undefined, undefined, {
        skipHistory: true,
        keepHistory: true
      });
    }
    if (initial.doc !== this.doc.id || initial.page !== this.page) {
      return;
    }
    this.setReadingMode(initial.mode);
    this.capture.readingText = initial.text;
    this.capture.updatePageFormat();
    if (initial.historyTop !== undefined) {
      this.chat.restorePosition(initial.historyTop);
    }
    restoreReadingScroll(initial);
  }
  private selectTab(tab: SidebarTab, opening = false): void {
    this.refreshVaultNotebook(tab === 'notes' && (opening || this.tab !== 'notes'));
    this.tab = tab;
    localStorage.setItem('reader.tab.' + this.doc.id, tab);
    this.repaintNotes(true);
  }
  private toggleSidebar(tab: SidebarTab): void {
    if (this.desk.notebookOpen && this.tab === tab) {
      this.desk.showNotebook(false);
      return;
    }
    const switching = this.desk.notebookOpen;
    this.desk.showNotebook(true, tab === 'contents');
    this.selectTab(tab, !switching);
    if (switching) {
      byId(Object.entries(SIDEBAR_TABS).find(([, t]) => t === tab)![0]).focus({
        preventScroll: true
      });
    }
  }
}

const reader = new Reader();
void reader.start().catch(error => {
  const panel = byId('loading');
  panel.hidden = false;
  panel.replaceChildren(
    el('p', '', message(error)),
    button(openLibraryLabel(), () => libraryDialog(reader), 'text-btn')
  );
});
