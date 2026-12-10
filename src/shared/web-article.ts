import { normalizeDoi } from './academic-utils.js';
import { AppError } from './errors.js';

type ArticleKind =
  | 'p'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'pre'
  | 'quote'
  | 'list'
  | 'caption'
  | 'image'
  | 'equation'
  | 'table'
  | 'byline'
  | 'notes';
export interface ArticleSpan {
  start: number;
  end: number;
  kind: 'link' | 'code' | 'math' | 'em' | 'strong';
  value?: string;
  literal?: true;
}
export interface ArticleBlock {
  kind: ArticleKind;
  ids?: string[];
  spans?: ArticleSpan[];
  image?: { url: string; alt: string };
  cells?: string[][];
}
export function articleLiterals(format: ArticleBlock | undefined, text: string): string[] {
  return (format?.spans ?? [])
    .filter(span => span.literal || span.kind === 'code' || span.kind === 'math')
    .map(span => text.slice(span.start, span.end))
    .filter(Boolean);
}

export function retainsArticleLiterals(value: string, literals: readonly string[]): boolean {
  const counts = new Map<string, number>();
  for (const term of literals) {
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return [...counts].every(([term, count]) => value.split(term).length - 1 >= count);
}
export type ArticleLayout = Record<string, ArticleBlock>;
export interface ArticleMeta {
  paperTitle?: string;
  authors?: string;
  venue?: string;
  year?: string;
  doi?: string;
  publisher?: string;
  abstract?: string;
  pdfUrl?: string;
}
export interface WebArticle extends ArticleMeta {
  url: string;
  title: string;
  paragraphs: string[];
  articleLayout?: ArticleLayout;
}

export function articleUrl(value: string | undefined, base?: string): URL | undefined {
  if (!value || value.length > 8192) {
    return;
  }
  const url = base ? URL.parse(value, base) : URL.parse(value);
  if (url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) {
    return url;
  }
  return undefined;
}

/** The live DOM and the inert server parser use the same walk, so both give a quote the same paragraph ID. */
export interface ArticleTree<N> {
  tag(node: N): string;
  attr(node: N, key: string): string | null;
  children(node: N): Iterable<N>;
  text(node: N): string;
  invisible?(node: N): boolean;
  contains?(parent: N, child: N): boolean;
}

const excludedTags = new Set(
  'nav aside footer form button input textarea select script style noscript template svg canvas iframe dialog'.split(
    ' '
  )
);
const excludedRoles = new Set([
  'navigation',
  'dialog',
  'banner',
  'contentinfo',
  'search',
  'complementary'
]);
const excludedIds = new Set(['searchbox', 'rtd-search-form', 'side-nav', 'nav-tree', 'msearchbox']);
const excludedClassRe =
  /^(?:ltx_author_notes|ltx_note_outer|ltx_page_footer|sr-only|visually-hidden|screen-reader-text|share-buttons|social-share|sphinxsidebar|wy-nav-side|wy-nav-top|wy-breadcrumbs|rst-versions|bd-sidebar|bd-toc|headerlink|toctree-wrapper|prev-next-area|navpath)$/;
const blocks = new Set(
  'body article main section header div p h1 h2 h3 h4 h5 h6 pre li dt dd figcaption blockquote tr'.split(
    ' '
  )
);
const headMetaTags = new Set(['base', 'title', 'meta']);
const documentRootTags = new Set(['#document', 'html', 'body']);
const metaAuthorKeys = ['citation_author', 'dc.creator', 'dcterms.creator'] as const;
const metaAbstractKeys = [
  'citation_abstract',
  'dcterms.abstract',
  'dc.description',
  'description',
  'og:description'
] as const;
const metaDoiKeys = ['citation_doi', 'dc.identifier'] as const;
const metaDateKeys = [
  'citation_publication_date',
  'citation_date',
  'citation_online_date',
  'dc.date',
  'dcterms.issued',
  'article:published_time'
] as const;
const metaAuthorKeySet = new Set<string>(metaAuthorKeys);
const metaAbstractKeySet = new Set<string>(metaAbstractKeys);
const metaDoiKeySet = new Set<string>(metaDoiKeys);
const metaDateKeySet = new Set<string>(metaDateKeys);

const clean = (value: string): string => value.replace(/\s+/g, ' ').trim();
const nodeClasses = <N>(node: N, tree: ArticleTree<N>): string[] =>
  (tree.attr(node, 'class') || '').toLowerCase().split(/\s+/);

function isIgnoredAttr<N>(node: N, tree: ArticleTree<N>, found: string[]): boolean {
  const editable = tree.attr(node, 'contenteditable');
  return (
    excludedRoles.has((tree.attr(node, 'role') || '').toLowerCase()) ||
    excludedIds.has((tree.attr(node, 'id') || '').toLowerCase()) ||
    tree.attr(node, 'hidden') !== null ||
    tree.attr(node, 'inert') !== null ||
    tree.attr(node, 'aria-hidden') === 'true' ||
    tree.attr(node, 'data-dsh-paper-reader') !== null ||
    (editable !== null && editable !== 'false') ||
    found.some(c => excludedClassRe.test(c)) ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(
      tree.attr(node, 'style') || ''
    ) ||
    Boolean(tree.invisible?.(node))
  );
}

const isExcluded = <N>(node: N, tree: ArticleTree<N>): boolean =>
  excludedTags.has(tree.tag(node)) || isIgnoredAttr(node, tree, nodeClasses(node, tree));

const isGraphicNode = <N>(node: N, tree: ArticleTree<N>): boolean =>
  tree.tag(node) === 'img' ||
  (tree.tag(node) === 'object' && (tree.attr(node, 'type') || '').startsWith('image/'));

function resolveGraphic<N>(
  node: N,
  tree: ArticleTree<N>,
  base: string
): { url: string; alt: string } | undefined {
  if (!isGraphicNode(node, tree)) {
    return undefined;
  }
  const rawSrc =
    tree.attr(node, 'data-src') ||
    tree.attr(node, tree.tag(node) === 'object' ? 'data' : 'src') ||
    '';
  const src = articleUrl(rawSrc, base);
  if (
    !src ||
    tree.attr(node, 'role') === 'presentation' ||
    ['0', '1'].includes(tree.attr(node, 'width') || '') ||
    ['0', '1'].includes(tree.attr(node, 'height') || '')
  ) {
    return undefined;
  }
  return { url: src.href, alt: clean(tree.attr(node, 'alt') || '').slice(0, 1024) };
}

// WHY: Publishers often wrap figure images in a zoom/lightbox <button>; traverse only pure media wrappers.
function isMediaWrapperButton<N>(
  button: N,
  tree: ArticleTree<N>,
  base: string,
  inFigure: boolean
): boolean {
  let hasMedia = false;
  let hasAltMedia = false;
  let hasVisibleText = false;
  const scan = (node: N, depth: number): void => {
    if (depth > 8 || hasVisibleText) {
      return;
    }
    const name = tree.tag(node);
    if (name === '#text') {
      hasVisibleText = Boolean(clean(tree.text(node)));
      return;
    }
    if (name === 'source' || isExcluded(node, tree)) {
      return;
    }
    const graphic = resolveGraphic(node, tree, base);
    if (graphic) {
      hasMedia = true;
      hasAltMedia = hasAltMedia || Boolean(graphic.alt);
      return;
    }
    for (const child of tree.children(node)) {
      scan(child, depth + 1);
    }
  };
  for (const child of tree.children(button)) {
    scan(child, 1);
  }
  return !hasVisibleText && hasMedia && (inFigure || hasAltMedia);
}

function articleRootRank<N>(node: N, tree: ArticleTree<N>, found: string[]): number {
  const name = tree.tag(node);
  if (name === 'article') {
    return 5;
  }
  if (tree.attr(node, 'itemprop') === 'articleBody' || found.includes('article')) {
    return 4;
  }
  if (name === 'main' || tree.attr(node, 'role') === 'main') {
    return 3;
  }
  return name === 'body' ? 1 : 0;
}

function createMetaCollector<N>(tree: ArticleTree<N>) {
  const single = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const first = (...keys: string[]) => keys.map(k => single.get(k)).find(Boolean);

  function collect(node: N): void {
    const key = (tree.attr(node, 'name') || tree.attr(node, 'property') || '').trim().toLowerCase();
    const raw = tree.attr(node, 'content');
    if (!key || !raw) {
      return;
    }
    const value = metaAbstractKeySet.has(key)
      ? raw
          .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
          .replace(/\r\n?/g, '\n')
          .trim()
      : clean(raw);
    if (!value) {
      return;
    }
    if (metaAuthorKeySet.has(key)) {
      const list = lists.get(key) ?? [];
      if (!list.some(entry => entry.toLowerCase() === value.toLowerCase())) {
        list.push(value);
      }
      lists.set(key, list);
      return;
    }
    if (single.has(key)) {
      return;
    }
    if (metaDoiKeySet.has(key)) {
      const doi = normalizeDoi(value, { strict: true });
      if (doi) {
        single.set(key, doi);
      }
      return;
    }
    if (metaDateKeySet.has(key)) {
      const year = value.match(/(?:^|\D)(1[5-9]\d{2}|20\d{2}|21\d{2})(?:\D|$)/)?.[1];
      if (year) {
        single.set(key, year);
      }
      return;
    }
    single.set(key, value);
  }

  function finish(base: string): ArticleMeta {
    const authorList = metaAuthorKeys.map(k => lists.get(k)).find(list => list?.length);
    const fields: [keyof ArticleMeta, string | undefined][] = [
      ['paperTitle', first('citation_title', 'dc.title')],
      ['authors', authorList?.length ? authorList.join('; ') : first('author')],
      [
        'venue',
        first(
          'citation_journal_title',
          'citation_conference_title',
          'citation_inbook_title',
          'citation_book_title',
          'citation_technical_report_institution'
        )
      ],
      ['year', first(...metaDateKeys)],
      ['doi', first(...metaDoiKeys)],
      ['publisher', first('citation_publisher', 'dc.publisher', 'dcterms.publisher')],
      ['abstract', first(...metaAbstractKeys)],
      ['pdfUrl', articleUrl(first('citation_pdf_url'), base)?.href]
    ];
    const meta: ArticleMeta = {};
    for (const [k, v] of fields) {
      if (v) {
        meta[k] = v;
      }
    }
    return meta;
  }

  return { collect, finish };
}

function scanDocument<N>(
  root: N,
  tree: ArticleTree<N>,
  address: string,
  fallbackTitle: string,
  findRoot = true
): { articleRoot: N; base: string; pageTitle: string; meta: ArticleMeta } {
  const { tag, attr, children } = tree;
  const collector = createMetaCollector(tree);
  // WHY: Pre-scoped element roots (e.g. a book chapter container) must not be overridden by nested <article> callouts.
  const searchRoot = findRoot && documentRootTags.has(tag(root));
  let articleRoot = root;
  let rank = 0;
  let documentBase: string | undefined;
  let pageTitle = fallbackTitle;

  function considerRoot(node: N): void {
    if (!searchRoot) {
      return;
    }
    const candidate = articleRootRank(node, tree, nodeClasses(node, tree));
    if (candidate > rank) {
      rank = candidate;
      articleRoot = node;
    }
  }

  function find(node: N, depth: number): void {
    const name = tag(node);
    if (depth > 150 || name === '#text') {
      return;
    }
    if (name === 'base' && !documentBase) {
      documentBase = articleUrl(attr(node, 'href') || '', address)?.href;
    }
    if (name === 'title' && !pageTitle) {
      pageTitle = clean(tree.text(node));
    }
    if (name === 'meta') {
      collector.collect(node);
      return;
    }
    if (name === 'head') {
      for (const child of children(node)) {
        if (headMetaTags.has(tag(child))) {
          find(child, depth + 1);
        }
      }
      return;
    }
    if (isExcluded(node, tree)) {
      return;
    }
    considerRoot(node);
    for (const child of children(node)) {
      find(child, depth + 1);
    }
  }

  find(root, 0);
  const base = documentBase || address;
  return { articleRoot, base, pageTitle, meta: collector.finish(base) };
}

export function extractArticleMeta<N>(root: N, tree: ArticleTree<N>, address: string): ArticleMeta {
  return scanDocument(root, tree, address, '', false).meta;
}

function splitLines(text: string, limit: number): string[] {
  const chunks: string[] = [];
  let buf = '';
  const flush = () => {
    if (buf) {
      chunks.push(buf);
      buf = '';
    }
  };
  for (const line of text.split('\n')) {
    if (line.length > limit) {
      flush();
      for (let i = 0; i < line.length; i += limit) {
        chunks.push(line.slice(i, i + limit));
      }
      continue;
    }
    const next = buf ? buf + '\n' + line : line;
    if (next.length > limit) {
      flush();
      buf = line;
    } else {
      buf = next;
    }
  }
  flush();
  return chunks;
}

function splitTableRows(cells: string[][], limit: number): string[][][] {
  const groups: string[][][] = [];
  const maxCols = Math.max(1, Math.floor(limit / 2));
  let cur: string[][] = [];
  let curLen = 0;
  for (const rawRow of cells) {
    let row = rawRow.length > maxCols ? rawRow.slice(0, maxCols) : rawRow;
    if (!row.some(Boolean)) {
      continue;
    }
    let rowText = row.join('\t');
    if (rowText.length > limit) {
      const cap = Math.max(1, Math.floor((limit - row.length + 1) / Math.max(1, row.length)));
      row = row.map(c => c.slice(0, cap));
      rowText = row.join('\t');
    }
    if (cur.length && curLen + rowText.length + 1 > limit) {
      groups.push(cur);
      cur = [];
      curLen = 0;
    }
    cur.push(row);
    curLen += rowText.length + (cur.length > 1 ? 1 : 0);
  }
  if (cur.length) {
    groups.push(cur);
  }
  return groups;
}

function plainText<N>(node: N, tree: ArticleTree<N>, depth = 0): string {
  const name = tree.tag(node);
  if (depth > 150 || name === 'annotation' || name === 'annotation-xml') {
    return '';
  }
  if (name === '#text') {
    return tree.text(node);
  }
  if (isExcluded(node, tree)) {
    return '';
  }
  if (name === 'br') {
    return '\n';
  }
  return Array.from(tree.children(node), child => plainText(child, tree, depth + 1)).join('');
}

// Some publishers provide presentation MathML without a TeX alternative.
function presentationTex<N>(node: N, tree: ArticleTree<N>, depth = 0): string | undefined {
  if (depth > 100) {
    return undefined;
  }
  const tag = tree.tag(node);
  if (tag === '#text') {
    return tree.text(node).trim() ? undefined : '';
  }
  if (tag === 'annotation' || tag === 'annotation-xml') {
    return '';
  }
  if (['mi', 'mn', 'mo'].includes(tag)) {
    const token = plainText(node, tree).trim();
    return /^[\p{L}\p{N}\p{Sm}()[\].,|!:;′−+*-]+$/u.test(token) ? token : undefined;
  }
  const children = Array.from(tree.children(node), child =>
    presentationTex(child, tree, depth + 1)
  );
  if (children.some(child => child === undefined)) {
    return undefined;
  }
  const parts = children.filter(Boolean);
  if (['math', 'semantics', 'mrow', 'mstyle'].includes(tag)) {
    return parts.join(' ');
  }
  if (tag === 'msqrt') {
    return '\\sqrt{' + parts.join(' ') + '}';
  }
  return scriptedTex(tag, parts);
}

function scriptedTex(tag: string, parts: (string | undefined)[]): string | undefined {
  if (parts.length === 2) {
    const [a, b] = parts;
    if (tag === 'mfrac') {
      return '\\frac{' + a + '}{' + b + '}';
    }
    if (tag === 'msup') {
      return '{' + a + '}^{' + b + '}';
    }
    if (tag === 'msub') {
      return '{' + a + '}_{' + b + '}';
    }
    if (tag === 'mroot') {
      return '\\sqrt[' + b + ']{' + a + '}';
    }
  }
  if (tag === 'msubsup' && parts.length === 3) {
    return '{' + parts[0] + '}_{' + parts[1] + '}^{' + parts[2] + '}';
  }
  return undefined;
}

function extractTableCells<N>(tableNode: N, tree: ArticleTree<N>): string[][] {
  const cells: string[][] = [];
  const collectRows = (row: N): void => {
    const name = tree.tag(row);
    if (name === 'tr') {
      const values = Array.from(tree.children(row))
        .filter(cell => ['th', 'td'].includes(tree.tag(cell)))
        .map(cell => clean(plainText(cell, tree)));
      if (values.some(Boolean)) {
        cells.push(values);
      }
      return;
    }
    if (['tbody', 'thead', 'tfoot', 'table'].includes(name)) {
      for (const child of tree.children(row)) {
        collectRows(child);
      }
    }
  };
  collectRows(tableNode);
  return cells;
}

function resolveBlockKind(name: string, found: string[], kind: ArticleKind): ArticleKind {
  if (/^h[1-6]$/.test(name)) {
    return name as ArticleKind;
  }
  if (name === 'figcaption') {
    return 'caption';
  }
  if (name === 'blockquote') {
    return 'quote';
  }
  if (name === 'li') {
    return 'list';
  }
  if (
    found.includes('ltx_equation') ||
    found.includes('ltx_eqn_row') ||
    ((name === 'div' || name === 'p') && found.includes('math'))
  ) {
    return 'equation';
  }
  return found.includes('ltx_authors') || found.includes('author') ? 'byline' : kind;
}

const sourceLiteral = (span?: Pick<ArticleSpan, 'kind' | 'literal'>) =>
  span?.kind === 'code' || span?.literal ? { literal: true as const } : {};

function resolveInlineSpan<N>(
  node: N,
  name: string,
  address: string,
  base: string,
  tree: ArticleTree<N>,
  current: Pick<ArticleSpan, 'kind' | 'value' | 'literal'> | undefined
): Pick<ArticleSpan, 'kind' | 'value' | 'literal'> | undefined {
  if (name === 'a') {
    const literal = sourceLiteral(current);
    const href = tree.attr(node, 'href') || '';
    const localAnchor = href.startsWith('#') && href.length > 1 && href.length <= 256;
    const link = !address && localAnchor ? undefined : articleUrl(href, base);
    if (link) {
      return { kind: 'link', value: link.href, ...literal };
    }
    return localAnchor ? { kind: 'link', value: href, ...literal } : current;
  }
  if (current) {
    return name === 'code' ? { ...current, literal: true } : current;
  }
  if (name === 'b' || name === 'strong') {
    return { kind: 'strong' };
  }
  if (name === 'code') {
    return { kind: 'code' };
  }
  return name === 'em' || name === 'i' ? { kind: 'em' } : undefined;
}

function resolveArticleTitle(
  title: string,
  pageTitle: string,
  paperTitle: string | undefined,
  h1Count: number,
  address: string
): string {
  if (h1Count > 1 && !paperTitle && pageTitle) {
    if (title && pageTitle.toLowerCase().startsWith(title.toLowerCase())) {
      const tail = pageTitle
        .slice(title.length)
        .match(/^(?:\s*:\s+|\s+-\s+|\s*[—–|]\s*)(.+)$/)?.[1]
        ?.trim();
      if (tail) {
        return tail;
      }
    }
    return pageTitle;
  }
  return title || paperTitle || pageTitle || articleUrl(address)?.hostname || 'Document';
}

const isHeadingPermalink = <N>(node: N, kind: ArticleKind, tree: ArticleTree<N>): boolean =>
  tree.tag(node) === 'a' &&
  /^h[1-6]$/.test(kind) &&
  Boolean(tree.attr(node, 'href')?.startsWith('#')) &&
  /^[#¶§🔗]+$/u.test(clean(plainText(node, tree)));

export function extractArticle<N>(
  root: N,
  tree: ArticleTree<N>,
  address: string,
  fallbackTitle: string,
  picked?: N,
  limits?: { maxBlocks?: number; maxChars?: number; maxBlockChars?: number }
): { article: WebArticle; index: number } {
  const { tag, attr, children } = tree;
  const maxBlocks = limits?.maxBlocks ?? 4000;
  const maxChars = limits?.maxChars ?? 1_000_000;
  const maxBlockChars = limits?.maxBlockChars ?? 24_000;
  const { articleRoot, base, pageTitle, meta } = scanDocument(root, tree, address, fallbackTitle);
  const paragraphs: string[] = [];
  const layout: ArticleLayout = {};
  let ids: string[] = [];
  let parts: { text: string; span?: Pick<ArticleSpan, 'kind' | 'value' | 'literal'> }[] = [];
  let containsPick = false;
  let pickedIndex = -1;
  let h1Count = 0;
  let title = '';
  let current: ArticleKind = 'p';
  let total = 0;

  function add(text: string, info: ArticleBlock, spans: ArticleSpan[] = []): void {
    if (!text.trim()) {
      return;
    }
    total += text.length;
    if (total > maxChars || paragraphs.length >= maxBlocks || text.length > maxBlockChars) {
      throw new Error('This article is too long to open in the reader.');
    }
    const index = paragraphs.length;
    if (containsPick) {
      pickedIndex = index;
    }
    paragraphs.push(text);
    if (ids.length) {
      info.ids = [...new Set(ids)].slice(0, 80);
    }
    if (spans.length) {
      info.spans = spans;
    }
    if (info.kind !== 'p' || info.ids || info.spans) {
      layout['p-' + (index + 1)] = info;
    }
    if (info.kind === 'h1') {
      h1Count++;
      title = title || text;
    }
    ids = [];
    containsPick = false;
  }

  function flush(): void {
    let value = '';
    let space = false;
    const spans: ArticleSpan[] = [];
    for (const part of parts) {
      const trimmed = clean(part.text);
      if (!trimmed) {
        if (part.text) {
          space = true;
        }
        continue;
      }
      if (value && (space || /^\s/.test(part.text))) {
        value += ' ';
      }
      const start = value.length;
      value += trimmed;
      if (part.span) {
        spans.push({ ...part.span, start, end: value.length });
      }
      space = /\s$/.test(part.text);
    }
    add(value, { kind: current }, spans);
    parts = [];
  }

  function emitPre(node: N): void {
    const code = plainText(node, tree)
      .replace(/^\n|\n$/g, '')
      .trimEnd();
    if (!code.trim()) {
      return;
    }
    const limit = Math.min(maxBlockChars, 20_000);
    for (const chunk of code.length <= limit ? [code] : splitLines(code, limit)) {
      if (chunk.trim()) {
        add(chunk, { kind: 'pre' });
      }
    }
  }

  function emitTable(node: N): void {
    const cells = extractTableCells(node, tree);
    if (!cells.length) {
      return;
    }
    for (const group of splitTableRows(cells, Math.min(maxBlockChars, 20_000))) {
      const text = group.map(row => row.join('\t')).join('\n');
      if (text.trim()) {
        add(text, { kind: 'table', cells: group });
      }
    }
  }

  function recordNodeMeta(node: N, name: string, found: string[]): void {
    const id = attr(node, 'id');
    const anchorName = name === 'a' ? attr(node, 'name') : null;
    if (id && id.length <= 256) {
      ids.push(id);
    }
    if (anchorName && anchorName.length <= 256 && anchorName !== id) {
      ids.push(anchorName);
    }
    if (node === picked) {
      containsPick = true;
    } else if (
      picked !== undefined &&
      (name === 'pre' || name === 'table' || name === 'math') &&
      tree.contains?.(node, picked) &&
      (name !== 'table' || !found.some(c => /ltx_eqn|ltx_equation/.test(c)))
    ) {
      containsPick = true;
    }
  }

  function visitLeaf(
    node: N,
    name: string,
    found: string[],
    inline: Pick<ArticleSpan, 'kind' | 'value' | 'literal'> | undefined
  ): boolean {
    if (name === 'br') {
      parts.push({ text: ' ' });
      return true;
    }
    if (isGraphicNode(node, tree)) {
      const graphic = resolveGraphic(node, tree, base);
      if (graphic) {
        add(graphic.alt || 'Illustration', { kind: 'image', image: graphic });
      }
      return true;
    }
    if (name === 'math') {
      const tex = attr(node, 'alttext')?.trim() || presentationTex(node, tree);
      parts.push({
        text: clean(plainText(node, tree)) || tex || '',
        span: tex && tex.length <= 4096 ? { kind: 'math', value: tex } : inline
      });
      return true;
    }
    if (name === 'pre') {
      emitPre(node);
      return true;
    }
    if (name === 'table' && !found.some(c => /ltx_eqn|ltx_equation/.test(c))) {
      emitTable(node);
      return true;
    }
    return false;
  }

  function visit(
    node: N,
    kind: ArticleKind,
    inline: Pick<ArticleSpan, 'kind' | 'value' | 'literal'> | undefined,
    depth: number,
    inFigure: boolean
  ): void {
    if (depth > 150) {
      return;
    }
    const name = tag(node);
    if (name === '#text') {
      containsPick = containsPick || node === picked;
      parts.push({ text: tree.text(node), span: inline });
      return;
    }
    const found = nodeClasses(node, tree);
    const skip =
      isIgnoredAttr(node, tree, found) ||
      (name === 'button'
        ? !isMediaWrapperButton(node, tree, base, inFigure)
        : excludedTags.has(name));
    if (skip || isHeadingPermalink(node, kind, tree)) {
      return;
    }
    const block = blocks.has(name);
    if (block || isGraphicNode(node, tree) || name === 'table') {
      flush();
    }
    recordNodeMeta(node, name, found);
    if (visitLeaf(node, name, found, inline)) {
      return;
    }
    const next = resolveBlockKind(name, found, kind);
    const nextInline = resolveInlineSpan(node, name, address, base, tree, inline);
    const previous = current;
    if (block) {
      current = next;
    }
    for (const child of children(node)) {
      visit(child, next, nextInline, depth + 1, inFigure || name === 'figure');
    }
    if (block) {
      flush();
      current = previous;
    }
  }

  visit(articleRoot, 'p', undefined, 0, false);
  flush();
  if (!paragraphs.length) {
    throw new AppError(
      400,
      address
        ? 'No visible article text was found on this page. Open the original webpage and use the browser extension.'
        : 'No readable text was found in this document.',
      { code: 'RESOURCE_UNREADABLE' }
    );
  }
  return {
    article: {
      url: address,
      title: resolveArticleTitle(title, pageTitle, meta.paperTitle, h1Count, address),
      paragraphs,
      articleLayout: layout,
      ...meta
    },
    index: pickedIndex
  };
}
