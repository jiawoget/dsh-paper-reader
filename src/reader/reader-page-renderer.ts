import type { SavedSelectionRange, TranslatedLocator } from '../shared/source-link.js';
import type { PageView, SelectionHit } from '../shared/types.js';
import { attachPdfToAbstract } from './abstract-attach.js';
import { renderArticle } from './article-view.js';
import { outlineAnchor, type ContentsDestination } from './contents.js';
import type { DocSearch } from './doc-search.js';
import type { ZoomSetting } from './pdf-controls.js';
import type { PdfPageView } from './pdf-view.js';
import type { TranslationFocus } from './pdf/focus.js';
import type { ReaderBindingsHandle } from './reader-bindings.js';
import type { ReaderCapture } from './reader-capture.js';
import { syncDocumentHeader } from './reader-chrome.js';
import {
  keepSourceReply,
  locateAnchorInView,
  rememberReadingUrl,
  type NavigationHost
} from './reader-navigation.js';
import type { ReaderTranslation } from './reader-translation.js';
import type { ReadingMode } from './reading-desk.js';
import { clearAbstractOnly } from './research/paper-intake.js';
import { locateQuoteInView } from './research/state.js';
import type { ResearchWorkspace } from './research/workspace-shell.js';
import { api, byId, message, readerLabel as label, toast } from './ui.js';

export interface PageRenderHost extends NavigationHost {
  readonly parallel: boolean;
  readonly zoom: ZoomSetting;
  readonly epoch: number;
  readonly search: DocSearch;
  readonly translation: ReaderTranslation;
  readonly research: ResearchWorkspace;
  readonly bindings?: ReaderBindingsHandle;
  paintMarks(): void;
  repaintNotes(preserveReference?: boolean): void;
  attachAbstractPdf(file: File, rethrow?: boolean): Promise<void>;
}

function bindOpeningInteraction(
  sourceEl: HTMLElement,
  translationEl: HTMLElement,
  signal: AbortSignal,
  onInteract: () => void
): void {
  const opts = { signal };
  for (const ev of ['pointerdown', 'keydown', 'wheel']) {
    byId('reader').addEventListener(ev, onInteract, opts);
  }
  document.addEventListener(
    'selectionchange',
    () => {
      const n = document.getSelection()?.focusNode;
      if (n && (sourceEl.contains(n) || translationEl.contains(n))) {
        onInteract();
      }
    },
    opts
  );
}

export async function renderReaderPage(
  host: PageRenderHost,
  version: number,
  anchor = '',
  quote = '',
  target?: TranslatedLocator,
  range?: SavedSelectionRange
): Promise<void> {
  const { doc, page, pdf } = host;
  host.translation.abort();
  host.card.close();
  host.view?.dispose?.();
  host.view = undefined;
  const targetLanguage = host.translation.targetLanguage;
  const initial = pdf
    ? undefined
    : await api('translation.get', { docId: doc.id, page, targetLanguage });
  const translations = initial?.translations ?? {};
  if (version !== host.epoch) {
    return;
  }
  syncDocumentHeader(doc, page, pdf?.pages);
  host.bindings?.firstRun.sync(doc);
  host.bindings?.pdfControls.syncDocument(Boolean(pdf));
  host.bindings?.pdfControls.syncTargetLanguage(targetLanguage);
  host.translation.syncProvenance(
    initial && Object.keys(translations).length ? 'cache' : undefined,
    initial
  );
  const sourceEl = byId('original');
  const translationEl = byId('translated');
  const focusKey = 'reader.focus.' + doc.id + '.' + page;
  const opening = new AbortController();
  let interacted = false;
  let capturedAnchor = '';
  const markInteraction = () => {
    interacted = true;
  };
  const initialZoom = host.zoom;
  const initialFocus = host.desk.focus;
  const options = {
    doc,
    page,
    sourceEl,
    translationEl,
    translations,
    targetLanguage,
    targetLanguageLabel: host.translation.targetLanguageLabel,
    onSelect: (selection: SelectionHit) => {
      if (version !== host.epoch || (selection.previewClick && host.card.hasOpenTool)) {
        return;
      }
      if (!opening.signal.aborted) {
        markInteraction();
      }
      void host.card.open(selection).catch(error => toast(message(error)));
      if (!host.parallel && host.pdfView) {
        void host.translation.translatePdf(host.pdfView, doc, page);
      }
    },
    onMounted: (view: PdfPageView) => {
      if (version !== host.epoch) {
        return;
      }
      host.view = view;
      host.paintMarks();
      host.search.syncPage();
      bindOpeningInteraction(sourceEl, translationEl, opening.signal, markInteraction);
      if (host.desk.focus !== initialFocus) {
        view.setFocusMode(host.desk.focus);
      }
      if (host.zoom !== initialZoom) {
        view.setZoom(host.zoom);
      }
      host.capture.updatePageFormat();
      host.translation.syncRetranslate();
      if (host.parallel) {
        void host.translation.translatePdf(view, doc, page);
      }
    },
    onLink: (dest: { page: number; top?: number }) => {
      void openContentsDestination(host, { ...dest, title: '' }).catch(e => toast(message(e)));
    },
    onNavigateAnchor: (anchorId: string) => host.navigate(doc.id, page, anchorId),
    onBookSection: (number: number, fragment?: string) =>
      host.navigate(doc.id, number, fragment ? 'publisher:' + fragment : ''),
    onAmbiguousQuote: () =>
      toast(
        label(
          'This quote occurs more than once. Showing its paragraph.',
          '这段引文在段内出现多次，已定位到段落。'
        )
      ),
    canContinueRegion: (anchorId: string) => host.capture.canContinueRegion(page, anchorId),
    onRegion: (hit: SelectionHit, intent: Parameters<ReaderCapture['handleRegion']>[2]) =>
      host.capture.handleRegion(
        doc,
        hit,
        intent,
        () => version === host.epoch,
        (hitId, addr) => {
          capturedAnchor = hitId;
          rememberReadingUrl(doc.id, page, hitId);
          if (intent === 'reopen') {
            keepSourceReply(addr);
          }
        }
      ),
    onTranslationState: () => {
      if (version === host.epoch) {
        host.card.refresh();
      }
    },
    zoom: initialZoom,
    translationVisible: host.parallel,
    minReadableFontSize: 12,
    focusMode: initialFocus,
    focusId: localStorage.getItem(focusKey) || undefined,
    onFocus: (id: string, focusLabel: string, effective?: TranslationFocus, degraded?: boolean) => {
      if (version !== host.epoch) {
        return;
      }
      if (id) {
        localStorage.setItem(focusKey, id);
      }
      const eff = effective ?? host.desk.focus;
      host.desk.setEffectiveFocus(eff);
      host.bindings?.pdfControls.syncFocus(eff, focusLabel, Boolean(degraded), host.desk.focus);
    }
  };
  let view: PageView;
  try {
    view = pdf
      ? await pdf.render(options)
      : renderArticle({
          ...options,
          zoom: host.zoom === 'fit-page' ? 1 : host.zoom,
          onAttach: file => host.attachAbstractPdf(file, true)
        });
  } catch (error) {
    if (version !== host.epoch) {
      return;
    }
    host.card.close();
    host.view = undefined;
    throw error;
  } finally {
    opening.abort();
  }
  if (version !== host.epoch) {
    view.dispose?.();
    return;
  }
  host.view = view;
  host.contents.document(doc, page, pdf);
  host.capture.updatePageFormat();
  host.paintMarks();
  host.translation.syncRetranslate();
  byId('loading').hidden = true;
  host.repaintNotes(true);
  host.search.syncPage();
  if (interacted) {
    rememberReadingUrl(doc.id, page, capturedAnchor);
    host.translation.syncArticle();
    return;
  }
  byId('paperScroll').scrollTop = 0;
  rememberReadingUrl(doc.id, page, anchor, quote, target, range);
  if (anchor) {
    locateAnchorInView(host, view, anchor, quote, target, range);
  } else if (quote) {
    locateQuoteInView(view, quote);
  }
  host.translation.syncArticle();
}

export function applyReadingMode(host: PageRenderHost, mode: ReadingMode): void {
  if (mode === host.desk.mode) {
    return;
  }
  host.capture.cancelCapture(false);
  host.capture.cancelPin();
  host.marks.closePageEditor();
  const paper = byId('paperScroll');
  const visiblePane = () =>
    byId(host.desk.visibleLanguage === 'translation' ? 'translated' : 'original');
  const offset = paper.scrollTop / Math.max(1, visiblePane().scrollHeight);
  const format = byId('reader').dataset.pageFormat;
  host.desk.setMode(mode);
  host.capture.updatePageFormat();
  if (host.pdfView) {
    if (mode === 'bilingual') {
      host.pdfView.setFocusMode(host.desk.focus);
    }
    host.pdfView.setZoom(host.zoom);
    if (mode === 'bilingual') {
      void host.translation.translatePdf(host.pdfView, host.doc, host.page);
    }
  } else if (mode === 'bilingual') {
    host.translation.syncArticle();
  } else {
    host.translation.abort();
  }
  if (format === byId('reader').dataset.pageFormat) {
    paper.scrollTop = offset * visiblePane().scrollHeight;
  }
  host.search.paintPage();
  host.card.revealIn(visiblePane());
}

export async function openContentsDestination(
  host: NavigationHost,
  dest: ContentsDestination
): Promise<boolean> {
  const { id } = host.doc;
  const page = dest.page;
  const wasDrawer = host.desk.isNarrow && host.desk.notebookOpen;
  const isPdf = Boolean(host.pdf);
  const anchor = isPdf ? outlineAnchor(dest.top, dest.title) : (dest.anchor ?? '');
  await host.navigate(id, page, anchor, '', undefined, undefined, { fromContents: true });
  if (host.doc.id !== id || host.page !== page || !host.view) {
    return false;
  }
  if (wasDrawer) {
    host.desk.dismissDrawer();
  }
  if (isPdf) {
    host.pdfView?.goToOutline(dest.top ?? 0, dest.title);
  } else if (dest.anchor) {
    const area = byId('paperScroll');
    const pane = byId(host.desk.visibleLanguage === 'original' ? 'original' : 'translated');
    const row = pane.querySelector<HTMLElement>('[data-anchor="' + CSS.escape(dest.anchor) + '"]');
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

export async function upgradeAbstractPdf(
  host: Pick<PageRenderHost, 'doc' | 'epoch' | 'research' | 'navigate'>,
  file: File,
  rethrow: boolean
): Promise<void> {
  const targetId = host.doc.id;
  const version = host.epoch;
  const active = () => host.doc.id === targetId && host.epoch === version;
  try {
    const { doc } = await attachPdfToAbstract(targetId, file);
    if (!active()) {
      toast(label('PDF attached and indexed.', '已附加 PDF 并建立全文索引。'));
      return;
    }
    clearAbstractOnly(doc.id);
    host.research.notifyDocumentMutated(doc.id, false);
    await host.navigate(doc.id, 1, '', '', undefined, undefined, {
      opened: doc,
      forceReload: true,
      skipHistory: true
    });
    toast(label('PDF attached and indexed.', '已附加 PDF 并建立全文索引。'), {
      label: label('Re-extract matrix cells', '重抽该篇矩阵列'),
      run: () =>
        window.dispatchEvent(
          new CustomEvent('paper-reader:reextract-matrix', { detail: { docId: doc.id } })
        )
    });
  } catch (error) {
    if (rethrow) {
      throw error;
    }
    if (active()) {
      toast(message(error));
    }
  }
}
