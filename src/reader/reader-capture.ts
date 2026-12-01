import { readArticleRegion } from '../shared/article-region.js';
import type { ChatSource, DocumentInfo, RegionIntent, SelectionHit } from '../shared/types.js';
import type { AnnotationLayer } from './annotation-layer.js';
import type { AnnotationWorkspace } from './annotations-panel.js';
import type { DocSearch } from './doc-search.js';
import type { FigurePins } from './figure-pin.js';
import type { ReadingPosition } from './jump-history.js';
import type { PdfDocument, PdfPageView } from './pdf-view.js';
import type { ReadingDesk, ReadingMode } from './reading-desk.js';
import { copyRegionPng, saveRegionPng } from './region-png.js';
import type { SelectionCard } from './selection-card.js';
import { api, byId, message, readerLabel as label, toast, type ReaderPort } from './ui.js';

interface ReaderCaptureHost {
  readonly port: ReaderPort;
  readonly desk: ReadingDesk;
  readonly card: SelectionCard;
  readonly marks: AnnotationWorkspace;
  readonly markLayer: AnnotationLayer;
  readonly pins: FigurePins;
  readonly search: DocSearch;
  pdf(): PdfDocument | undefined;
  pdfView(): PdfPageView | undefined;
  setReadingMode(mode: ReadingMode): void;
  syncMenuActions(): void;
  readingPosition(): ReadingPosition;
  restoreReading(position: ReadingPosition): Promise<void>;
}

export class ReaderCapture {
  placingPin = false;
  capturing = false;
  readingText = false;
  beforeCapture?: ReadingPosition;
  private captureOrigin?: { suspended: boolean; returnTo?: ReadingPosition };

  constructor(private readonly host: ReaderCaptureHost) {}
  clearForNavigate(resetFormat: boolean): void {
    this.cancelCapture(false);
    this.beforeCapture = undefined;
    this.cancelPin();
    if (resetFormat) {
      this.readingText = false;
      this.updatePageFormat();
    }
  }
  finishPin(): void {
    this.placingPin = false;
    this.updatePageFormat();
  }
  toggleReadText(): void {
    this.cancelCapture(false);
    this.cancelPin();
    this.host.marks.closePageEditor();
    this.readingText = !this.readingText;
    this.updatePageFormat();
    this.host.card.revealIn(byId('original'));
  }
  togglePlacePin(): void {
    this.cancelCapture(false);
    if (this.placingPin) {
      this.cancelPin();
      return;
    }
    if (!this.host.pdfView()) {
      return;
    }
    this.host.card.close();
    this.host.marks.closePageEditor();
    this.host.desk.dismissDrawer();
    if (this.host.desk.visibleLanguage === 'translation') {
      this.host.setReadingMode('source');
    }
    this.readingText = false;
    this.placingPin = true;
    this.updatePageFormat();
    this.host.markLayer.place(true);
  }
  cancelPin(): void {
    if (!this.placingPin) {
      return;
    }
    this.placingPin = false;
    this.host.markLayer.place(false);
    this.updatePageFormat();
  }
  beginCapture(attach = false): void {
    if (this.capturing) {
      this.cancelCapture(true);
      return;
    }
    const view = this.host.port.view;
    if (!view?.beginRegion) {
      return;
    }
    const initial = this.host.readingPosition();
    const returnTo = this.beforeCapture;
    this.cancelPin();
    this.host.marks.closePageEditor();
    this.host.desk.dismissDrawer();
    const suspended = this.host.card.discussionVisible && this.host.card.inspectSource();
    if (!suspended) {
      this.host.card.close();
    }
    this.captureOrigin = { suspended, returnTo };
    if (this.host.pdfView() && this.host.desk.visibleLanguage === 'translation') {
      this.host.setReadingMode('source');
    }
    this.beforeCapture = initial;
    this.readingText = false;
    this.capturing = true;
    this.updatePageFormat();
    view.beginRegion(attach);
  }
  cancelCapture(restore: boolean): void {
    if (!this.capturing) {
      return;
    }
    const origin = this.captureOrigin;
    this.captureOrigin = undefined;
    this.capturing = false;
    this.host.port.view?.cancelRegion?.();
    if (restore) {
      this.regionDiscussionClosed(true);
    } else {
      this.beforeCapture = undefined;
    }
    this.updatePageFormat();
    if (restore && origin?.suspended) {
      this.beforeCapture = origin.returnTo;
      this.host.card.returnFromSource();
    } else if (restore) {
      byId('captureRegion').focus({ preventScroll: true });
    }
  }
  canContinueRegion(page: number, anchor: string): boolean {
    const ref = this.host.card.currentQuestion;
    return Boolean(
      ref &&
      (ref.source.page !== page ||
        (ref.source.anchor !== anchor && !ref.source.anchor.startsWith('article-' + anchor + '-')))
    );
  }
  async handleRegion(
    doc: DocumentInfo,
    hit: SelectionHit,
    intent: RegionIntent,
    isActive: () => boolean,
    onCaptured: (anchor: string, sourceAddress: URL) => void
  ): Promise<void> {
    if (!isActive()) {
      return;
    }
    if (intent === 'cancel') {
      this.cancelCapture(true);
      return;
    }
    const sourceAddress = new URL(location.href);
    this.capturing = false;
    this.updatePageFormat();
    if (intent === 'pin' || intent === 'copy' || intent === 'save') {
      this.captureOrigin = this.beforeCapture = undefined;
      if (intent === 'pin') {
        this.host.pins.pin({
          docId: doc.id,
          page: hit.page,
          anchor: hit.id,
          image: hit.image!,
          label: hit.label,
          isWeb: doc.kind === 'web'
        });
      } else if (intent === 'copy') {
        await copyRegionPng(hit.image!);
      } else {
        saveRegionPng(hit.image!, doc.title, hit.page);
      }
      return;
    }
    if (intent === 'continue' && this.captureOrigin?.returnTo) {
      this.beforeCapture = this.captureOrigin.returnTo;
    }
    this.captureOrigin = undefined;
    await this.host.card.openRegion(hit, intent);
    if (!isActive()) {
      return;
    }
    onCaptured(hit.id, sourceAddress);
  }
  async discussionScreenshot(source: ChatSource): Promise<string> {
    if (this.host.port.doc.id === source.docId) {
      if (readArticleRegion(source.anchor)) {
        const { image } = await api('article.capture.get', {
          docId: source.docId,
          page: source.page,
          anchor: source.anchor
        });
        return image;
      }
      const pdf = this.host.pdf();
      if (pdf) {
        return pdf.cropRegion(source.page, source.anchor);
      }
    }
    throw Error(
      label('Reopen this document to use its screenshot.', '请重新打开这份文档以使用原图。')
    );
  }
  regionDiscussionClosed(explicit: boolean): void {
    const initial = this.beforeCapture;
    this.beforeCapture = undefined;
    if (!explicit || !initial || initial.doc !== this.host.port.doc.id) {
      return;
    }
    void this.host.restoreReading(initial).catch(error => toast(message(error)));
  }
  updatePageFormat(): void {
    const { port, desk, search } = this.host;
    const view = this.host.pdfView();
    const parallel = desk.mode === 'bilingual';
    const available = Boolean(view?.canReadText && !parallel);
    const reading = available && this.readingText;
    byId('reader').dataset.pageFormat = reading ? 'text' : 'pdf';
    byId('reader').dataset.placingPin = String(this.placingPin);
    const pinAvailable = Boolean(view);
    const inlinePin = parallel && !this.placingPin;
    const pin = byId('placePin');
    const pinHost = byId(inlinePin ? 'pinHeading' : 'pageFormat');
    if (pin.parentElement !== pinHost) {
      pinHost.insertBefore(pin, inlinePin ? null : byId('readText'));
    }
    byId('pageFormat').hidden = !this.capturing && !available && (!pinAvailable || inlinePin);
    byId('readText').hidden = !available || this.capturing;
    pin.hidden = !pinAvailable || this.capturing;
    const capture = byId<HTMLButtonElement>('captureRegion');
    capture.hidden = !port.view?.beginRegion;
    capture.setAttribute('aria-pressed', String(this.capturing));
    const captureLabel = this.capturing
      ? label('Cancel screenshot', '取消截图')
      : label('Ask with a screenshot', '截图问 AI');
    capture.ariaLabel = captureLabel;
    capture.title = captureLabel + (this.capturing ? ' (Esc)' : ' (S)');
    capture.querySelector('.capture-label')!.textContent = this.capturing
      ? label('Cancel', '取消')
      : label('Capture', '截图');
    pin.textContent = this.placingPin
      ? label('Cancel placement', '取消放置')
      : reading || desk.visibleLanguage === 'translation'
        ? label('Pin on PDF', '在 PDF 原页标注')
        : label('Add page note', '添加页边笔记');
    pin.setAttribute('aria-pressed', String(this.placingPin));
    byId('readText').textContent = reading
      ? label('View PDF page', '查看 PDF 原页')
      : label('Read text', '读正文');
    byId('pageTextHint').textContent = this.capturing
      ? label(
          'Drag over the area, then choose Explain or Ask.',
          '拖框选中图或文字，再点「解释」或「提问」。'
        )
      : this.placingPin
        ? label(
            'Click the PDF, or use arrow keys and Enter.',
            '点击原页放置，或用方向键定位后按回车。'
          )
        : reading
          ? label('Figures and equations are in the PDF.', '图表和公式可在 PDF 原页查看。')
          : parallel
            ? ''
            : label('Select a passage to translate or highlight.', '划选原文可查看译文或高亮。');
    byId('zoomControl').hidden = reading || port.doc.kind === 'abstract';
    byId('pdfThemeControl').hidden = !this.host.pdf() || reading;
    view?.setTextView(reading);
    search.paintPage();
    this.host.syncMenuActions();
  }
}
