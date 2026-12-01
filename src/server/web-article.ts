import { parse } from 'parse5';
import { classifyAcademicInput, parseAcademicInput } from '../shared/academic-intake.js';
import { openStaxLocation } from '../shared/openstax.js';
import { articleUrl, extractArticle } from '../shared/web-article.js';
import type { OpenDocument } from '../shared/types.js';
import {
  decodeHtml,
  failUnreadable,
  isPdfBytes,
  pdfFilename,
  resolvePaperIntake,
  type AcademicIntakeOptions,
  type ResourceReader
} from './academic-intake.js';
import { htmlTree } from './article-dom.js';
import type { LibraryPort } from './library-base.js';
import { publicResource } from './public-resource.js';

const LARGE_ARTICLE_LIMITS = { maxBlocks: 25_000, maxChars: 16_000_000, maxBlockChars: 24_000 };

export function parseWebArticle(html: string, url = '', fallbackTitle = '') {
  return extractArticle(
    parse(html, { scriptingEnabled: false }),
    htmlTree,
    url,
    fallbackTitle,
    undefined,
    LARGE_ARTICLE_LIMITS
  ).article;
}

export async function openWebArticle(
  library: LibraryPort,
  raw: unknown,
  readResource: ResourceReader = publicResource,
  options?: AcademicIntakeOptions
): Promise<OpenDocument> {
  const book = openStaxLocation(raw);
  if (book) {
    return library.openBook(book);
  }
  const target = parseAcademicInput(raw);
  const inputKind = classifyAcademicInput(raw);
  if (target && target.kind !== 'url') {
    return (
      (await resolvePaperIntake(
        library,
        {
          ...options,
          ...(target.kind === 'arxiv' ? { arxiv: target } : { doi: target }),
          ...(inputKind ? { inputKind } : {})
        },
        readResource,
        parseWebArticle
      )) ?? failUnreadable()
    );
  }
  const rawHash = typeof raw === 'string' ? (articleUrl(raw)?.hash ?? '') : '';
  const { url, bytes, type, charset } = await readResource(target ? target.url : raw, 'document');
  if (isPdfBytes(bytes)) {
    return {
      doc: await library.importPdf(pdfFilename(url), bytes, url.href),
      intake: {
        inputKind: inputKind ?? 'pdf-url',
        ...(inputKind === 'pdf-url' ? { preferred: 'pdf' as const } : {}),
        acquired: 'pdf'
      }
    };
  }
  const parsed = parseWebArticle(decodeHtml(bytes, type, charset), url.href);
  const opened = await library.importWebDocument(
    rawHash ? { ...parsed, url: url.href + rawHash } : parsed
  );
  return {
    ...opened,
    intake: {
      inputKind: inputKind ?? 'web-url',
      ...(inputKind === 'pdf-url' ? { preferred: 'pdf' as const } : {}),
      acquired: 'html'
    }
  };
}
