import type {
  DocumentInfo,
  PageView,
  ReadingSide,
  RegionAction,
  SelectionHit,
  SelectionSegment
} from '../shared/types.js';
import { DEFAULT_TARGET_LANGUAGE, targetLanguageBcp47 } from '../shared/languages.js';
import {
  articleLiterals,
  retainsArticleLiterals,
  articleUrl,
  type ArticleBlock
} from '../shared/web-article.js';
import { openStaxLocation } from '../shared/openstax.js';
import { mountAbstractSource } from './abstract-attach.js';
import { articleContent, selectedArticleText, preservesArticleSource } from './article-content.js';
import { articleRegionPicker } from './article-region-picker.js';
import {
  createArticleSelection,
  pairBody,
  rangeForPairQuote,
  type ArticlePair
} from './article-selection.js';
import { el, message, readerLabel as label, sourceUrl, toast } from './ui.js';
import { sectionFooter } from './book-navigation.js';
import { pairSelection } from './pdf/alignment.js';
import { annotationLayoutChanged, withAnnotationSurface } from './annotation-layer.js';
import { researchText } from './research/labels.js';

interface ArticleOptions {
  doc: DocumentInfo;
  sourceEl: HTMLElement;
  translationEl: HTMLElement;
  translations?: Record<string, string>;
  targetLanguage?: string;
  zoom?: number;
  onSelect: (hit: SelectionHit) => void;
  onAttach?: (file: File) => Promise<void>;
  onRegion?: RegionAction;
  canContinueRegion?: (anchor: string) => boolean;
  onAmbiguousQuote?: () => void;
  onNavigateAnchor?: (anchor: string) => void;
  onBookSection?: (page: number, fragment?: string) => Promise<void>;
}

function createLinkHandler(
  opts: ArticleOptions,
  page: number,
  signal: AbortSignal,
  locate: (id: string) => boolean
) {
  const { doc, onNavigateAnchor, onBookSection } = opts;
  const originalUrl = articleUrl(doc.url);
  const baseHref = originalUrl
    ? originalUrl.origin + originalUrl.pathname + originalUrl.search
    : 'https://local.invalid/';
  const bookPages = new Map(doc.book?.sections.map((e, i) => [e.slug, i + 1] as const));
  const anchors = new Map<string, string>();
  for (const [id, block] of Object.entries(doc.articleLayout || {})) {
    for (const frag of block.ids || []) {
      if (!anchors.has(frag)) {
        anchors.set(frag, id);
      }
    }
  }
  const onClick = (link: HTMLAnchorElement, run: () => void) =>
    link.addEventListener(
      'click',
      e => {
        if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.button === 0) {
          e.preventDefault();
          run();
        }
      },
      { signal }
    );
  const resolveDest = (addr: URL, key: string, kind?: string): number | undefined => {
    const bookLink = doc.book && kind !== 'byline' ? openStaxLocation(addr.href) : undefined;
    if (bookLink?.book === doc.book?.slug && bookLink?.section) {
      return bookPages.get(bookLink.section);
    }
    if (
      addr.href === baseHref &&
      key &&
      doc.book?.anchorPages &&
      Object.hasOwn(doc.book.anchorPages, key)
    ) {
      return doc.book.anchorPages[key];
    }
    return undefined;
  };
  return {
    originalUrl,
    wire(link: HTMLAnchorElement, addr: URL, kind?: string): void {
      const frag = addr.hash.slice(1);
      let key = frag;
      try {
        key = decodeURIComponent(frag);
      } catch {}
      addr.hash = '';
      const dest = resolveDest(addr, key, kind);
      const target = (addr.href === baseHref || dest === page) && anchors.get(key);
      if (target) {
        link.href = sourceUrl(doc.id, page, target);
        onClick(link, () => (onNavigateAnchor ? onNavigateAnchor(target) : locate(target)));
      } else if (dest && onBookSection) {
        link.href = sourceUrl(doc.id, dest, key ? 'publisher:' + key : '');
        onClick(link, () => void onBookSection(dest, key).catch(err => toast(message(err))));
      } else if (addr.hostname !== 'local.invalid') {
        if (frag) {
          addr.hash = frag;
        }
        Object.assign(link, { href: addr.href, rel: 'noopener noreferrer', target: '_blank' });
      }
    }
  };
}

function createSheet(
  owner: Document,
  side: ReadingSide,
  isAbstract: boolean,
  lang: string,
  zoom: number
): HTMLElement {
  const sheet = owner.createElement('article');
  sheet.dataset.side = side;
  if (isAbstract) {
    sheet.className =
      side === 'source' ? 'abstract-reader' : 'abstract-reader abstract-reader-translation';
    sheet.setAttribute(
      'aria-label',
      side === 'source'
        ? label('Abstract only view', '仅摘要视图')
        : label('Abstract translation', '摘要译文')
    );
  } else {
    sheet.className = 'web-reading-sheet';
    sheet.setAttribute(
      'aria-label',
      side === 'source'
        ? label('Original article', '原文文章')
        : label('Article translation', '文章译文')
    );
    sheet.style.setProperty('--article-zoom', String(Number.isFinite(zoom) && zoom > 0 ? zoom : 1));
  }
  if (side === 'translation') {
    const bcp47 = targetLanguageBcp47(lang);
    if (bcp47) {
      sheet.lang = bcp47;
    }
    sheet.dir = 'auto';
  }
  return sheet;
}

function populateAbstract(
  opts: ArticleOptions,
  original: HTMLElement,
  translated: HTMLElement,
  pairs: Map<string, ArticlePair>
) {
  const { title, paras, dispose } = mountAbstractSource(opts.doc, original, opts.onAttach);
  const transTitle = el('h1', 'abstract-title abstract-block');
  transTitle.dataset.anchor = 'abs-title';
  pairs.set('abs-title', {
    block: { id: 'abs-title', text: title, label: label('Title', '标题') },
    source: original.querySelector<HTMLElement>('[data-anchor="abs-title"]')!,
    translation: transTitle
  });
  const transBody = el('section', 'abstract-body');
  transBody.append(el('h2', 'abstract-section-title', label('Abstract', '摘要')));
  for (const [i, text] of paras.entries()) {
    const id = 'abs-p-' + (i + 1);
    const tp = el('p', 'abstract-paragraph abstract-block');
    tp.dataset.anchor = id;
    pairs.set(id, {
      block: { id, text, label: label('Abstract', '摘要') },
      source: original.querySelector<HTMLElement>(`[data-anchor="${id}"]`)!,
      translation: tp
    });
    transBody.append(tp);
  }
  translated.append(transTitle, transBody);
  return dispose;
}

function linkFigureCaptions(
  pair: ArticlePair,
  kind: string | undefined,
  pics: ArticlePair[],
  caps: string[]
): void {
  if (kind === 'caption' && pics.length) {
    caps.push(pair.block.id);
    for (const side of ['source', 'translation'] as const) {
      pair[side].firstElementChild!.id = `article-${side}-${pair.block.id}`;
      const ids = caps.map(k => `article-${side}-${k}`).join(' ');
      pics.forEach(pic => pic[side].querySelector('img')?.setAttribute('aria-describedby', ids));
    }
  } else if (kind === 'image') {
    if (caps.length) {
      pics.length = caps.length = 0;
    }
    pics.push(pair);
  } else {
    pics.length = caps.length = 0;
  }
}

function addArticleRow(
  owner: Document,
  doc: DocumentInfo,
  links: ReturnType<typeof createLinkHandler>,
  sheet: HTMLElement,
  id: string,
  text: string,
  format?: ArticleBlock
): HTMLElement {
  const row = owner.createElement('div');
  row.className = 'web-reading-row';
  row.dataset.anchor = id;
  if (format) {
    row.dataset.kind = format.kind;
  }
  row.append(
    articleContent(owner, format, text, {
      docId: doc.id,
      anchor: id,
      sourceUrl: doc.url,
      bookPage: doc.sectionPage,
      onLink: (link, addr) => links.wire(link, addr, format?.kind)
    })
  );
  sheet.append(row);
  return row;
}

function appendParagraphRows(
  owner: Document,
  doc: DocumentInfo,
  page: number,
  original: HTMLElement,
  translated: HTMLElement,
  pairs: Map<string, ArticlePair>,
  links: ReturnType<typeof createLinkHandler>
): void {
  const section = doc.book?.sections[page - 1];
  const pics: ArticlePair[] = [];
  const caps: string[] = [];
  let sectionTitle = '';
  for (const [index, paragraph] of (doc.paragraphs || []).entries()) {
    if (!paragraph.trim()) {
      continue;
    }
    const id = 'p-' + (index + 1);
    const format = doc.articleLayout?.[id];
    if (format && /^h[1-6]$/.test(format.kind) && paragraph !== doc.title) {
      sectionTitle = paragraph.slice(0, 160);
    }
    const place =
      section && section.title !== sectionTitle
        ? [section.title, sectionTitle].filter(Boolean).join(' · ')
        : sectionTitle;
    const keep = preservesArticleSource(format, paragraph);
    const pair: ArticlePair = {
      block: {
        id,
        text: paragraph,
        label: place || label('Paragraph ' + (index + 1), '第 ' + (index + 1) + ' 段')
      },
      source: addArticleRow(owner, doc, links, original, id, paragraph, format),
      translation: addArticleRow(
        owner,
        doc,
        links,
        translated,
        id,
        keep ? paragraph : '',
        keep ? format : format && { kind: format.kind }
      )
    };
    linkFigureCaptions(pair, format?.kind, pics, caps);
    pairs.set(id, pair);
  }
}

function populateArticle(
  opts: ArticleOptions,
  owner: Document,
  page: number,
  original: HTMLElement,
  translated: HTMLElement,
  pairs: Map<string, ArticlePair>,
  links: ReturnType<typeof createLinkHandler>
): void {
  const { doc } = opts;
  if (links.originalUrl) {
    const textContent =
      doc.book && openStaxLocation(doc.url)
        ? label('Access for free at OpenStax', '在 OpenStax 免费阅读原文')
        : label('Original webpage', '原网页');
    for (const sheet of [original, translated]) {
      sheet.append(
        Object.assign(owner.createElement('a'), {
          className: 'web-reading-source',
          href: links.originalUrl.href,
          rel: 'noopener noreferrer',
          target: '_blank',
          textContent
        })
      );
    }
  }
  appendParagraphRows(owner, doc, page, original, translated, pairs, links);
  for (const sheet of [original, translated]) {
    if (!pairs.size) {
      sheet.append(
        el('p', 'web-reading-empty', label('No article text was captured.', '未能提取文章正文。'))
      );
    }
    if (doc.book && opts.onBookSection) {
      sectionFooter(sheet, doc, page, opts.onBookSection);
    }
  }
}

function observeRowHeights(
  pairs: Map<string, ArticlePair>,
  original: HTMLElement,
  win: Window,
  onResize?: () => void
) {
  let frame = 0;
  const sync = (): void => {
    frame = 0;
    const heights = Array.from(
      pairs.values(),
      p =>
        [
          p,
          Math.max(
            pairBody(p.source).getBoundingClientRect().height,
            pairBody(p.translation).getBoundingClientRect().height
          )
        ] as const
    );
    for (const [p, h] of heights) {
      p.source.style.minHeight = p.translation.style.minHeight = h + 'px';
    }
    annotationLayoutChanged(original);
    onResize?.();
  };
  const observer = new ResizeObserver(() => {
    if (!frame) {
      frame = win.requestAnimationFrame(sync);
    }
  });
  for (const p of pairs.values()) {
    observer.observe(pairBody(p.source));
    observer.observe(pairBody(p.translation));
  }
  return {
    sync,
    dispose: () => {
      observer.disconnect();
      win.cancelAnimationFrame(frame);
    }
  };
}

function clipPair(id: string, pair: ArticlePair, range: Range, side: ReadingSide) {
  const text = side === 'source' ? pair.block.text : pair.block.translation || '';
  const clipped = selectedArticleText(range, pairBody(pair[side]), text);
  if (!clipped) {
    return undefined;
  }
  const aligned = pairSelection(
    pair.block,
    clipped.text,
    side === 'source' ? 'original' : 'translated',
    clipped.offset
  );
  return {
    excerpt: clipped.text.trim(),
    segment: { id, ...aligned, offset: clipped.offset, ranges: [clipped.range] }
  };
}

function readSheetSelection(
  doc: DocumentInfo,
  page: number,
  pairs: ReadonlyMap<string, ArticlePair>,
  win: Window,
  sheet: HTMLElement,
  side: ReadingSide
): SelectionHit | undefined {
  const sel = win.getSelection();
  if (!sel?.rangeCount || sel.isCollapsed || !sel.toString().trim()) {
    return undefined;
  }
  const range = sel.getRangeAt(0);
  if (!sheet.contains(range.startContainer) || !sheet.contains(range.endContainer)) {
    return undefined;
  }
  const segments: SelectionSegment[] = [];
  const excerpts: string[] = [];
  for (const [id, pair] of pairs) {
    const skip =
      (side === 'translation' && !pair.block.translation) ||
      doc.articleLayout?.[id]?.kind === 'image';
    const hit = skip ? undefined : clipPair(id, pair, range, side);
    if (hit) {
      excerpts.push(hit.excerpt);
      segments.push(hit.segment);
    }
  }
  const first = segments[0];
  if (!first) {
    return undefined;
  }
  const text = excerpts.join('\n\n');
  const context = segments.map(p => pairs.get(p.id)!.block.text).join('\n\n');
  const firstBlock = pairs.get(first.id)!.block;
  let sourceOffset = first.offset;
  if (side !== 'source') {
    const idx = firstBlock.text.indexOf(first.original);
    sourceOffset =
      idx >= 0 && firstBlock.text.indexOf(first.original, idx + 1) < 0 ? idx : undefined;
  }
  return {
    id: first.id,
    text,
    sourceText: context,
    context,
    segments,
    sourceQuote: side === 'source' ? text : segments.map(p => p.original).join('\n\n'),
    sourceOffset,
    translatedOffset: side === 'translation' ? first.offset : undefined,
    page,
    rect: segments.at(-1)!.ranges[0].getClientRects()[0] ?? range.getBoundingClientRect(),
    side,
    label: firstBlock.label!
  };
}

export function renderArticle(opts: ArticleOptions): PageView {
  const { doc, translations = {}, targetLanguage = DEFAULT_TARGET_LANGUAGE, zoom = 1 } = opts;
  const owner = opts.sourceEl.ownerDocument;
  const win = owner.defaultView!;
  const events = new AbortController();
  const pairs = new Map<string, ArticlePair>();
  const isAbstract = doc.kind === 'abstract';
  const page = isAbstract ? 1 : (doc.sectionPage ?? 1);
  let selection: ReturnType<typeof createArticleSelection> | undefined;
  let selectionFrame = 0;

  const original = createSheet(owner, 'source', isAbstract, targetLanguage, zoom);
  const translated = createSheet(owner, 'translation', isAbstract, targetLanguage, zoom);
  opts.sourceEl.replaceChildren(original);
  opts.translationEl.replaceChildren(translated);
  let disposeChrome: (() => void) | undefined;
  if (isAbstract) {
    disposeChrome = populateAbstract(opts, original, translated, pairs);
  } else {
    populateArticle(
      opts,
      owner,
      page,
      original,
      translated,
      pairs,
      createLinkHandler(opts, page, events.signal, id => selection?.locate(id) ?? false)
    );
  }

  const pages = isAbstract ? null : original.closest<HTMLElement>('.pages');
  const regions =
    pages && pairs.size && opts.onRegion
      ? articleRegionPicker(
          doc,
          page,
          pages,
          original,
          translated,
          events.signal,
          opts.onRegion,
          opts.canContinueRegion
        )
      : undefined;
  const rowHeights = isAbstract
    ? undefined
    : observeRowHeights(pairs, original, win, () => regions?.refresh());
  selection = createArticleSelection({
    pairs,
    win,
    onAmbiguousQuote: opts.onAmbiguousQuote,
    regions
  });

  const connectSheet = (sheet: HTMLElement, side: ReadingSide): void => {
    let last = '';
    const listen = { signal: events.signal };
    const hover = (id: string) => {
      if (id !== last) {
        selection!.toggle(last, 'is-linked', false);
        last = id;
        selection!.toggle(last, 'is-linked', true);
      }
    };
    const schedule = () => {
      win.cancelAnimationFrame(selectionFrame);
      selectionFrame = win.requestAnimationFrame(() => {
        const hit = readSheetSelection(doc, page, pairs, win, sheet, side);
        if (hit) {
          opts.onSelect(hit);
        }
      });
    };
    sheet.addEventListener(
      'pointerover',
      e => {
        const node = e.target instanceof Element ? e.target : (e.target as Node).parentElement;
        const row = node?.closest<HTMLElement>('[data-anchor]');
        hover(row && sheet.contains(row) ? row.dataset.anchor || '' : '');
      },
      listen
    );
    sheet.addEventListener('pointerleave', () => hover(''), listen);
    sheet.addEventListener('pointerup', schedule, listen);
    owner.addEventListener(
      'keyup',
      e => {
        const inSheet = sheet.contains(win.getSelection()?.focusNode ?? null);
        const inOverlay =
          e.target instanceof Element && Boolean(e.target.closest('#card, #rail, dialog'));
        if ((e.shiftKey || e.key === 'Shift') && inSheet && !inOverlay) {
          schedule();
        }
      },
      listen
    );
  };
  connectSheet(original, 'source');
  connectSheet(translated, 'translation');

  let pending = new Set<string>();
  const failed = new Set<string>();
  function missingLabel(busy: boolean, rejected: boolean): string {
    if (busy) {
      return researchText.translatingRow();
    }
    return rejected
      ? label('Untranslated passage', '此段未翻译')
      : label('Awaiting translation', '待翻译');
  }
  function setTranslations(values: Record<string, string>, overwrite = false): void {
    for (const [id, { block, translation }] of pairs) {
      if (!isAbstract && preservesArticleSource(doc.articleLayout?.[id], block.text)) {
        block.translation = block.text;
        continue;
      }
      const candidate = values[id]?.trim();
      const supplied =
        candidate &&
        retainsArticleLiterals(candidate, articleLiterals(doc.articleLayout?.[id], block.text))
          ? candidate
          : undefined;
      if (supplied) {
        pending.delete(id);
        failed.delete(id);
      }
      block.translation = overwrite
        ? (supplied ?? block.translation)
        : block.translation || supplied;
      const busy = !block.translation && pending.has(id);
      translation.classList.toggle('is-untranslated', !block.translation);
      translation.classList.toggle('is-translating', busy);
      const rendered = block.translation || missingLabel(busy, failed.has(id));
      const body = pairBody(translation);
      if (body.textContent !== rendered) {
        body.textContent = rendered;
      }
    }
    rowHeights?.sync();
    selection!.refresh();
  }
  setTranslations(translations);

  const view: PageView = {
    blocks: Array.from(pairs.values(), p => p.block),
    highlight: selection.highlight,
    select: selection.select,
    locate: selection.locate,
    setTranslations,
    markTranslationFailed(id) {
      failed.add(id);
      pending.delete(id);
      setTranslations({});
    },
    setPendingBlocks(ids) {
      pending = new Set(ids);
      setTranslations({});
    },
    ...(regions && {
      beginRegion: (attach?: boolean) => regions.begin(attach),
      cancelRegion: () => regions.end(),
      reopenRegion: (id: string, receive?: RegionAction) => regions.reopen(id, receive)
    }),
    sourceRect: id => pairs.get(id)?.source.getBoundingClientRect() ?? regions?.rect(id) ?? null,
    dispose() {
      events.abort();
      rowHeights?.dispose();
      win.cancelAnimationFrame(selectionFrame);
      selection!.dispose();
      disposeChrome?.();
    }
  };
  return withAnnotationSurface(view, {
    original,
    blocks: () => view.blocks,
    signal: events.signal,
    panes: (['source', 'translation'] as const).map(side => ({
      side,
      host: side === 'source' ? original : translated,
      ranges(id: string, quote: string, offset?: number) {
        const pair = pairs.get(id);
        const range = pair && rangeForPairQuote(pair, side, quote, offset);
        return range ? [range] : [];
      }
    }))
  });
}
