import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { shardArticle, shouldShardArticle, type ShardedBook } from '../shared/doc-sharding.js';
import { bookSlug } from '../shared/openstax.js';
import type { BookInfo, DocMetadata, DocumentInfo, OpenDocument } from '../shared/types.js';
import { articleUrl, type ArticleLayout, type WebArticle } from '../shared/web-article.js';
import { readArticleLayout } from './article-layout.js';
import { fail, hash, isRecord, writeOnce, type LibraryPort } from './library-base.js';
import { sanitizeDocMeta } from './library-meta.js';
import type { LocalMediaAsset } from './ooxml-parser.js';

interface ShardedBookInput extends DocMetadata {
  url?: string;
  title: string;
  sharded: ShardedBook;
  identityKey?: string;
  defaultPage?: number;
  fragment?: string;
  media?: ReadonlyMap<string, LocalMediaAsset>;
}

const MAX_SHARDED_CHARS = 16_000_000;
const cleanDocTitle = (raw: string): string =>
  raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 250) || 'Document';

async function writeLocalMedia(
  dir: string,
  layout: ArticleLayout,
  media?: ReadonlyMap<string, LocalMediaAsset>
): Promise<void> {
  if (!media?.size) {
    return;
  }
  let madeDir = false;
  for (const [anchor, block] of Object.entries(layout)) {
    const asset = block.kind === 'image' && block.image ? media.get(block.image.url) : undefined;
    if (!asset) {
      continue;
    }
    if (!madeDir) {
      await mkdir(dir, { recursive: true });
      madeDir = true;
    }
    await writeOnce(
      path.join(dir, anchor),
      Buffer.concat([Buffer.from(asset.mime + '\n', 'ascii'), asset.bytes])
    );
  }
}

function checkPreShardLayout(raw: unknown, count: number): ArticleLayout {
  if (!isRecord(raw)) {
    fail('Invalid article layout.');
  }
  for (const [key, value] of Object.entries(raw)) {
    if (
      !/^p-[1-9]\d{0,4}$/.test(key) ||
      Number(key.slice(2)) > count ||
      !isRecord(value) ||
      typeof value.kind !== 'string'
    ) {
      fail('Invalid article block.');
    }
    if (
      value.ids !== undefined &&
      (!Array.isArray(value.ids) || !value.ids.every(id => typeof id === 'string'))
    ) {
      fail('Invalid article anchors.');
    }
  }
  return raw as ArticleLayout;
}

export async function importShardedBook(
  library: LibraryPort,
  input: ShardedBookInput
): Promise<OpenDocument> {
  const { sharded } = input;
  if (!sharded.sections.length || !bookSlug(sharded.slug)) {
    fail('Invalid sharded book contents.');
  }
  const cleanTitle = cleanDocTitle(input.title);
  const parsedUrl = input.url ? articleUrl(input.url) : undefined;
  const safeUrl = parsedUrl ? parsedUrl.origin + parsedUrl.pathname + parsedUrl.search : undefined;
  const mediaKeys = input.media?.size ? [...input.media.keys()].sort() : undefined;
  const identity =
    input.identityKey ??
    JSON.stringify([
      safeUrl ?? '',
      cleanTitle,
      sharded.sections.map(s => [s.slug, s.paragraphs]),
      ...(mediaKeys ? [mediaKeys] : [])
    ]);
  const id = 'book-' + hash(identity);
  const documentsDir = path.join(library.root, 'documents');
  const sectionsDir = path.join(documentsDir, 'book-sections', id);
  await mkdir(sectionsDir, { recursive: true });

  const prepared = sharded.sections.map(section => {
    if (!bookSlug(section.slug) || !section.paragraphs.length) {
      fail('Invalid sharded book section.');
    }
    return {
      slug: section.slug,
      paragraphs: section.paragraphs,
      articleLayout: readArticleLayout(section.articleLayout, section.paragraphs)
    };
  });
  for (let i = 0; i < prepared.length; i++) {
    const section = prepared[i];
    await writeOnce(
      path.join(sectionsDir, hash(section.slug) + '.json'),
      JSON.stringify({ paragraphs: section.paragraphs, articleLayout: section.articleLayout })
    );
    await writeLocalMedia(
      path.join(library.root, 'article-images', id, String(i + 1)),
      section.articleLayout,
      input.media
    );
  }

  const book: BookInfo = {
    slug: sharded.slug,
    sections: sharded.bookSections,
    ...(Object.keys(sharded.anchorPages).length ? { anchorPages: sharded.anchorPages } : {})
  };
  const defaultPage = Math.max(1, Math.min(sharded.sections.length, input.defaultPage ?? 1));
  const catalog: DocumentInfo = {
    id,
    kind: 'web',
    title: cleanTitle,
    ...(safeUrl ? { url: safeUrl } : {}),
    ...sanitizeDocMeta({ ...input }),
    book,
    defaultPage,
    createdAt: new Date().toISOString()
  };
  library.storeCatalog(catalog);

  const fragment = input.fragment;
  const page =
    sharded.target?.page ??
    (fragment && Object.hasOwn(sharded.anchorPages, fragment)
      ? sharded.anchorPages[fragment]
      : defaultPage);
  const loaded = await library.bookSection(id, page);
  const anchor =
    sharded.target?.anchor ??
    (fragment &&
      Object.entries(loaded.articleLayout ?? {}).find(([, block]) =>
        block.ids?.includes(fragment)
      )?.[0]);
  return { doc: loaded, page, ...(anchor ? { anchor } : {}) };
}

export async function importShardedWebArticle(
  library: LibraryPort,
  input: Record<string, unknown>,
  url: URL,
  paragraphs: string[]
): Promise<OpenDocument> {
  let chars = 0;
  for (const p of paragraphs) {
    chars += p.length;
  }
  if (!paragraphs.length) {
    fail('The article is empty or too long.', 400, 'RESOURCE_UNREADABLE');
  }
  if (chars > MAX_SHARDED_CHARS) {
    fail('The article is empty or too long.', 400, 'RESOURCE_TOO_LARGE');
  }
  const articleLayout =
    input.articleLayout === undefined
      ? undefined
      : checkPreShardLayout(input.articleLayout, paragraphs.length);
  let targetIndex: number | undefined;
  if (input.anchor !== undefined) {
    if (typeof input.anchor !== 'string' || !/^p-[1-9]\d{0,4}$/.test(input.anchor)) {
      fail('Invalid article anchor.');
    }
    const idx = Number(input.anchor.slice(2)) - 1;
    if (idx >= paragraphs.length) {
      fail('Invalid article anchor.');
    }
    targetIndex = idx;
  }
  let fragment = url.hash.slice(1);
  try {
    fragment = decodeURIComponent(fragment);
  } catch {}
  const baseHref = url.origin + url.pathname + url.search;
  const title =
    typeof input.title === 'string' && input.title.trim()
      ? input.title.trim().slice(0, 250)
      : url.hostname;
  const sharded = shardArticle(
    { url: baseHref, title, paragraphs, ...(articleLayout ? { articleLayout } : {}) },
    targetIndex === undefined ? undefined : { targetIndex }
  );
  return importShardedBook(library, {
    ...sanitizeDocMeta(input),
    url: baseHref,
    title,
    sharded,
    ...(fragment ? { fragment } : {})
  });
}

export async function importLocalArticle(
  library: LibraryPort,
  article: WebArticle,
  media?: ReadonlyMap<string, LocalMediaAsset>,
  identityKey?: string
): Promise<OpenDocument> {
  let chars = 0;
  for (const p of article.paragraphs) {
    chars += p.length;
  }
  if (!article.paragraphs.length) {
    fail('The document is empty or too long.', 400, 'RESOURCE_UNREADABLE');
  }
  if (chars > MAX_SHARDED_CHARS) {
    fail('The document is empty or too long.', 400, 'RESOURCE_TOO_LARGE');
  }
  const cleanTitle = cleanDocTitle(article.title);
  const meta = sanitizeDocMeta({ ...article });
  if (shouldShardArticle(article)) {
    return importShardedBook(library, {
      ...meta,
      title: cleanTitle,
      sharded: shardArticle({ ...article, url: '', title: cleanTitle }),
      ...(identityKey ? { identityKey } : {}),
      ...(media ? { media } : {})
    });
  }
  const mediaKeys = media?.size ? [...media.keys()].sort() : undefined;
  const id =
    'web-' +
    hash(
      identityKey ??
        JSON.stringify(['local', cleanTitle, article.paragraphs, ...(mediaKeys ? [mediaKeys] : [])])
    );
  let layout: ArticleLayout | undefined;
  if (article.articleLayout) {
    layout = readArticleLayout(article.articleLayout, article.paragraphs);
    await writeLocalMedia(path.join(library.root, 'article-images', id), layout, media);
  }
  const record: DocumentInfo = {
    id,
    kind: 'web',
    title: cleanTitle,
    ...meta,
    createdAt: new Date().toISOString(),
    defaultPage: 1,
    paragraphs: article.paragraphs,
    ...(layout ? { articleLayout: layout } : {})
  };
  return {
    doc: library.storeCatalog(record, {
      paragraphs: article.paragraphs,
      ...(layout ? { articleLayout: layout } : {})
    })
  };
}
