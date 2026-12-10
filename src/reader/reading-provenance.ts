import { targetsSimplifiedChinese } from '../shared/languages.js';
import type { Settings, TranslationEngine } from '../shared/types.js';
import { isZhLocale } from './ui.js';

interface PageTranslationProvenance {
  modelLabel?: string;
  engine: TranslationEngine;
  source: 'bundled' | 'cache' | 'live';
  cachedPages?: number;
  totalPages?: number;
}

export function resolveTranslationEngine(
  reported: TranslationEngine | undefined,
  settings: Settings,
  targetLanguage: string
): TranslationEngine {
  if (reported) {
    return reported;
  }
  return settings.aiMode === 'unconfigured' &&
    settings.localTranslationAvailable &&
    targetsSimplifiedChinese(targetLanguage)
    ? 'local'
    : 'online';
}

export function buildPageProvenance(
  source: 'bundled' | 'cache' | 'live',
  meta: { modelLabel?: string; engine?: TranslationEngine; cachedPages?: number } | undefined,
  settings: Settings,
  targetLanguage: string,
  totalPages: number
): PageTranslationProvenance {
  if (source === 'bundled') {
    return {
      engine: 'bundled',
      source: 'bundled',
      ...(totalPages > 1 && { cachedPages: totalPages, totalPages })
    };
  }
  const engine = resolveTranslationEngine(meta?.engine, settings, targetLanguage);
  const cachedPages = meta?.cachedPages !== undefined ? Math.max(1, meta.cachedPages) : undefined;
  return {
    engine,
    modelLabel: meta?.modelLabel,
    source,
    ...(cachedPages !== undefined && { cachedPages }),
    ...(totalPages > 1 && { totalPages })
  };
}

export function formatTranslationProvenance(
  info: PageTranslationProvenance,
  zh = isZhLocale()
): { text: string; title: string } {
  let eng =
    info.engine === 'bundled'
      ? zh
        ? '内置译文'
        : 'Bundled'
      : info.engine === 'local'
        ? zh
          ? '本地英译中'
          : 'Local EN→ZH'
        : zh
          ? '在线模型'
          : 'Online model';
  if (info.modelLabel) {
    const [backend, model] = info.modelLabel.split(':');
    if (backend === 'mixed') {
      eng = zh ? '多个翻译来源' : 'Mixed translation sources';
    } else if (backend === 'unknown') {
      eng = zh ? '模型未知' : 'Unknown model';
    } else {
      eng =
        (backend === 'local' ? (zh ? '本机' : 'Local') : zh ? '在线' : 'Online') +
        ' · ' +
        (model === 'unknown' ? (zh ? '模型未知' : 'Unknown model') : model);
    }
  }
  const total = info.totalPages && info.totalPages > 1 ? info.totalPages : 0;
  const cached =
    total && info.cachedPages !== undefined
      ? Math.max(0, Math.min(total, info.cachedPages))
      : undefined;
  const pages = cached !== undefined ? (zh ? `${cached}/${total} 页` : `${cached}/${total}`) : '';
  if (info.source === 'bundled') {
    const title =
      cached !== undefined
        ? zh
          ? `内置译文版本（已包含 ${cached}/${total} 页）`
          : `Bundled translation edition (${cached} of ${total} pages included)`
        : zh
          ? '内置译文版本'
          : 'Bundled translation edition';
    return { text: [eng, pages].filter(Boolean).join(' · '), title };
  }
  const src = info.source === 'cache' ? (zh ? '已缓存' : 'Cached') : zh ? '本次翻译' : 'Live';
  const detail =
    info.source === 'cache'
      ? zh
        ? '读取自本地缓存'
        : 'Loaded from local cache'
      : zh
        ? '本次实时翻译'
        : 'Live translation';
  const suffix =
    cached !== undefined
      ? zh
        ? `（已缓存 ${cached}/${total} 页）`
        : ` (${cached} of ${total} pages cached)`
      : '';
  return {
    text: [eng, src, pages].filter(Boolean).join(' · '),
    title: zh ? `由${eng}生成 · ${detail}${suffix}` : `Translated by ${eng} · ${detail}${suffix}`
  };
}

export function renderTranslationProvenance(
  node: HTMLElement,
  info?: PageTranslationProvenance
): void {
  if (!info) {
    node.hidden = true;
    node.textContent = node.title = '';
    delete node.dataset.engine;
    delete node.dataset.source;
    delete node.dataset.cachedPages;
    return;
  }
  const { text, title } = formatTranslationProvenance(info);
  node.hidden = false;
  node.textContent = text;
  node.title = title;
  node.dataset.engine = info.engine;
  node.dataset.source = info.source;
  if (info.cachedPages !== undefined) {
    node.dataset.cachedPages = String(info.cachedPages);
  } else {
    delete node.dataset.cachedPages;
  }
}

export function formatTranslatedSearchCoverage(opts: {
  matchCount: number;
  translatedPages: number;
  totalPages: number;
  bilingual: boolean;
  query: string;
  zh?: boolean;
}): { text: string; partial: boolean; emptyPartial: boolean } | undefined {
  const query = opts.query.trim();
  if (!query || !opts.bilingual) {
    return undefined;
  }
  const zh = opts.zh ?? isZhLocale();
  const total = Math.max(1, opts.totalPages);
  const covered = Math.max(0, Math.min(total, opts.translatedPages));
  const partial = covered < total;
  const text = zh
    ? `${opts.matchCount} 处匹配 · 已检索 ${covered}/${total} 页译文`
    : `${opts.matchCount} ${opts.matchCount === 1 ? 'match' : 'matches'} · ${covered}/${total} translated ${total === 1 ? 'page' : 'pages'} searched`;
  return { text, partial, emptyPartial: opts.matchCount === 0 && partial };
}
