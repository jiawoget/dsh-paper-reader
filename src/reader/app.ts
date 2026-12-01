import type { AnnotationColor } from '../shared/annotations.js';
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
import { DEFAULT_TARGET_LANGUAGE } from '../shared/languages.js';
import { readArticleRegion } from '../shared/article-region.js';
import { savedBookPlace, trackBookPlace } from './book-position.js';
import {
  outlineAnchor,
  outlineLocation,
  ReaderContents,
  type ContentsDestination
} from './contents.js';
import { AnnotationWorkspace, readPagePoint } from './annotations.js';
import { AnnotationLayer } from './annotation-layer.js';
import {
  discardNotebook,
  insertNotebookPassage,
  leaveNotebook,
  refreshNotebookHighlights
} from './notebook-loader.js';
import {
  quoteLocator,
  readSelectionRange,
  readTranslatedLocator,
  writeSelectionRange,
  writeTranslatedLocator,
  type SavedSelectionRange,
  type TranslatedLocator
} from '../shared/source-link.js';
import { renderArticle } from './article-view.js';
import { attachPdfToAbstract, renderAbstractView } from './abstract-view.js';
import {
  openLibraryLabel,
  SIDEBAR_TABS,
  syncDocumentHeader,
  syncSidebarChrome,
  type SidebarTab
} from './reader-chrome.js';
import { formatIntakeToast } from './first-run.js';
import { installCitationPreviews } from './citation-preview.js';
import type { PdfDocument, PdfPageView } from './pdf-view.js';
import { loadPdfView } from './pdf-loader.js';
import { notesPanel, readingPackBar } from './notes-panel.js';
import { referencePanel } from './reference-panel.js';
import { broadcastDocTags, closeTagPopover } from './tag-picker.js';
import { settingsDialog } from './settings-dialog.js';
import { libraryDialog } from './library-dialog.js';
import { preserveLibraryFilterParams } from './library-url-state.js';
import { SelectionCard } from './selection-card.js';
import { PaperChat } from './paper-chat.js';
import { questionModelButton } from './question-model.js';
import { ReadingDesk, type ReadingMode } from './reading-desk.js';
import type { TranslationFocus } from './pdf/focus.js';
import { readRegion } from './pdf/region-geometry.js';
import { isScreenshotAnchor } from './selection-context.js';
import { discussionId } from './passage-links.js';
import type { DiscussionRef } from './discussion-drafts.js';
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
import { DocSearch } from './doc-search.js';
import { JumpHistory, type ReadingPosition } from './jump-history.js';
import type { ZoomSetting } from './pdf-controls.js';
import { importPdfFiles } from './pdf-import.js';
import { FigurePins } from './figure-pin.js';
import { trackReadingProgress } from './reading-progress.js';
import { researchText, type ResearchViewId } from './research/labels.js';
import { clearAbstractOnly } from './research/paper-intake.js';
import {
  locateQuoteInView,
  type InspectTarget,
  type ResearchOpenContext,
  type ReturnAnchor
} from './research/state.js';
import { ResearchWorkspace } from './research/workspace-shell.js';
import { bindReaderControls, type ReaderBindingsHandle } from './reader-bindings.js';
import { ReaderCapture } from './reader-capture.js';
import { ReaderTranslation } from './reader-translation.js';
import { mountToastHost } from './ui-kit/toast.js';

function needsTranslation(anchor: string, target?: TranslatedLocator): boolean {
  const side = readArticleRegion(anchor)?.side;
  return Boolean(target) || side === 'translation' || side === 'both';
}

class Reader implements ReaderPort {
  doc: DocumentInfo = {
    id: '',
    title: '',
    kind: 'pdf',
    defaultPage: 1
  };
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
  private pdf?: PdfDocument;
  private loadedId = '';
  private leaveBookReading?: (save?: boolean) => void;
  private leaveProgress?: (save?: boolean) => void;
  private readonly card = new SelectionCard(this);
  private readonly chat = new PaperChat(this);
  private readonly desk = new ReadingDesk();
  private readonly pins = new FigurePins(
    byId('reader').querySelector<HTMLElement>('.workspace')!,
    (docId, page, anchor) => this.navigate(docId, page, anchor)
  );
  private readonly contents = new ReaderContents(
    destination => this.openContentsEntry(destination),
    () => this.pdfView?.outlineTop() ?? 0,
    () => settingsDialog(this)
  );
  private readonly marks = new AnnotationWorkspace({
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
  private readonly markLayer = new AnnotationLayer(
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
  private epoch = 0;
  private navigating?: number;
  private stateEpoch = 0;
  private zoom: ZoomSetting = this.desk.zoom;
  private bindings?: ReaderBindingsHandle;
  private tab: SidebarTab = 'notes';
  private referenceDoc?: DocumentInfo;
  private get parallel(): boolean {
    return this.desk.mode === 'bilingual';
  }
  private get pdfView(): PdfPageView | undefined {
    return this.view && 'setTextView' in this.view ? (this.view as PdfPageView) : undefined;
  }
  get pageCount(): number {
    return this.pdf?.pages || this.doc.book?.sections.length || 0;
  }
  private readonly jumpHistory = new JumpHistory(() => this.bindings?.syncJumpControls());
  private readonly search = new DocSearch({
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
  private readonly translation = new ReaderTranslation({
    port: this,
    search: this.search,
    card: this.card,
    isPdf: () => Boolean(this.pdf),
    isBilingual: () => this.parallel,
    isNavigating: () => Boolean(this.navigating),
    epoch: () => this.epoch,
    pdfControls: () => this.bindings?.pdfControls,
    rerenderPage: () => this.render(++this.epoch)
  });
  private readonly capture = new ReaderCapture({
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
  private readonly research = new ResearchWorkspace({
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
    inspectFromWorkspace: (target, returnAnchor) => this.inspectFromWorkspace(target, returnAnchor),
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
    installCitationPreviews(() => this.pdf, {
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
      keepSourceReply: url => this.keepSourceReply(url),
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
    const page = Number(params.get('page')) || undefined;
    await this.navigate(
      id,
      page,
      params.get('anchor') || undefined,
      params.get('quote') || undefined,
      readTranslatedLocator(address),
      readSelectionRange(address),
      { restoreWithinPage: true }
    );
    this.keepSourceReply(address);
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
    const doc = this.doc;
    const page = this.page;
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
    const notebookChanged =
      this.notebookError !== book.error ||
      this.notebook?.revision !== book.value?.revision ||
      this.notebook?.desktopOpenAvailable !== book.value?.desktopOpenAvailable ||
      this.notebook?.path !== book.value?.path ||
      this.state.settings.vaultPath !== state.settings.vaultPath ||
      book.value?.notes.some(
        (note, index) => note.updatedAt !== this.notebook?.notes[index]?.updatedAt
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
      ((this.tab === 'notes' || this.tab === 'marks') && notebookChanged) ||
      (this.tab !== 'contents' && !byId('railBody').hasChildNodes())
    ) {
      this.repaintNotes();
    }
    this.card.refresh();
    this.chat.render();
    await this.translation.handleSettingsChanged(previousTarget, previousAiMode);
  }
  paperSelection(source?: ChatSource): void {
    this.chat.selected(source);
  }
  documentMarks() {
    return this.marks.all();
  }
  notebookHighlights() {
    if (this.desk.highlightDisplay !== 'inline') {
      return [];
    }
    const marks = this.marks.savedHighlights();
    const book = this.doc.book;
    const chapterId = book?.sections[this.page - 1]?.chapterId;
    return book
      ? marks.filter(mark => book.sections[mark.page - 1]?.chapterId === chapterId)
      : marks;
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
  attachDiscussionPosition(header: HTMLElement, signal: AbortSignal): void {
    this.desk.attachDiscussion(header, signal);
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
  private async openContentsEntry(destination: ContentsDestination): Promise<boolean> {
    const id = this.doc.id;
    const page = destination.page;
    const wasDrawer = this.desk.isNarrow && this.desk.notebookOpen;
    const isPdf = Boolean(this.pdf);
    const anchor = isPdf
      ? outlineAnchor(destination.top, destination.title)
      : (destination.anchor ?? '');
    await this.navigate(id, page, anchor, '', undefined, undefined, { fromContents: true });
    if (this.doc.id !== id || this.page !== page || !this.view) {
      return false;
    }
    if (wasDrawer) {
      this.desk.dismissDrawer();
    }
    if (isPdf) {
      this.pdfView?.goToOutline(destination.top ?? 0, destination.title);
    } else if (destination.anchor) {
      const area = byId('paperScroll');
      const pane = byId(this.desk.visibleLanguage === 'original' ? 'original' : 'translated');
      const row = pane.querySelector<HTMLElement>(
        '[data-anchor="' + CSS.escape(destination.anchor) + '"]'
      );
      if (row) {
        area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - 16;
      }
    } else {
      byId('paperScroll').scrollTop = 0;
    }
    if (wasDrawer) {
      byId('paperScroll').focus({ preventScroll: true });
    }
    return true;
  }
  async openNotebookSource(url: URL): Promise<void> {
    const query = url.searchParams;
    const doc = query.get('doc')!;
    const page = Number(query.get('page'));
    const exchange = discussionId(url);
    if (exchange) {
      if (this.doc.id !== doc || !this.view) {
        await this.navigate(doc);
      }
      if (this.doc.id !== doc) {
        return;
      }
      this.card.close();
      this.desk.dismissDrawer();
      await this.chat.revealExchange(exchange);
      const local = new URL(sourceUrl(doc, this.page));
      local.searchParams.set('discussion', exchange);
      history.replaceState(null, '', local);
      return;
    }
    const anchor = query.get('anchor') ?? '';
    const quote = query.get('quote') ?? '';
    const target = readTranslatedLocator(url);
    const range = readSelectionRange(url);
    if (
      this.view &&
      !this.navigating &&
      this.doc.id === doc &&
      this.page === page &&
      this.card.inspectSource()
    ) {
      this.jumpHistory.push(this.readingPosition(false));
      this.desk.showNotebook(false);
      if (needsTranslation(anchor, target)) {
        this.setReadingMode('bilingual');
      } else if (this.desk.isNarrow) {
        this.setReadingMode('source');
      }
      if (readRegion(anchor)) {
        this.capture.readingText = false;
        this.capture.updatePageFormat();
      }
      this.locateAnchor(this.view, anchor, quote, target, range);
      this.remember(anchor, quote, target, range);
      this.keepSourceReply(url);
      byId('paperScroll').focus({ preventScroll: true });
      return;
    }
    const reading = this.readingPosition();
    const previousReturn = this.capture.beforeCapture;
    const question =
      this.card.discussionVisible && doc === this.doc.id ? this.card.currentQuestion : undefined;
    const place = question && this.card.discussionPosition();
    await this.navigate(doc, page, anchor, quote, target, range);
    this.keepSourceReply(url);
    if (question && place && this.doc.id === doc && this.page === page) {
      this.card.offerReturn(async () => {
        await this.resumeDiscussion(question);
        if (this.doc.id !== reading.doc || this.page !== reading.page) {
          return;
        }
        await this.restoreReading(reading);
        this.capture.beforeCapture = previousReturn;
        place();
      });
      byId('paperScroll').focus({ preventScroll: true });
    }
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
      this.leaveBookReading = undefined;
      this.leaveProgress = undefined;
      this.notebook = undefined;
      this.notebookError = undefined;
      this.referenceDoc = undefined;
    }
  }
  saveHighlight(source: SourceRecord, quote: string, color?: AnnotationColor): Promise<void> {
    return this.marks.highlight(source, quote, color);
  }
  private paintMarks(): void {
    this.markLayer.render(this.marks.onPage(this.page), this.view);
  }
  private locateAnchor(
    view: PageView,
    anchor: string,
    quote: string,
    target?: TranslatedLocator,
    range?: SavedSelectionRange
  ): void {
    const destination = outlineLocation(anchor);
    if (destination && this.pdfView) {
      this.pdfView.goToOutline(destination.top, destination.title);
      this.contents.remember({ page: this.page, ...destination });
      return;
    }
    const point = readPagePoint(anchor);
    if (point) {
      const pin = this.marks.pinAt(this.page, anchor);
      if (!(pin && this.markLayer.locate(pin)) && !this.markLayer.locatePoint(point)) {
        toast(
          label(
            'The page is open. The saved position could not be shown.',
            '页面已打开，但未能定位到保存的位置。'
          )
        );
      }
    } else if (!view.locate(anchor, quote, target, range)) {
      toast(
        label('This source is unavailable on the saved page.', '在保存的页面中找不到这段出处。')
      );
    }
  }
  showReadingSide(side: 'source' | 'translation'): void {
    const mode = side === 'source' ? 'source' : 'bilingual';
    this.setReadingMode(mode);
    byId(mode === 'source' ? 'originalMode' : 'parallel').focus({ preventScroll: true });
  }
  discussionChanged(docId: string): void {
    void this.chat.reload(docId);
  }
  exchangeDeleted(thread: string, requestId: string): void {
    this.card.exchangeDeleted(thread, requestId);
  }
  private syncHighlightPreference(): void {
    byId<HTMLSelectElement>('highlightDisplay').closest('label')!.hidden =
      this.tab !== 'notes' || this.marks.savedHighlights().length === 0;
  }
  repaintNotes(preserveReference = false): void {
    const body = byId('railBody');
    if (this.tab !== 'reference') {
      closeTagPopover();
      this.referenceDoc = undefined;
    }
    this.desk.setContents(this.tab === 'contents');
    const contents = syncSidebarChrome(this.tab, body);
    this.syncHighlightPreference();
    if (contents) {
      return;
    }
    if (this.tab === 'marks') {
      this.marks.attach(body, readingPackBar(this, 'marks'));
    } else if (this.tab === 'notes') {
      notesPanel(this, body, this.desk.notebookOpen);
    } else {
      // INVARIANT: Keep an already-mounted Reference panel for the same document intact across page renders and repeat tab clicks so in-flight pickers are not destroyed.
      if (preserveReference && this.referenceDoc === this.doc && body.hasChildNodes()) {
        return;
      }
      body.replaceChildren();
      this.referenceDoc = this.doc;
      referencePanel(this, body);
    }
  }
  private keepSourceReply(source: URL): void {
    const reply = discussionId(source, 'reply');
    const current = new URL(location.href);
    if (
      reply &&
      ['doc', 'page', 'anchor'].every(
        key => current.searchParams.get(key) === source.searchParams.get(key)
      )
    ) {
      current.searchParams.set('reply', reply);
      history.replaceState(null, '', current);
    }
  }
  private remember(
    anchor = '',
    quote = '',
    target?: TranslatedLocator,
    range?: SavedSelectionRange
  ): void {
    const url = preserveLibraryFilterParams(new URL(sourceUrl(this.doc.id, this.page, anchor)));
    if (quote) {
      url.searchParams.set('quote', quoteLocator(quote));
    }
    writeTranslatedLocator(url, target);
    writeSelectionRange(url, range);
    history.replaceState(null, '', url);
    localStorage.setItem('reader.last-document', this.doc.id);
    localStorage.setItem('reader.page.' + this.doc.id, String(this.page));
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
  async navigate(
    id: string,
    page?: number,
    anchor = '',
    quote = '',
    target?: TranslatedLocator,
    range?: SavedSelectionRange,
    options?: {
      opened?: DocumentInfo;
      restoreWithinPage?: boolean;
      fromContents?: boolean;
      skipHistory?: boolean;
      keepHistory?: boolean;
      forceReload?: boolean;
    }
  ): Promise<void> {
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
    if (
      !options?.forceReload &&
      !revealTranslation &&
      this.view &&
      !this.navigating &&
      id === this.loadedId &&
      (page ?? this.page) === this.page
    ) {
      if (anchor) {
        this.locateAnchor(this.view, anchor, quote, target, range);
      } else if (quote) {
        locateQuoteInView(this.view, quote);
      } else if (this.doc.book && page && options?.opened) {
        byId('paperScroll').scrollTop = 0;
      }
      this.remember(anchor, quote, target, range);
      return;
    }
    const version = ++this.epoch;
    this.navigating = version;
    this.translation.abort();
    byId('loading').textContent = label('Opening document…', '正在打开文档…');
    byId('loading').hidden = false;
    try {
      const changed = Boolean(options?.forceReload) || id !== this.loadedId;
      const opened = options?.opened;
      let doc =
        opened && (opened.book?.sections.length || opened.paragraphs || opened.kind === 'pdf')
          ? opened
          : changed
            ? (await api('library.get', { id })).doc
            : this.doc;
      if (version !== this.epoch) {
        return;
      }
      const place =
        doc.book && !anchor && (!page || options?.restoreWithinPage)
          ? await savedBookPlace(id)
          : undefined;
      if (version !== this.epoch) {
        return;
      }
      let pdf = changed ? undefined : this.pdf;
      if (changed && doc.kind === 'pdf') {
        const [res, { openPdf }] = await Promise.all([
          fetch('../pdf?id=' + encodeURIComponent(doc.id), {
            credentials: 'same-origin'
          }),
          loadPdfView()
        ]);
        if (!res.ok) {
          throw new Error(
            label(
              'Could not open this PDF (HTTP ' + res.status + ').',
              '无法打开此 PDF（HTTP ' + res.status + '）。'
            )
          );
        }
        pdf = await openPdf(new Uint8Array(await res.arrayBuffer()));
        if (version !== this.epoch) {
          await pdf.destroy();
          return;
        }
        localStorage.setItem('reader.pdf-pages.' + id, String(pdf.pages));
      }
      const wanted =
        page ||
        place?.page ||
        doc.meta?.lastPage ||
        Number(localStorage.getItem('reader.page.' + id)) ||
        doc.defaultPage ||
        1;
      const number = Math.min(
        doc.book?.sections.length || pdf?.pages || 1,
        Math.max(1, Number.isFinite(wanted) ? Math.floor(wanted) : 1)
      );
      if (doc.book && doc.sectionPage !== number) {
        doc = (await api('book.section', { docId: id, page: number })).doc;
        if (version !== this.epoch) {
          return;
        }
      }
      const chapter = doc.book?.sections[number - 1]?.chapterId;
      if (changed || chapter !== this.doc.book?.sections[this.page - 1]?.chapterId) {
        await leaveNotebook(this, id, chapter);
        if (version !== this.epoch) {
          if (changed && pdf && this.pdf !== pdf) {
            await pdf.destroy();
          }
          return;
        }
      }
      this.leaveBookReading?.();
      this.leaveBookReading = undefined;
      this.leaveProgress?.();
      this.leaveProgress = undefined;
      if (changed || (doc.book && (number !== this.page || !this.view))) {
        const newNotebook =
          changed || chapter !== this.doc.book?.sections[this.page - 1]?.chapterId;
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
          if (!options?.keepHistory) {
            this.jumpHistory.clear();
          }
          this.pins.clear();
          const last = localStorage.getItem('reader.tab.' + doc.id);
          this.tab =
            Object.values(SIDEBAR_TABS).find(tab => tab === last) ??
            (doc.book ? 'contents' : 'notes');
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
        await this.refresh();
        if (version !== this.epoch) {
          return;
        }
      }
      this.page = number;
      if (doc.book && anchor.startsWith('publisher:')) {
        const fragment = anchor.slice('publisher:'.length);
        anchor =
          Object.entries(doc.articleLayout || {}).find(([, block]) =>
            block.ids?.includes(fragment)
          )?.[0] ?? '';
      }
      await this.render(version, anchor, quote, target, range);
      if (version === this.epoch) {
        if (changed && this.doc.kind !== 'abstract') {
          void api('pages.index', { docId: id }).catch(() => undefined);
        }
        if (this.doc.book) {
          this.leaveBookReading = trackBookPlace(
            id,
            number,
            place?.page === number ? place : undefined
          );
        }
        const savedScroll =
          !anchor &&
          !quote &&
          !target &&
          !range &&
          !this.doc.book &&
          (this.doc.meta?.scrollFraction ?? 0) > 0 &&
          (this.doc.kind === 'web' ||
            !page ||
            (options?.restoreWithinPage && this.doc.meta?.lastPage === number))
            ? this.doc.meta?.scrollFraction
            : undefined;
        this.leaveProgress = trackReadingProgress({
          docId: id,
          page: number,
          pageCount: this.pdf?.pages || this.doc.book?.sections.length || 1,
          restoreFraction: savedScroll
        });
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
  private async render(
    version: number,
    anchor = '',
    quote = '',
    target?: TranslatedLocator,
    range?: SavedSelectionRange
  ): Promise<void> {
    const doc = this.doc;
    const page = this.page;
    this.translation.abort();
    this.card.close();
    this.view?.dispose?.();
    this.view = undefined;
    const pdf = this.pdf;
    const targetLanguage = this.translation.targetLanguage;
    const initial = pdf
      ? undefined
      : await api('translation.get', { docId: doc.id, page, targetLanguage });
    const translations = initial?.translations ?? {};
    if (version !== this.epoch) {
      return;
    }
    syncDocumentHeader(doc, page, pdf?.pages);
    this.bindings?.firstRun.sync(doc);
    const sourceEl = byId('original');
    const translationEl = byId('translated');
    const focusKey = 'reader.focus.' + doc.id + '.' + page;
    this.bindings?.pdfControls.syncDocument(Boolean(pdf));
    this.bindings?.pdfControls.syncTargetLanguage(targetLanguage);
    this.translation.syncProvenance(
      initial && Object.keys(translations).length ? 'cache' : undefined,
      initial
    );
    const opening = new AbortController();
    let interacted = false;
    let capturedAnchor = '';
    const markInteraction = () => {
      interacted = true;
    };
    const onSelect = (selection: SelectionHit) => {
      if (version !== this.epoch) {
        return;
      }
      if (selection.previewClick && this.card.hasOpenTool) {
        return;
      }
      if (!opening.signal.aborted) {
        markInteraction();
      }
      void this.card.open(selection).catch(error => toast(message(error)));
      if (!this.parallel && this.pdfView) {
        void this.translation.translatePdf(this.pdfView, doc, page);
      }
    };
    const onMounted = (view: PdfPageView) => {
      if (version !== this.epoch) {
        return;
      }
      this.view = view;
      this.paintMarks();
      this.search.syncPage();
      const events = { signal: opening.signal };
      for (const event of ['pointerdown', 'keydown', 'wheel']) {
        byId('reader').addEventListener(event, markInteraction, events);
      }
      document.addEventListener(
        'selectionchange',
        () => {
          const node = document.getSelection()?.focusNode;
          if (node && (sourceEl.contains(node) || translationEl.contains(node))) {
            markInteraction();
          }
        },
        events
      );
      if (this.desk.focus !== options.focusMode) {
        view.setFocusMode(this.desk.focus);
      }
      if (this.zoom !== options.zoom) {
        view.setZoom(this.zoom);
      }
      this.capture.updatePageFormat();
      this.translation.syncRetranslate();
      if (this.parallel) {
        void this.translation.translatePdf(view, doc, page);
      }
    };
    const options = {
      doc,
      page,
      sourceEl,
      translationEl,
      translations,
      targetLanguage,
      targetLanguageLabel: this.translation.targetLanguageLabel,
      onSelect,
      onMounted,
      onLink: (dest: { page: number; top?: number }) => {
        void this.openContentsEntry({ ...dest, title: '' }).catch(error => toast(message(error)));
      },
      onNavigateAnchor: (anchorId: string) => this.navigate(doc.id, page, anchorId),
      onBookSection: (number: number, fragment?: string) =>
        this.navigate(doc.id, number, fragment ? 'publisher:' + fragment : ''),
      onAmbiguousQuote: () =>
        toast(
          label(
            'This quote occurs more than once. Showing its paragraph.',
            '这段引文在段内出现多次，已定位到段落。'
          )
        ),
      canContinueRegion: (anchorId: string) => this.capture.canContinueRegion(page, anchorId),
      onRegion: (hit: SelectionHit, intent: Parameters<ReaderCapture['handleRegion']>[2]) =>
        this.capture.handleRegion(
          doc,
          hit,
          intent,
          () => version === this.epoch,
          (hitId, sourceAddress) => {
            capturedAnchor = hitId;
            this.remember(hitId);
            if (intent === 'reopen') {
              this.keepSourceReply(sourceAddress);
            }
          }
        ),
      onTranslationState: () => {
        if (version === this.epoch) {
          this.card.refresh();
        }
      },
      zoom: this.zoom,
      translationVisible: this.parallel,
      minReadableFontSize: 12,
      focusMode: this.desk.focus,
      focusId: localStorage.getItem(focusKey) || undefined,
      onFocus: (
        id: string,
        focusLabel: string,
        effective?: TranslationFocus,
        degraded?: boolean
      ) => {
        if (version !== this.epoch) {
          return;
        }
        if (id) {
          localStorage.setItem(focusKey, id);
        }
        const eff = effective ?? this.desk.focus;
        this.desk.setEffectiveFocus(eff);
        this.bindings?.pdfControls.syncFocus(eff, focusLabel, Boolean(degraded), this.desk.focus);
      }
    };
    let view: PageView;
    try {
      view = pdf
        ? await pdf.render(options)
        : doc.kind === 'abstract'
          ? renderAbstractView({
              doc,
              sourceEl,
              translationEl,
              translations,
              targetLanguage,
              onSelect,
              onAttach: file => this.attachAbstractPdf(file, true)
            })
          : renderArticle({ ...options, zoom: this.zoom === 'fit-page' ? 1 : this.zoom });
    } catch (error) {
      if (version !== this.epoch) {
        return;
      }
      this.card.close();
      this.view = undefined;
      throw error;
    } finally {
      opening.abort();
    }
    if (version !== this.epoch) {
      view.dispose?.();
      return;
    }
    this.view = view;
    this.contents.document(doc, page, pdf);
    this.capture.updatePageFormat();
    this.paintMarks();
    this.translation.syncRetranslate();
    byId('loading').hidden = true;
    this.repaintNotes(true);
    this.search.syncPage();
    if (interacted) {
      this.remember(capturedAnchor);
      this.translation.syncArticle();
      return;
    }
    byId('paperScroll').scrollTop = 0;
    this.remember(anchor, quote, target, range);
    if (anchor) {
      this.locateAnchor(view, anchor, quote, target, range);
    } else if (quote) {
      locateQuoteInView(view, quote);
    }
    this.translation.syncArticle();
  }
  retranslateBlocks(blockIds?: string[]): Promise<void> {
    return this.translation.retranslateBlocks(blockIds);
  }
  private async attachAbstractPdf(file: File, rethrow = false): Promise<void> {
    if (this.attachingPdf) {
      return;
    }
    const targetId = this.doc.id;
    const version = this.epoch;
    const active = () => this.doc.id === targetId && this.epoch === version;
    this.attachingPdf = true;
    try {
      const { doc } = await attachPdfToAbstract(targetId, file);
      if (active()) {
        await this.handleAttachedPdf(doc);
      } else {
        toast(label('PDF attached and indexed.', '已附加 PDF 并建立全文索引。'));
      }
    } catch (error) {
      if (rethrow) {
        throw error;
      }
      if (active()) {
        toast(message(error));
      }
    } finally {
      this.attachingPdf = false;
    }
  }
  private async handleAttachedPdf(upgraded: DocumentInfo): Promise<void> {
    clearAbstractOnly(upgraded.id);
    this.research.notifyDocumentMutated(upgraded.id, false);
    await this.navigate(upgraded.id, 1, '', '', undefined, undefined, {
      opened: upgraded,
      forceReload: true,
      skipHistory: true
    });
    toast(label('PDF attached and indexed.', '已附加 PDF 并建立全文索引。'), {
      label: label('Re-extract matrix cells', '重抽该篇矩阵列'),
      run: () =>
        window.dispatchEvent(
          new CustomEvent('paper-reader:reextract-matrix', { detail: { docId: upgraded.id } })
        )
    });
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
  private setReadingMode(mode: ReadingMode): void {
    if (mode === this.desk.mode) {
      return;
    }
    this.capture.cancelCapture(false);
    this.capture.cancelPin();
    this.marks.closePageEditor();
    const paper = byId('paperScroll');
    const visiblePane = () =>
      byId(this.desk.visibleLanguage === 'translation' ? 'translated' : 'original');
    const offset = paper.scrollTop / Math.max(1, visiblePane().scrollHeight);
    const format = byId('reader').dataset.pageFormat;
    this.desk.setMode(mode);
    this.capture.updatePageFormat();
    if (this.pdfView) {
      const view = this.pdfView;
      if (mode === 'bilingual') {
        view.setFocusMode(this.desk.focus);
      }
      view.setZoom(this.zoom);
      if (mode === 'bilingual') {
        void this.translation.translatePdf(view, this.doc, this.page);
      }
    } else if (mode === 'bilingual') {
      this.translation.syncArticle();
    } else {
      this.translation.abort();
    }
    if (format === byId('reader').dataset.pageFormat) {
      paper.scrollTop = offset * visiblePane().scrollHeight;
    }
    this.search.paintPage();
    this.card.revealIn(visiblePane());
  }
  addDiscussionScreenshot(): void {
    this.capture.beginCapture(true);
  }
  discussionScreenshot(source: ChatSource): Promise<string> {
    return this.capture.discussionScreenshot(source);
  }
  private readingPosition(includeChat = true): ReadingPosition {
    const paper = byId('paperScroll');
    const translation = byId('translated');
    return {
      doc: this.doc.id,
      page: this.page,
      mode: this.desk.mode,
      text: this.capture.readingText,
      top: paper.scrollTop,
      left: paper.scrollLeft,
      translationTop: translation.scrollTop,
      translationLeft: translation.scrollLeft,
      ...(includeChat && { historyTop: this.chat.readingPosition })
    };
  }
  private async jumpInHistory(dir: 'back' | 'forward'): Promise<void> {
    const next = this.jumpHistory[dir](this.readingPosition(false));
    if (next) {
      await this.restoreReading(next);
    }
  }
  regionDiscussionClosed(explicit: boolean): void {
    this.capture.regionDiscussionClosed(explicit);
  }
  openResearchWorkspace(view?: ResearchViewId, ctx?: ResearchOpenContext): void {
    this.research.open(view, ctx);
  }
  notifyDocumentMutated(docId: string, deleted?: boolean): void {
    this.research.notifyDocumentMutated(docId, deleted);
  }
  openPaperChat(): void {
    this.chat.open();
  }
  private async inspectFromWorkspace(
    target: InspectTarget,
    returnAnchor?: ReturnAnchor
  ): Promise<void> {
    const origin = returnAnchor ?? this.readingPosition(false);
    this.desk.dismissDrawer();
    await this.navigate(
      target.docId,
      target.page,
      target.anchor ?? '',
      target.quote ?? '',
      undefined,
      undefined,
      {
        keepHistory: true,
        skipHistory: true
      }
    );
    if (this.doc.id === target.docId && target.openNotes) {
      await this.refresh();
      this.showNotebook(false);
    }
    if (this.doc.id === target.docId && target.openChat) {
      this.chat.open();
    }
    if (this.doc.id === target.docId && (origin.doc !== this.doc.id || origin.page !== this.page)) {
      this.jumpHistory.push(origin);
    }
  }
  private async restoreReading(initial: ReadingPosition): Promise<void> {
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
    byId('paperScroll').scrollTo({ top: initial.top, left: initial.left, behavior: 'instant' });
    byId('translated').scrollTo({
      top: initial.translationTop,
      left: initial.translationLeft,
      behavior: 'instant'
    });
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
