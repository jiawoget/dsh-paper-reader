import { getErrorCode } from '../shared/errors.js';
import {
  DEFAULT_TARGET_LANGUAGE,
  targetLanguageLabel,
  targetsSimplifiedChinese
} from '../shared/languages.js';
import type {
  DocumentInfo,
  LocalTranslationDiagnostic,
  Settings,
  TranslationEngine,
  TranslationResult
} from '../shared/types.js';
import {
  ArticleTranslationController,
  canTranslateDocument
} from './article-translation-controller.js';
import type { DocSearch } from './doc-search.js';
import { libraryDialog } from './library-dialog.js';
import { runRetranslate, type PdfControlsHandle } from './pdf-controls.js';
import type { PdfPageView } from './pdf-view.js';
import { openLibraryLabel } from './reader-chrome.js';
import { researchText } from './research/labels.js';
import type { SelectionCard } from './selection-card.js';
import { settingsDialog } from './settings-dialog.js';
import {
  activeLocalDiagnostic,
  clearLocalTranslationFailure,
  localDiagnosticActions,
  localDiagnosticTitle,
  recordLocalTranslationError,
  renderTranslationDiagnostic,
  syncLocalTranslationSettings
} from './translation-recovery.js';
import { api, message, readerLabel as label, toast, type ReaderPort } from './ui.js';

interface ReaderTranslationHost {
  readonly port: ReaderPort;
  readonly search: DocSearch;
  readonly card: SelectionCard;
  isPdf(): boolean;
  isBilingual(): boolean;
  isNavigating(): boolean;
  epoch(): number;
  pdfControls(): PdfControlsHandle | undefined;
  rerenderPage(): Promise<void>;
}

export class ReaderTranslation {
  private readonly pdfRequests = new Map<string, Promise<TranslationResult>>();
  private translatingView?: PdfPageView;
  private readonly article: ArticleTranslationController;

  constructor(private readonly host: ReaderTranslationHost) {
    const { port } = host;
    this.article = new ArticleTranslationController({
      doc: () => port.doc,
      page: () => port.page,
      view: () => port.view,
      isPdf: () => host.isPdf(),
      isBilingual: () => host.isBilingual(),
      settings: () => port.state.settings,
      targetLanguage: () => this.targetLanguage,
      targetLanguageLabel: () => this.targetLanguageLabel,
      onApplied: (docId, page, translations, meta) =>
        this.applied(docId, page, translations, 'live', meta),
      openSettings: () => settingsDialog(port, 'ai'),
      refreshSettings: () => port.refresh()
    });
  }
  get targetLanguage(): string {
    return this.host.port.state.settings.targetLanguage || DEFAULT_TARGET_LANGUAGE;
  }
  get targetLanguageLabel(): string {
    const target = this.targetLanguage;
    return label(targetLanguageLabel(target, false), targetLanguageLabel(target, true));
  }
  syncArticle = () => this.article.sync();
  abort = () => this.article.abort();
  syncSettings = (settings: Settings) => syncLocalTranslationSettings(settings);
  syncRetranslate = () =>
    this.host
      .pdfControls()
      ?.syncRetranslate(Boolean(this.host.port.view?.blocks.some(b => b.translation)));
  syncProvenance = (
    source?: 'bundled' | 'cache' | 'live',
    meta?: { engine?: TranslationEngine; cachedPages?: number }
  ) =>
    this.host
      .pdfControls()
      ?.syncProvenance(source, meta, this.host.port.state.settings, this.host.port.pageCount);
  async handleSettingsChanged(previousTarget: string, previousAiMode: string): Promise<void> {
    const { port } = this.host;
    const settings = port.state.settings;
    this.host.pdfControls()?.syncTargetLanguage(this.targetLanguage);
    const targetChanged = Boolean(
      previousTarget && settings.targetLanguage && previousTarget !== settings.targetLanguage
    );
    if (targetChanged && port.view && !this.host.isNavigating()) {
      this.translatingView = undefined;
      await this.host.rerenderPage();
    } else if (
      previousAiMode === 'unconfigured' &&
      settings.aiMode !== 'unconfigured' &&
      !this.host.isPdf() &&
      this.host.isBilingual() &&
      port.view &&
      !this.host.isNavigating()
    ) {
      this.article.sync();
    }
  }
  private record(docId: string, page: number, map: Record<string, string>): void {
    this.host.search.recordTranslations(docId, page, map);
    this.host.card.refresh();
  }
  private applied(
    docId: string,
    page: number,
    translations: Record<string, string>,
    source: 'bundled' | 'cache' | 'live',
    meta?: { engine?: TranslationEngine; cachedPages?: number }
  ): void {
    this.record(docId, page, translations);
    this.syncRetranslate();
    this.syncProvenance(source, meta);
  }
  private applyPdfMap(
    view: PdfPageView,
    docId: string,
    page: number,
    map: Record<string, string>,
    force = false
  ): void {
    view.setTranslations?.(map, force);
    this.record(docId, page, map);
  }
  private showPdfDiag(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    diag: LocalTranslationDiagnostic,
    state: 'unavailable' | 'error'
  ): void {
    const handlers = {
      onRetry: () => void this.translatePdf(view, doc, page, true),
      onSwitchOnline: () => settingsDialog(this.host.port, 'ai')
    };
    view.setTranslationState(
      state,
      localDiagnosticTitle(),
      localDiagnosticActions(handlers),
      renderTranslationDiagnostic(diag, handlers)
    );
  }
  private requestPdfPage(
    docId: string,
    page: number,
    target: string,
    blocks: { id: string; text: string }[]
  ): Promise<TranslationResult> {
    const key = `${docId}:${page}:${target}`;
    let req = this.pdfRequests.get(key);
    if (!req) {
      req = api('translation.page', { docId, page, targetLanguage: target, blocks });
      this.pdfRequests.set(key, req);
      const clear = () => {
        if (this.pdfRequests.get(key) === req) {
          this.pdfRequests.delete(key);
        }
      };
      void req.then(clear, clear);
    }
    return req;
  }
  private async runPdfTranslation(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    target: string,
    retryLocal: boolean,
    active: () => boolean
  ): Promise<void> {
    const { port } = this.host;
    if (retryLocal) {
      clearLocalTranslationFailure();
      await port.refresh().catch(() => undefined);
      if (!active()) {
        return;
      }
    }
    const cached = await api('translation.get', { docId: doc.id, page, targetLanguage: target });
    if (!active()) {
      return;
    }
    this.applyPdfMap(view, doc.id, page, cached.translations);
    const missing = view.blocks.filter(block => !block.translation);
    if (!missing.length) {
      this.syncProvenance('cache', cached);
      return;
    }
    const settings = port.state.settings;
    const localDiag = activeLocalDiagnostic(settings, target, retryLocal);
    if (localDiag) {
      const state = localDiag.kind === 'load_failed' ? 'error' : 'unavailable';
      this.showPdfDiag(view, doc, page, localDiag, state);
      return;
    }
    const name = this.targetLanguageLabel;
    if (!canTranslateDocument(settings, target) && !retryLocal) {
      const guidance =
        settings.localTranslationAvailable && !targetsSimplifiedChinese(target)
          ? researchText.translationGuidanceLocalOnly(name)
          : researchText.translationGuidanceConnect(name);
      view.setTranslationState('unavailable', guidance, [
        { label: label('Connections', '连接设置'), run: () => settingsDialog(port) },
        {
          label: label('Retry translation', '重试翻译'),
          run: () => void this.translatePdf(view, doc, page)
        }
      ]);
      return;
    }
    view.setTranslationState(
      'loading',
      label(`Translating this page into ${name}…`, `正在将本页翻译为${name}…`)
    );
    const translated = await this.requestPdfWithRecovery(view, doc, page, target, missing, active);
    if (!translated || !active()) {
      return;
    }
    this.applyPdfMap(view, doc.id, page, translated.translations);
    if (view.blocks.some(block => !block.translation)) {
      throw new Error(
        label(
          'The model returned incomplete translations for this page.',
          '模型返回的本页译文不完整。'
        )
      );
    }
    this.syncProvenance('live', translated);
  }
  private async requestPdfWithRecovery(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    target: string,
    missing: { id: string; text: string }[],
    active: () => boolean
  ): Promise<TranslationResult | undefined> {
    const blocks = missing.map(({ id, text }) => ({ id, text }));
    let translated: TranslationResult;
    try {
      translated = await this.requestPdfPage(doc.id, page, target, blocks);
    } catch (error) {
      if (getErrorCode(error) !== 'TRANSLATION_QUALITY_FAILED' || blocks.length < 2 || !active()) {
        throw error;
      }
      view.setTranslationState('error', message(error), [
        {
          label: label('Retry passages individually', '逐段重试'),
          run: () => void this.retryPdfPassages(view, doc, page, target, active)
        }
      ]);
      return;
    }
    return translated;
  }
  private async requestSinglePassage(
    docId: string,
    page: number,
    targetLanguage: string,
    block: { id: string; text: string }
  ): Promise<TranslationResult | undefined> {
    try {
      return await api('translation.page', { docId, page, targetLanguage, blocks: [block] });
    } catch (error) {
      if (getErrorCode(error) === 'TRANSLATION_QUALITY_FAILED') {
        return undefined;
      }
      throw error;
    }
  }
  private async retryPdfPassages(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    target: string,
    active: () => boolean
  ): Promise<void> {
    if (!active() || this.translatingView === view) {
      return;
    }
    this.translatingView = view;
    try {
      const failed: string[] = [];
      let last: TranslationResult | undefined;
      for (const { id, text } of view.blocks.filter(block => !block.translation)) {
        if (!active()) {
          return;
        }
        view.setTranslationState(
          'loading',
          label('Retrying untranslated passages…', '正在重试未译段落…')
        );
        last = await this.requestSinglePassage(doc.id, page, target, { id, text });
        if (!last) {
          failed.push(id);
          continue;
        }
        if (active()) {
          this.applyPdfMap(view, doc.id, page, last.translations);
          this.syncProvenance('live', last);
        }
      }
      if (!active()) {
        return;
      }
      if (failed.length) {
        const ids = failed.join(', ');
        view.setTranslationState(
          'error',
          label('Untranslated passages: ' + ids, '未译段落：' + ids),
          [
            {
              label: label('Retry untranslated passages', '重试未译段落'),
              run: () => void this.retryPdfPassages(view, doc, page, target, active)
            }
          ]
        );
      } else if (last) {
        this.syncProvenance('live', last);
      }
    } catch (error) {
      if (active()) {
        view.setTranslationState('error', message(error), [
          {
            label: label('Retry untranslated passages', '重试未译段落'),
            run: () => void this.retryPdfPassages(view, doc, page, target, active)
          }
        ]);
      }
    } finally {
      if (this.translatingView === view) {
        this.translatingView = undefined;
      }
    }
  }
  private async syncAlreadyTranslatedPdf(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    target: string,
    active: () => boolean
  ): Promise<void> {
    const cached = await api('translation.get', {
      docId: doc.id,
      page,
      targetLanguage: target
    }).catch((): TranslationResult => ({ translations: {} }));
    if (active()) {
      const hit = Object.keys(cached.translations).length > 0;
      if (hit) {
        this.applyPdfMap(view, doc.id, page, cached.translations, true);
      }
      this.syncProvenance(hit ? 'cache' : 'bundled', cached);
    }
    this.syncRetranslate();
  }
  async translatePdf(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    retryLocal = false
  ): Promise<void> {
    const { port } = this.host;
    const version = this.host.epoch();
    const active = () => this.host.epoch() === version && port.view === view;
    if (!active() || this.translatingView === view) {
      return;
    }
    if (!view.blocks.length) {
      view.setTranslationState(
        'scanned',
        label(
          'This page has no selectable text. Run OCR on the PDF, then import the searchable copy.',
          '本页没有可选中文字。请先对 PDF 做 OCR，再导入可检索副本。'
        ),
        [
          {
            label: openLibraryLabel(),
            run: () => void libraryDialog(port).catch(e => toast(message(e)))
          }
        ]
      );
      return;
    }
    const target = this.targetLanguage;
    if (view.blocks.every(block => block.translation)) {
      await this.syncAlreadyTranslatedPdf(view, doc, page, target, active);
      return;
    }
    this.translatingView = view;
    view.setTranslationState(
      'pending',
      label('Checking saved translations…', '正在检查已保存的译文…')
    );
    try {
      await this.runPdfTranslation(view, doc, page, target, retryLocal, active);
    } catch (error) {
      if (!active()) {
        return;
      }
      const localDiag = recordLocalTranslationError(error, port.state.settings, target);
      if (localDiag) {
        this.showPdfDiag(view, doc, page, localDiag, 'error');
      } else {
        view.setTranslationState('error', message(error), [
          {
            label: label('Retry translation', '重试翻译'),
            run: () => void this.translatePdf(view, doc, page)
          },
          { label: label('Connections', '连接设置'), run: () => settingsDialog(port) }
        ]);
      }
    } finally {
      if (this.translatingView === view) {
        this.translatingView = undefined;
      }
      if (active()) {
        this.syncRetranslate();
      }
    }
  }
  async retranslateBlocks(blockIds?: string[]): Promise<void> {
    const { port } = this.host;
    const view = port.view;
    if (!view) {
      return;
    }
    if (!blockIds?.length && !this.host.isPdf()) {
      await this.article.start(true);
      return;
    }
    const { doc, page } = port;
    const version = this.host.epoch();
    await runRetranslate(
      {
        docId: doc.id,
        page,
        isPdf: this.host.isPdf(),
        target: this.targetLanguage,
        settings: port.state.settings,
        view,
        blockIds,
        isActive: () => version === this.host.epoch() && port.view === view
      },
      (translations, meta) => this.applied(doc.id, page, translations, 'live', meta),
      () => settingsDialog(port, 'ai')
    );
  }
}
