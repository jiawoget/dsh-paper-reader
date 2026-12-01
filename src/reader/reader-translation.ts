import {
  DEFAULT_TARGET_LANGUAGE,
  targetLanguageLabel,
  targetsSimplifiedChinese
} from '../shared/languages.js';
import type {
  DocumentInfo,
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
  syncArticle(): void {
    this.article.sync();
  }
  abort(): void {
    this.article.abort();
  }
  syncSettings(settings: Settings): void {
    syncLocalTranslationSettings(settings);
  }
  syncRetranslate(): void {
    this.host
      .pdfControls()
      ?.syncRetranslate(Boolean(this.host.port.view?.blocks.some(b => b.translation)));
  }
  syncProvenance(
    source?: 'bundled' | 'cache' | 'live',
    meta?: { engine?: TranslationEngine; cachedPages?: number }
  ): void {
    const { port } = this.host;
    this.host.pdfControls()?.syncProvenance(source, meta, port.state.settings, port.pageCount);
  }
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
  private applied(
    docId: string,
    page: number,
    translations: Record<string, string>,
    source: 'bundled' | 'cache' | 'live',
    meta?: { engine?: TranslationEngine; cachedPages?: number }
  ): void {
    this.host.search.recordTranslations(docId, page, translations);
    this.host.card.refresh();
    this.syncRetranslate();
    this.syncProvenance(source, meta);
  }
  async translatePdf(
    view: PdfPageView,
    doc: DocumentInfo,
    page: number,
    retryLocal = false
  ): Promise<void> {
    const { port, search, card } = this.host;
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
            run: () => {
              void libraryDialog(port).catch(error => toast(message(error)));
            }
          }
        ]
      );
      return;
    }
    if (view.blocks.every(block => block.translation)) {
      const cached = await api('translation.get', {
        docId: doc.id,
        page,
        targetLanguage: this.targetLanguage
      }).catch((): TranslationResult => ({ translations: {} }));
      if (active()) {
        const hit = Object.keys(cached.translations).length > 0;
        if (hit) {
          view.setTranslations?.(cached.translations, true);
          search.recordTranslations(doc.id, page, cached.translations);
          card.refresh();
        }
        this.syncProvenance(hit ? 'cache' : 'bundled', cached);
      }
      this.syncRetranslate();
      return;
    }
    const target = this.targetLanguage;
    const targetName = this.targetLanguageLabel;
    const retry = {
      label: label('Retry translation', '重试翻译'),
      run: () => {
        void this.translatePdf(view, doc, page);
      }
    };
    const connections = {
      label: label('Connections', '连接设置'),
      run: () => settingsDialog(port)
    };
    const apply = (map: Record<string, string>) => {
      view.setTranslations?.(map);
      search.recordTranslations(doc.id, page, map);
      card.refresh();
    };
    const showDiag = (
      diag: NonNullable<ReturnType<typeof activeLocalDiagnostic>>,
      state: 'unavailable' | 'error'
    ) => {
      const handlers = {
        onRetry: () => {
          void this.translatePdf(view, doc, page, true);
        },
        onSwitchOnline: () => settingsDialog(port, 'ai')
      };
      view.setTranslationState(
        state,
        localDiagnosticTitle(),
        localDiagnosticActions(handlers),
        renderTranslationDiagnostic(diag, handlers)
      );
    };
    this.translatingView = view;
    view.setTranslationState(
      'pending',
      label('Checking saved translations…', '正在检查已保存的译文…')
    );
    try {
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
      apply(cached.translations);
      const missing = view.blocks.filter(block => !block.translation);
      if (!missing.length) {
        this.syncProvenance('cache', cached);
        return;
      }
      const settings = port.state.settings;
      const localDiag = activeLocalDiagnostic(settings, target, retryLocal);
      if (localDiag) {
        showDiag(localDiag, localDiag.kind === 'load_failed' ? 'error' : 'unavailable');
        return;
      }
      if (!canTranslateDocument(settings, target) && !retryLocal) {
        const guidance =
          settings.localTranslationAvailable && !targetsSimplifiedChinese(target)
            ? label(
                'The built-in offline translator only supports Simplified Chinese. Connect a translation model in Connections to translate into ' +
                  targetName +
                  '.',
                '内置离线翻译仅支持简体中文。请在连接设置中配置翻译模型以翻译为' + targetName + '。'
              )
            : label(
                'Connect a translation model to read this page in ' + targetName + '.',
                '请连接翻译模型以将本页翻译为' + targetName + '。'
              );
        view.setTranslationState('unavailable', guidance, [connections, retry]);
        return;
      }
      view.setTranslationState(
        'loading',
        label(
          'Translating this page into ' + targetName + '…',
          '正在将本页翻译为' + targetName + '…'
        )
      );
      const key = doc.id + ':' + page + ':' + target;
      let request = this.pdfRequests.get(key);
      if (!request) {
        request = api('translation.page', {
          docId: doc.id,
          page,
          targetLanguage: target,
          blocks: missing.map(({ id, text }) => ({ id, text }))
        });
        this.pdfRequests.set(key, request);
        const clear = () => {
          if (this.pdfRequests.get(key) === request) {
            this.pdfRequests.delete(key);
          }
        };
        void request.then(clear, clear);
      }
      const translated = await request;
      if (!active()) {
        return;
      }
      apply(translated.translations);
      if (view.blocks.some(block => !block.translation)) {
        throw new Error(
          label(
            'The model returned incomplete translations for this page.',
            '模型返回的本页译文不完整。'
          )
        );
      }
      this.syncProvenance('live', translated);
    } catch (error) {
      if (!active()) {
        return;
      }
      const localDiag = recordLocalTranslationError(error, port.state.settings, target);
      if (localDiag) {
        showDiag(localDiag, 'error');
      } else {
        view.setTranslationState('error', message(error), [retry, connections]);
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
    const doc = port.doc;
    const page = port.page;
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
