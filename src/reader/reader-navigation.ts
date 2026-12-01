import { readArticleRegion } from '../shared/article-region.js';
import type { BookPlace } from '../shared/book-place.js';
import {
  quoteLocator,
  readSelectionRange,
  readTranslatedLocator,
  writeSelectionRange,
  writeTranslatedLocator,
  type SavedSelectionRange,
  type TranslatedLocator
} from '../shared/source-link.js';
import type { DocumentInfo, PageView } from '../shared/types.js';
import type { AnnotationLayer } from './annotation-layer.js';
import { readPagePoint, type AnnotationWorkspace } from './annotations-panel.js';
import { savedBookPlace } from './book-position.js';
import { outlineLocation, type ReaderContents } from './contents.js';
import type { JumpHistory, ReadingPosition } from './jump-history.js';
import { preserveLibraryFilterParams } from './library-url-state.js';
import type { PaperChat } from './paper-chat.js';
import { discussionId } from './passage-links.js';
import { loadPdfView } from './pdf-loader.js';
import type { PdfDocument, PdfPageView } from './pdf-view.js';
import { readRegion } from './pdf/region-geometry.js';
import type { ReaderCapture } from './reader-capture.js';
import type { ReadingDesk, ReadingMode } from './reading-desk.js';
import type { InspectTarget, ReturnAnchor } from './research/state.js';
import type { SelectionCard } from './selection-card.js';
import { api, byId, readerLabel as label, sourceUrl, toast, type ReaderPort } from './ui.js';

export interface NavigateOptions {
  opened?: DocumentInfo;
  restoreWithinPage?: boolean;
  fromContents?: boolean;
  skipHistory?: boolean;
  keepHistory?: boolean;
  forceReload?: boolean;
}

export interface NavigationHost extends ReaderPort {
  readonly pdf?: PdfDocument;
  readonly pdfView?: PdfPageView;
  readonly navigating?: number;
  readonly desk: ReadingDesk;
  readonly card: SelectionCard;
  readonly chat: PaperChat;
  readonly contents: ReaderContents;
  readonly marks: AnnotationWorkspace;
  readonly markLayer: AnnotationLayer;
  readonly jumpHistory: JumpHistory;
  readonly capture: ReaderCapture;
  navigate(
    id: string,
    page?: number,
    anchor?: string,
    quote?: string,
    target?: TranslatedLocator,
    range?: SavedSelectionRange,
    options?: NavigateOptions
  ): Promise<void>;
  showNotebook(refresh?: boolean): void;
  setReadingMode(mode: ReadingMode): void;
  readingPosition(includeChat?: boolean): ReadingPosition;
  restoreReading(pos: ReadingPosition): Promise<void>;
}

export interface LoadedSource {
  doc: DocumentInfo;
  pdf?: PdfDocument;
  place?: BookPlace;
  number: number;
}

export const needsTranslation = (anchor: string, target?: TranslatedLocator): boolean => {
  const side = readArticleRegion(anchor)?.side;
  return Boolean(target) || side === 'translation' || side === 'both';
};

export function keepSourceReply(source: URL): void {
  const reply = discussionId(source, 'reply');
  const cur = new URL(location.href);
  if (
    reply &&
    ['doc', 'page', 'anchor'].every(k => cur.searchParams.get(k) === source.searchParams.get(k))
  ) {
    cur.searchParams.set('reply', reply);
    history.replaceState(null, '', cur);
  }
}

export function rememberReadingUrl(
  docId: string,
  page: number,
  anchor = '',
  quote = '',
  target?: TranslatedLocator,
  range?: SavedSelectionRange
): void {
  const url = preserveLibraryFilterParams(new URL(sourceUrl(docId, page, anchor)));
  if (quote) {
    url.searchParams.set('quote', quoteLocator(quote));
  }
  writeTranslatedLocator(url, target);
  writeSelectionRange(url, range);
  history.replaceState(null, '', url);
  localStorage.setItem('reader.last-document', docId);
  localStorage.setItem('reader.page.' + docId, String(page));
}

async function fetchPdfDocument(id: string): Promise<PdfDocument> {
  const [res, { openPdf }] = await Promise.all([
    fetch('../pdf?id=' + encodeURIComponent(id), { credentials: 'same-origin' }),
    loadPdfView()
  ]);
  if (!res.ok) {
    throw new Error(
      label(
        `Could not open this PDF (HTTP ${res.status}).`,
        `无法打开此 PDF（HTTP ${res.status}）。`
      )
    );
  }
  const pdf = await openPdf(new Uint8Array(await res.arrayBuffer()));
  localStorage.setItem('reader.pdf-pages.' + id, String(pdf.pages));
  return pdf;
}

async function resolveInitialDoc(
  id: string,
  currentDoc: DocumentInfo,
  changed: boolean,
  opened?: DocumentInfo
): Promise<DocumentInfo> {
  if (opened && (opened.book?.sections.length || opened.paragraphs || opened.kind === 'pdf')) {
    return opened;
  }
  return changed ? (await api('library.get', { id })).doc : currentDoc;
}

export async function loadDocumentSource(
  id: string,
  currentDoc: DocumentInfo,
  currentPdf: PdfDocument | undefined,
  changed: boolean,
  page: number | undefined,
  anchor: string,
  options: NavigateOptions | undefined,
  isActive: () => boolean
): Promise<LoadedSource | undefined> {
  let doc = await resolveInitialDoc(id, currentDoc, changed, options?.opened);
  if (!isActive()) {
    return undefined;
  }
  const place =
    doc.book && !anchor && (!page || options?.restoreWithinPage)
      ? await savedBookPlace(id)
      : undefined;
  if (!isActive()) {
    return undefined;
  }
  let pdf = changed ? undefined : currentPdf;
  if (changed && doc.kind === 'pdf') {
    pdf = await fetchPdfDocument(doc.id);
    if (!isActive()) {
      await pdf.destroy();
      return undefined;
    }
  }
  const wanted =
    page ||
    place?.page ||
    doc.meta?.lastPage ||
    Number(localStorage.getItem('reader.page.' + id)) ||
    doc.defaultPage ||
    1;
  const maxPage = doc.book?.sections.length || pdf?.pages || 1;
  const number = Math.min(maxPage, Math.max(1, Number.isFinite(wanted) ? Math.floor(wanted) : 1));
  if (doc.book && doc.sectionPage !== number) {
    doc = (await api('book.section', { docId: id, page: number })).doc;
    if (!isActive()) {
      return undefined;
    }
  }
  return { doc, pdf, place, number };
}

export function resolvePublisherAnchor(doc: DocumentInfo, anchor: string): string {
  if (!doc.book || !anchor.startsWith('publisher:')) {
    return anchor;
  }
  const fragment = anchor.slice('publisher:'.length);
  return (
    Object.entries(doc.articleLayout || {}).find(([, b]) => b.ids?.includes(fragment))?.[0] ?? ''
  );
}

export function resolveScrollRestore(
  doc: DocumentInfo,
  page: number | undefined,
  number: number,
  hasTarget: boolean,
  restoreWithinPage?: boolean
): number | undefined {
  if (hasTarget || doc.book || !((doc.meta?.scrollFraction ?? 0) > 0)) {
    return undefined;
  }
  return doc.kind === 'web' || !page || (restoreWithinPage && doc.meta?.lastPage === number)
    ? doc.meta?.scrollFraction
    : undefined;
}

export function locateAnchorInView(
  host: Pick<NavigationHost, 'page' | 'pdfView' | 'contents' | 'marks' | 'markLayer'>,
  view: PageView,
  anchor: string,
  quote: string,
  target?: TranslatedLocator,
  range?: SavedSelectionRange
): void {
  const dest = outlineLocation(anchor);
  if (dest && host.pdfView) {
    host.pdfView.goToOutline(dest.top, dest.title);
    host.contents.remember({ page: host.page, ...dest });
    return;
  }
  const point = readPagePoint(anchor);
  if (point) {
    const pin = host.marks.pinAt(host.page, anchor);
    if (!(pin && host.markLayer.locate(pin)) && !host.markLayer.locatePoint(point)) {
      toast(
        label(
          'The page is open. The saved position could not be shown.',
          '页面已打开，但未能定位到保存的位置。'
        )
      );
    }
  } else if (!view.locate(anchor, quote, target, range)) {
    toast(label('This source is unavailable on the saved page.', '在保存的页面中找不到这段出处。'));
  }
}

async function revealChatExchange(
  host: NavigationHost,
  doc: string,
  exchange: string
): Promise<void> {
  if (host.doc.id !== doc || !host.view) {
    await host.navigate(doc);
  }
  if (host.doc.id !== doc) {
    return;
  }
  host.card.close();
  host.desk.dismissDrawer();
  await host.chat.revealExchange(exchange);
  const local = new URL(sourceUrl(doc, host.page));
  local.searchParams.set('discussion', exchange);
  history.replaceState(null, '', local);
}

export async function openNotebookSourceUrl(host: NavigationHost, url: URL): Promise<void> {
  const q = url.searchParams;
  const doc = q.get('doc')!;
  const exchange = discussionId(url);
  if (exchange) {
    await revealChatExchange(host, doc, exchange);
    return;
  }
  const page = Number(q.get('page'));
  const anchor = q.get('anchor') ?? '';
  const quote = q.get('quote') ?? '';
  const target = readTranslatedLocator(url);
  const range = readSelectionRange(url);
  if (
    host.view &&
    !host.navigating &&
    host.doc.id === doc &&
    host.page === page &&
    host.card.inspectSource()
  ) {
    host.jumpHistory.push(host.readingPosition(false));
    host.desk.showNotebook(false);
    if (needsTranslation(anchor, target)) {
      host.setReadingMode('bilingual');
    } else if (host.desk.isNarrow) {
      host.setReadingMode('source');
    }
    if (readRegion(anchor)) {
      host.capture.readingText = false;
      host.capture.updatePageFormat();
    }
    locateAnchorInView(host, host.view, anchor, quote, target, range);
    rememberReadingUrl(host.doc.id, host.page, anchor, quote, target, range);
    keepSourceReply(url);
    byId('paperScroll').focus({ preventScroll: true });
    return;
  }
  const reading = host.readingPosition();
  const prevReturn = host.capture.beforeCapture;
  const question =
    host.card.discussionVisible && doc === host.doc.id ? host.card.currentQuestion : undefined;
  const place = question && host.card.discussionPosition();
  await host.navigate(doc, page, anchor, quote, target, range);
  keepSourceReply(url);
  if (question && place && host.doc.id === doc && host.page === page) {
    host.card.offerReturn(async () => {
      await host.resumeDiscussion(question);
      if (host.doc.id === reading.doc && host.page === reading.page) {
        await host.restoreReading(reading);
        host.capture.beforeCapture = prevReturn;
        place();
      }
    });
    byId('paperScroll').focus({ preventScroll: true });
  }
}

export async function inspectWorkspaceTarget(
  host: NavigationHost,
  target: InspectTarget,
  returnAnchor?: ReturnAnchor
): Promise<void> {
  const origin = returnAnchor ?? host.readingPosition(false);
  host.desk.dismissDrawer();
  await host.navigate(
    target.docId,
    target.page,
    target.anchor ?? '',
    target.quote ?? '',
    undefined,
    undefined,
    { keepHistory: true, skipHistory: true }
  );
  if (host.doc.id !== target.docId) {
    return;
  }
  if (target.openNotes) {
    await host.refresh();
    host.showNotebook(false);
  }
  if (target.openChat) {
    host.chat.open();
  }
  if (origin.doc !== host.doc.id || origin.page !== host.page) {
    host.jumpHistory.push(origin);
  }
}
