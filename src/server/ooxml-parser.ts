import { toSlug } from '../shared/doc-sharding.js';
import type { ArticleBlock } from '../shared/web-article.js';
import { fail } from './library-base.js';
import { cleanFilenameTitle } from './markdown-article.js';
import { extractRuns, isWordDel, openOoxml } from './ooxml-xml.js';
import type { BlockCollector, OoxmlPackage } from './ooxml-xml.js';
import { collect, first, type XmlNode } from './xml-tree.js';

export type { LocalMediaAsset } from './ooxml-xml.js';

const SKIP_PH = new Set(['sldnum', 'ftr', 'dt', 'hdr', 'sldimg']);
const SLIDE_TAGS = new Set(['p:sp', 'p:pic', 'a:tbl']);
const DOCX_TAGS = new Set(['w:p', 'w:tbl']);
const HEADINGS: readonly ArticleBlock['kind'][] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const DOCX_STYLES: readonly [RegExp, ArticleBlock['kind']][] = [
  [/^title$/i, 'h1'],
  [/^subtitle$/i, 'byline'],
  [/quote|blocktext/i, 'quote'],
  [/caption/i, 'caption'],
  [/list/i, 'list']
];
const isSlideNum = (n: XmlNode) =>
  n.tag === 'a:fld' && (n.attrs.type ?? '').toLowerCase() === 'slidenum';

function resolveSlidePaths(pkg: OoxmlPackage): string[] {
  const rels = pkg.rels('ppt/presentation.xml');
  const targets = collect(pkg.xml('ppt/presentation.xml'), 'p:sldId')
    .map(s => rels.get(s.attrs['r:id'] ?? '')?.target)
    .filter(t => t !== undefined);
  if (targets.length) {
    return [...new Set(targets)];
  }
  const num = (p: string) => Number(/(\d+)\.xml$/i.exec(p)?.[1] ?? 0);
  return pkg.archive
    .names()
    .filter(n => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => num(a) - num(b));
}

function slideParaKind(el: XmlNode, isBody: boolean, count: number): ArticleBlock['kind'] {
  const pPr = el.children.find(c => c.tag === 'a:pPr');
  if (first(pPr, 'a:buNone')) {
    return 'p';
  }
  const bullet = Boolean(first(pPr, 'a:buChar') || first(pPr, 'a:buAutoNum'));
  return bullet || (isBody && (count > 1 || /^[1-9]/.test(pPr?.attrs.lvl ?? ''))) ? 'list' : 'p';
}

function appendSlideShape(col: BlockCollector, shape: XmlNode, slideTitle: string): string {
  const ph = first(shape, 'p:ph');
  const phType = (ph?.attrs.type ?? '').toLowerCase();
  if (SKIP_PH.has(phType)) {
    return slideTitle;
  }
  const texts = collect(shape, 'a:p')
    .map(el => ({ el, text: extractRuns(el, 'a') }))
    .filter(p => p.text);
  const isTitle = phType === 'title' || phType === 'ctrtitle';
  const isBody = phType === 'body' || phType === 'obj' || (!phType && Boolean(ph?.attrs.idx));
  let title = slideTitle;
  for (const { el, text } of texts) {
    if (isTitle && !title) {
      title = text.slice(0, 160);
      col.add(text, { kind: 'h1' });
    } else {
      const kind = phType === 'subtitle' ? 'byline' : slideParaKind(el, isBody, texts.length);
      col.add(text, { kind });
    }
  }
  return title;
}

function parseSlide(pkg: OoxmlPackage, slidePath: string, index: number) {
  const roots = pkg.xml(slidePath);
  if (!roots.length) {
    return undefined;
  }
  const col = pkg.collector(slidePath);
  const body = first(roots, 'p:spTree') ?? roots;
  let title = '';
  for (const n of collect(body, SLIDE_TAGS, undefined, false)) {
    if (n.tag === 'p:pic') {
      col.addBlip('Slide illustration', first(n, 'a:blip'), first(n, 'p:cNvPr'));
    } else if (n.tag === 'a:tbl') {
      col.addTable(n, 'a');
    } else {
      title = appendSlideShape(col, n, title);
    }
  }
  const notes = [...col.rels.values()].find(r => r.type.endsWith('/notesSlide'))?.target;
  const noteParts = collect(pkg.xml(notes), 'p:sp')
    .filter(sp => !SKIP_PH.has((first(sp, 'p:ph')?.attrs.type ?? '').toLowerCase()))
    .flatMap(sp => collect(sp, 'a:p').map(p => extractRuns(p, 'a', true, isSlideNum)))
    .filter(Boolean);
  if (noteParts.length) {
    col.add(noteParts.join('\n\n'), { kind: 'notes' });
  }
  const fallback = `Slide ${index + 1}`;
  if (!col.paragraphs.length) {
    col.add(fallback, { kind: 'h1' });
  }
  if (!title && !/^(?:image|table|notes)$/.test(col.layout['p-1']?.kind ?? '')) {
    title = col.paragraphs[0].slice(0, 120);
  }
  return {
    title: title || fallback,
    paragraphs: col.paragraphs,
    articleLayout: col.layout
  };
}

export function parsePptxBuffer(bytes: Buffer, filename?: string) {
  const pkg = openOoxml(bytes);
  const slidePaths = resolveSlidePaths(pkg);
  if (!slidePaths.length) {
    fail('No slides were found in this PowerPoint file.', 415);
  }
  const slides = slidePaths.map((p, i) => parseSlide(pkg, p, i)).filter(s => s !== undefined);
  if (!slides.length) {
    fail('No readable slides were found in this PowerPoint file.', 415);
  }
  const firstTitle = slides[0].title;
  const docTitle =
    pkg.core.title || (firstTitle !== 'Slide 1' ? firstTitle : cleanFilenameTitle(filename));
  const bookSections = slides.map((s, i) => ({
    slug: `slide-${i + 1}`,
    title: s.title === `Slide ${i + 1}` ? s.title : `${i + 1}. ${s.title}`.slice(0, 160),
    chapterId: 'slides',
    chapterTitle: docTitle,
    url: ''
  }));
  const sections = bookSections.map((meta, i) => ({ ...slides[i], ...meta }));
  return {
    ...pkg.core,
    title: docTitle,
    sharded: { slug: toSlug(docTitle, 'slides'), sections, bookSections, anchorPages: {} },
    media: pkg.media
  };
}

function docxParagraphKind(pEl: XmlNode): ArticleBlock['kind'] {
  const pPr = pEl.children.find(c => c.tag === 'w:pPr');
  const style = (first(pPr, 'w:pStyle')?.attrs['w:val'] ?? '').trim();
  const h = /^(?:(?:heading|标题)\s*)?([1-6])$/i.exec(style);
  if (h) {
    return HEADINGS[Number(h[1]) - 1];
  }
  const byStyle = DOCX_STYLES.find(([re]) => re.test(style))?.[1];
  if (byStyle === 'h1' || byStyle === 'byline') {
    return byStyle;
  }
  const outline = first(pPr, 'w:outlineLvl')?.attrs['w:val'] ?? '';
  if (/^[0-5]$/.test(outline)) {
    return HEADINGS[Number(outline)];
  }
  return byStyle ?? (first(pPr, 'w:numPr') ? 'list' : 'p');
}

export function parseDocxBuffer(bytes: Buffer, filename?: string) {
  const pkg = openOoxml(bytes);
  const roots = pkg.xml('word/document.xml');
  if (!roots.length) {
    fail('This file does not contain a valid Word document.', 415);
  }
  const col = pkg.collector('word/document.xml');
  const body = first(roots, 'w:body') ?? roots;
  let firstTitle = '';
  for (const block of collect(body, DOCX_TAGS, isWordDel, false)) {
    if (block.tag === 'w:tbl') {
      col.addTable(block, 'w');
      continue;
    }
    const docPrs = collect(block, 'wp:docPr', isWordDel);
    collect(block, 'a:blip', isWordDel).forEach((b, i) =>
      col.addBlip('Document illustration', b, docPrs[i])
    );
    const kind = docxParagraphKind(block);
    const text = extractRuns(block, 'w', kind === 'p', isWordDel);
    if (text) {
      if (kind === 'h1' && !firstTitle) {
        firstTitle = text.slice(0, 250);
      }
      col.add(text, { kind });
    }
  }
  if (!col.paragraphs.length) {
    fail('No readable text was found in this document.', 415);
  }
  return {
    article: {
      ...pkg.core,
      url: '',
      title: pkg.core.title || firstTitle || cleanFilenameTitle(filename),
      paragraphs: col.paragraphs,
      articleLayout: col.layout
    },
    media: pkg.media
  };
}
