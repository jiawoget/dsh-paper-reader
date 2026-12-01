import {
  parseAcademicInput,
  type AcademicTarget,
  type IntakeCarrier,
  type IntakeFallbackReason,
  type IntakeInputKind
} from '../shared/academic-intake.js';
import type { ArxivFormat, DocMetadata, OpenDocument } from '../shared/types.js';
import { articleUrl, type ArticleMeta, type WebArticle } from '../shared/web-article.js';
import { extractHtmlMeta } from './article-dom.js';
import { fail, isRecord, type LibraryPort } from './library-base.js';
import { HTML_LIMIT, publicResource, type PublicResource } from './public-resource.js';

export type ResourceReader = typeof publicResource;
export interface AcademicIntakeOptions {
  arxivFormat?: ArxivFormat;
  defaultArxivFormat?: ArxivFormat;
  meta?: DocMetadata;
  inputKind?: IntakeInputKind;
}
export const isPdfBytes = (bytes: Buffer): boolean => bytes.subarray(0, 1024).includes('%PDF-');
export const isArxivHtmlUnavailable = (parsed: WebArticle): boolean =>
  parsed.paragraphs.length <= 4 &&
  /html\s+(?:is\s+)?not\s+available|no\s+html\s+(?:version|for)/i.test(
    `${parsed.title} ${parsed.paragraphs.slice(0, 3).join(' ')}`
  );
export function pdfFilename(url: URL): string {
  let name = url.pathname.split('/').filter(Boolean).pop() || url.hostname;
  try {
    name = decodeURIComponent(name);
  } catch {}
  return name.toLowerCase().endsWith('.pdf') ? name : name + '.pdf';
}
export function decodeHtml(bytes: Buffer, type: string, charset?: string): string {
  if (type === 'application/pdf' || bytes.length > HTML_LIMIT) {
    fail('This link did not return a readable HTML article or PDF.', 415, 'RESOURCE_UNREADABLE');
  }
  const sniff = bytes.subarray(0, 4096).toString('latin1');
  if (
    !type.includes('html') &&
    !/<(?:!doctype\s+html|html|head|body|article|main)\b/i.test(sniff)
  ) {
    fail('This link did not return a readable HTML article or PDF.', 415, 'RESOURCE_UNREADABLE');
  }
  const encoding = charset || /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(sniff)?.[1] || 'utf-8';
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const pickMeta = ({
  paperTitle,
  authors,
  venue,
  year,
  doi,
  publisher,
  abstract
}: ArticleMeta): DocMetadata => ({
  paperTitle,
  authors,
  venue,
  year,
  doi,
  publisher,
  abstract
});
export const mergeMeta = (p: DocMetadata, f: DocMetadata, doi?: string): DocMetadata => ({
  paperTitle: p.paperTitle ?? f.paperTitle,
  authors: p.authors ?? f.authors,
  authorList: p.authors || p.authorList ? p.authorList : f.authorList,
  venue: p.venue ?? f.venue,
  year: p.year ?? f.year,
  doi: p.doi ?? f.doi ?? doi,
  publisher: p.publisher ?? f.publisher,
  abstract: p.abstract ?? f.abstract
});

function formatCrossrefAuthor(entry: unknown): string {
  if (!isRecord(entry)) {
    return '';
  }
  if (typeof entry.family === 'string' && typeof entry.given === 'string') {
    return `${entry.family}, ${entry.given}`;
  }
  if (typeof entry.family === 'string') {
    return entry.family;
  }
  return typeof entry.name === 'string' ? entry.name : '';
}

function extractCrossrefYear(message: Record<string, unknown>): string | undefined {
  for (const key of ['published-print', 'published-online', 'published', 'issued', 'created']) {
    const field = message[key];
    const part =
      isRecord(field) && Array.isArray(field['date-parts']) && Array.isArray(field['date-parts'][0])
        ? field['date-parts'][0][0]
        : undefined;
    if (
      (typeof part === 'number' || typeof part === 'string') &&
      /^(1[5-9]\d{2}|20\d{2}|21\d{2})$/.test(String(part))
    ) {
      return String(part);
    }
  }
  return undefined;
}

function extractCrossrefPdfUrl(links: unknown): string | undefined {
  if (!Array.isArray(links)) {
    return undefined;
  }
  const pdfLink = links.find(
    entry =>
      isRecord(entry) &&
      typeof entry['content-type'] === 'string' &&
      entry['content-type'].toLowerCase().includes('application/pdf') &&
      typeof entry.URL === 'string'
  );
  return isRecord(pdfLink) && typeof pdfLink.URL === 'string'
    ? articleUrl(pdfLink.URL)?.href
    : undefined;
}

export function parseCrossref(bytes: Buffer): { meta: DocMetadata; pdfUrl?: string } {
  try {
    const body: unknown = JSON.parse(bytes.toString('utf8'));
    if (!isRecord(body) || !isRecord(body.message)) {
      return { meta: {} };
    }
    const m = body.message;
    const first = (v: unknown) => (Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined);
    const authors = Array.isArray(m.author)
      ? m.author.map(formatCrossrefAuthor).filter(Boolean).join('; ')
      : undefined;
    const abstract =
      typeof m.abstract === 'string'
        ? m.abstract
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : undefined;
    return {
      meta: {
        paperTitle: first(m.title),
        authors: authors || undefined,
        venue: first(m['container-title']),
        year: extractCrossrefYear(m),
        publisher: typeof m.publisher === 'string' ? m.publisher : undefined,
        abstract: abstract || undefined
      },
      pdfUrl: extractCrossrefPdfUrl(m.link)
    };
  } catch {
    return { meta: {} };
  }
}

export function safeHtmlMeta(
  parseArticle: (html: string, url: string) => WebArticle,
  res: { bytes: Buffer; type: string; charset?: string; url: URL }
): { parsed?: WebArticle; meta: DocMetadata; pdfUrl?: string } {
  let html: string;
  try {
    html = decodeHtml(res.bytes, res.type, res.charset);
  } catch {
    return { meta: {} };
  }
  try {
    const parsed = parseArticle(html, res.url.href);
    return { parsed, meta: pickMeta(parsed), pdfUrl: parsed.pdfUrl };
  } catch {
    try {
      const meta = extractHtmlMeta(html, res.url.href);
      return { meta: pickMeta(meta), pdfUrl: meta.pdfUrl };
    } catch {
      return { meta: {} };
    }
  }
}

function defaultInputKind(
  target: Extract<AcademicTarget, { kind: 'arxiv' | 'doi' }>
): IntakeInputKind {
  if (target.kind === 'doi') {
    return 'doi';
  }
  if (target.explicitFormat === 'pdf') {
    return 'arxiv-pdf';
  }
  return target.explicitFormat === 'html' ? 'arxiv-html' : 'arxiv-id';
}

function extractAbsInfo(
  absRes: PromiseSettledResult<PublicResource | null>,
  parseArticle: (html: string, url: string) => WebArticle
) {
  return absRes.status === 'fulfilled' && absRes.value && !isPdfBytes(absRes.value.bytes)
    ? safeHtmlMeta(parseArticle, absRes.value)
    : undefined;
}

function throwFirstRejection(
  primary: PromiseSettledResult<unknown>,
  secondary: PromiseSettledResult<unknown>
): never {
  if (primary.status === 'rejected') {
    throw primary.reason;
  }
  if (secondary.status === 'rejected') {
    throw secondary.reason;
  }
  fail('This link did not return a readable HTML article or PDF.', 415, 'RESOURCE_UNREADABLE');
}

export async function resolveAcademicIntake(
  library: LibraryPort,
  target: Extract<AcademicTarget, { kind: 'arxiv' | 'doi' }>,
  readResource: ResourceReader,
  parseArticle: (html: string, url: string) => WebArticle,
  options?: AcademicIntakeOptions
): Promise<OpenDocument> {
  const inputKind = options?.inputKind ?? defaultInputKind(target);
  const withIntake = (
    opened: OpenDocument,
    preferred: IntakeCarrier,
    acquired: IntakeCarrier,
    fallback?: IntakeFallbackReason
  ): OpenDocument => ({
    ...opened,
    intake: { inputKind, preferred, acquired, ...(fallback ? { fallback } : {}) }
  });
  const importWeb = async (
    parsed: WebArticle,
    meta: DocMetadata,
    preferred: IntakeCarrier,
    fallback?: IntakeFallbackReason
  ): Promise<OpenDocument> =>
    withIntake(
      await library.importWebDocument({
        ...parsed,
        ...meta,
        title: meta.paperTitle || parsed.title
      }),
      preferred,
      'html',
      fallback
    );

  async function resolveArxiv(
    arxiv: Extract<AcademicTarget, { kind: 'arxiv' }>
  ): Promise<OpenDocument> {
    const fmt: ArxivFormat =
      options?.arxivFormat ?? arxiv.explicitFormat ?? options?.defaultArxivFormat ?? 'html';
    const baseMeta = options?.meta ?? {};
    const importArxivPdf = async (
      bytes: Buffer,
      extraMeta: DocMetadata,
      preferred: IntakeCarrier,
      fallback?: IntakeFallbackReason
    ): Promise<OpenDocument> => {
      const meta = mergeMeta(baseMeta, extraMeta);
      const name = meta.paperTitle || arxiv.versionedId.replace(/\//g, '_') + '.pdf';
      const doc = await library.importPdf(name, bytes, arxiv.absUrl, meta);
      return withIntake(
        fallback === 'arxiv-html-unavailable' ? { doc, arxivFallback: 'html-to-pdf' } : { doc },
        preferred,
        'pdf',
        fallback
      );
    };
    const fetchAbs = () =>
      baseMeta.authors ? Promise.resolve(null) : readResource(arxiv.absUrl, 'document');
    const resolveHtmlFirst = async (): Promise<OpenDocument> => {
      const [htmlRes, absRes] = await Promise.allSettled([
        readResource(arxiv.htmlUrl, 'document'),
        fetchAbs()
      ]);
      const absInfo = extractAbsInfo(absRes, parseArticle);
      if (htmlRes.status === 'fulfilled') {
        if (isPdfBytes(htmlRes.value.bytes)) {
          return importArxivPdf(
            htmlRes.value.bytes,
            absInfo?.meta ?? {},
            'html',
            'arxiv-html-unavailable'
          );
        }
        const htmlInfo = safeHtmlMeta(parseArticle, htmlRes.value);
        if (htmlInfo.parsed && !isArxivHtmlUnavailable(htmlInfo.parsed)) {
          const meta = mergeMeta(baseMeta, mergeMeta(htmlInfo.meta, absInfo?.meta ?? {}));
          return importWeb(htmlInfo.parsed, meta, 'html');
        }
      }
      const pdfRes = await readResource(arxiv.pdfUrl, 'document').then(
        value => ({ status: 'fulfilled' as const, value }),
        reason => ({ status: 'rejected' as const, reason })
      );
      if (pdfRes.status === 'fulfilled' && isPdfBytes(pdfRes.value.bytes)) {
        return importArxivPdf(
          pdfRes.value.bytes,
          absInfo?.meta ?? {},
          'html',
          'arxiv-html-unavailable'
        );
      }
      if (absInfo?.parsed) {
        return importWeb(
          absInfo.parsed,
          mergeMeta(baseMeta, absInfo.meta),
          'html',
          'arxiv-abs-fallback'
        );
      }
      throwFirstRejection(pdfRes, htmlRes);
    };
    if (fmt === 'html') {
      return resolveHtmlFirst();
    }
    const [absRes, pdfRes] = await Promise.allSettled([
      fetchAbs(),
      readResource(arxiv.pdfUrl, 'document')
    ]);
    const absInfo = extractAbsInfo(absRes, parseArticle);
    if (pdfRes.status === 'fulfilled' && isPdfBytes(pdfRes.value.bytes)) {
      return importArxivPdf(pdfRes.value.bytes, absInfo?.meta ?? {}, 'pdf');
    }
    if (absInfo?.parsed) {
      return importWeb(
        absInfo.parsed,
        mergeMeta(baseMeta, absInfo.meta),
        'pdf',
        'arxiv-pdf-unavailable'
      );
    }
    throwFirstRejection(pdfRes, absRes);
  }

  async function resolveDoi(
    doiTarget: Extract<AcademicTarget, { kind: 'doi' }>
  ): Promise<OpenDocument> {
    const [landRes, crRes] = await Promise.allSettled([
      readResource(doiTarget.url, 'document'),
      readResource('https://api.crossref.org/works/' + encodeURIComponent(doiTarget.doi), 'json')
    ]);
    const cr = crRes.status === 'fulfilled' ? parseCrossref(crRes.value.bytes) : { meta: {} };
    const importDoiPdf = async (
      bytes: Buffer,
      pdfUrl: URL,
      sourceUrl: string,
      meta: DocMetadata
    ): Promise<OpenDocument> =>
      withIntake(
        {
          doc: await library.importPdf(
            meta.paperTitle || pdfFilename(pdfUrl),
            bytes,
            sourceUrl,
            meta
          )
        },
        'pdf',
        'pdf'
      );
    const tryPdf = async (
      candidate: string | undefined,
      sourceUrl: string,
      meta: DocMetadata
    ): Promise<OpenDocument | null> => {
      const pdfRes = candidate ? await readResource(candidate, 'document').catch(() => null) : null;
      return pdfRes && isPdfBytes(pdfRes.bytes)
        ? importDoiPdf(pdfRes.bytes, pdfRes.url, sourceUrl, meta)
        : null;
    };
    if (landRes.status === 'rejected') {
      const fromCr = await tryPdf(cr.pdfUrl, doiTarget.url, mergeMeta({}, cr.meta, doiTarget.doi));
      if (fromCr) {
        return fromCr;
      }
      throw landRes.reason;
    }
    const land = landRes.value;
    if (isPdfBytes(land.bytes)) {
      return importDoiPdf(
        land.bytes,
        land.url,
        land.url.href,
        mergeMeta({}, cr.meta, doiTarget.doi)
      );
    }
    const landInfo = safeHtmlMeta(parseArticle, land);
    const merged = mergeMeta(landInfo.meta, cr.meta, doiTarget.doi);
    const redirected = parseAcademicInput(land.url.href);
    if (redirected?.kind === 'arxiv') {
      return resolveAcademicIntake(
        library,
        { ...redirected, explicitFormat: undefined },
        readResource,
        parseArticle,
        { ...options, meta: merged, inputKind }
      );
    }
    const primary = landInfo.pdfUrl;
    const pdfDoc =
      (await tryPdf(primary, land.url.href, merged)) ??
      (cr.pdfUrl && cr.pdfUrl !== primary ? await tryPdf(cr.pdfUrl, land.url.href, merged) : null);
    if (pdfDoc) {
      return pdfDoc;
    }
    if (landInfo.parsed) {
      return withIntake(
        await library.importWebDocument({ ...landInfo.parsed, ...merged }),
        'pdf',
        'html',
        'doi-pdf-unavailable'
      );
    }
    fail('This link did not return a readable HTML article or PDF.', 415, 'RESOURCE_UNREADABLE');
  }

  return target.kind === 'arxiv' ? resolveArxiv(target) : resolveDoi(target);
}
