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

type ArxivTarget = Extract<AcademicTarget, { kind: 'arxiv' }>;
type DoiTarget = Extract<AcademicTarget, { kind: 'doi' }>;
type ArticleParser = (html: string, url: string) => WebArticle;

export type IntakeLibrary = Pick<LibraryPort, 'importPdf' | 'importWebDocument'>;
export type ResourceReader = typeof publicResource;
export interface AcademicIntakeOptions {
  arxivFormat?: ArxivFormat;
  defaultArxivFormat?: ArxivFormat;
  meta?: DocMetadata;
  inputKind?: IntakeInputKind;
}
export interface PaperIntakeRequest extends AcademicIntakeOptions {
  arxiv?: ArxivTarget;
  oaPdfUrl?: string;
  doi?: DoiTarget;
  sourceUrl?: string;
  acceptDoiHtml?: (parsed: WebArticle) => boolean;
  oaDoiUrl?: (doi: string) => string;
  optional?: boolean;
}

export function failUnreadable(): never {
  fail('This link did not return a readable HTML article or PDF.', 415, 'RESOURCE_UNREADABLE');
}

export const isPdfBytes = (bytes: Buffer): boolean => bytes.subarray(0, 1024).includes('%PDF-');
const isArxivHtmlUnavailable = (parsed: WebArticle): boolean =>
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
    failUnreadable();
  }
  const sniff = bytes.subarray(0, 4096).toString('latin1');
  if (
    !type.includes('html') &&
    !/<(?:!doctype\s+html|html|head|body|article|main)\b/i.test(sniff)
  ) {
    failUnreadable();
  }
  const encoding = charset || /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(sniff)?.[1] || 'utf-8';
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const pickMeta = (m: ArticleMeta): DocMetadata => ({
  paperTitle: m.paperTitle,
  authors: m.authors,
  venue: m.venue,
  year: m.year,
  doi: m.doi,
  publisher: m.publisher,
  abstract: m.abstract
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
  if (typeof entry.family === 'string') {
    return typeof entry.given === 'string' ? `${entry.family}, ${entry.given}` : entry.family;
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
  for (const entry of links) {
    if (
      isRecord(entry) &&
      typeof entry['content-type'] === 'string' &&
      entry['content-type'].toLowerCase().includes('application/pdf') &&
      typeof entry.URL === 'string'
    ) {
      return articleUrl(entry.URL)?.href;
    }
  }
  return undefined;
}

function parseJsonRecord(bytes: Buffer): Record<string, unknown> | undefined {
  try {
    const body: unknown = JSON.parse(bytes.toString('utf8'));
    return isRecord(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

function parseCrossref(bytes: Buffer): { meta: DocMetadata; pdfUrl?: string } {
  const body = parseJsonRecord(bytes);
  if (!body || !isRecord(body.message)) {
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
}

function parseOpenAlexOaPdf(bytes: Buffer): string | undefined {
  const body = parseJsonRecord(bytes);
  const best = body && isRecord(body.best_oa_location) ? body.best_oa_location : undefined;
  return best && typeof best.pdf_url === 'string' ? articleUrl(best.pdf_url)?.href : undefined;
}

export function safeHtmlMeta(
  parseArticle: ArticleParser,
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

function defaultInputKind(target?: ArxivTarget | DoiTarget): IntakeInputKind {
  if (!target) {
    return 'web-url';
  }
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
  parseArticle: ArticleParser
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
  failUnreadable();
}

async function fetchDoiSources(
  target: DoiTarget,
  readResource: ResourceReader,
  oaDoiUrl?: (doi: string) => string
) {
  const [landRes, crRes, oaRes] = await Promise.allSettled([
    readResource(target.url, 'document'),
    readResource('https://api.crossref.org/works/' + encodeURIComponent(target.doi), 'json'),
    oaDoiUrl ? readResource(oaDoiUrl(target.doi), 'json') : Promise.resolve(null)
  ]);
  return {
    landRes,
    cr: crRes.status === 'fulfilled' ? parseCrossref(crRes.value.bytes) : { meta: {} },
    oaPdf:
      oaRes.status === 'fulfilled' && oaRes.value
        ? parseOpenAlexOaPdf(oaRes.value.bytes)
        : undefined
  };
}

export async function resolvePaperIntake(
  library: IntakeLibrary,
  req: PaperIntakeRequest,
  readResource: ResourceReader,
  parseArticle: ArticleParser
): Promise<OpenDocument | null> {
  const inputKind = req.inputKind ?? defaultInputKind(req.arxiv ?? req.doi);
  const baseMeta = req.meta ?? {};
  const strict = !req.optional;
  const acceptsDoiHtml = req.acceptDoiHtml ?? (() => true);
  const tried = new Set<string>();

  const withIntake = (
    opened: OpenDocument,
    preferred: IntakeCarrier,
    acquired: IntakeCarrier,
    fallback?: IntakeFallbackReason
  ): OpenDocument => ({
    ...opened,
    intake: { inputKind, preferred, acquired, ...(fallback ? { fallback } : {}) }
  });

  const importPdf = async (
    bytes: Buffer,
    name: string,
    sourceUrl: string,
    meta: DocMetadata,
    preferred: IntakeCarrier = 'pdf',
    fallback?: IntakeFallbackReason
  ): Promise<OpenDocument> => {
    const doc = await library.importPdf(meta.paperTitle || name, bytes, sourceUrl, meta);
    return withIntake(
      fallback === 'arxiv-html-unavailable' ? { doc, arxivFallback: 'html-to-pdf' } : { doc },
      preferred,
      'pdf',
      fallback
    );
  };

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

  const tryPdfs = async (
    candidates: readonly (string | undefined)[],
    sourceUrl: string,
    meta: DocMetadata
  ): Promise<OpenDocument | null> => {
    for (const raw of candidates) {
      const url = raw ? articleUrl(raw)?.href : undefined;
      if (!url || tried.has(url)) {
        continue;
      }
      tried.add(url);
      const res = await readResource(url, 'document').catch(() => null);
      if (res && isPdfBytes(res.bytes)) {
        return importPdf(res.bytes, pdfFilename(res.url), sourceUrl, meta);
      }
    }
    return null;
  };

  async function resolveArxiv(
    arxiv: ArxivTarget,
    seedMeta: DocMetadata
  ): Promise<OpenDocument | null> {
    const fmt = req.arxivFormat ?? arxiv.explicitFormat ?? req.defaultArxivFormat ?? 'html';
    const src =
      req.sourceUrl && parseAcademicInput(req.sourceUrl)?.kind === 'arxiv'
        ? req.sourceUrl
        : arxiv.absUrl;
    const absReq =
      strict && !seedMeta.authors ? readResource(arxiv.absUrl, 'document') : Promise.resolve(null);
    const finish = (
      preferred: IntakeCarrier,
      pdfRes: PromiseSettledResult<PublicResource>,
      otherRes: PromiseSettledResult<unknown>,
      abs?: ReturnType<typeof safeHtmlMeta>
    ): Promise<OpenDocument> | null => {
      if (pdfRes.status === 'fulfilled' && isPdfBytes(pdfRes.value.bytes)) {
        return importPdf(
          pdfRes.value.bytes,
          arxiv.versionedId.replace(/\//g, '_') + '.pdf',
          src,
          mergeMeta(seedMeta, abs?.meta ?? {}),
          preferred,
          preferred === 'html' ? 'arxiv-html-unavailable' : undefined
        );
      }
      if (strict && abs?.parsed) {
        return importWeb(
          abs.parsed,
          mergeMeta(seedMeta, abs.meta),
          preferred,
          preferred === 'html' ? 'arxiv-abs-fallback' : 'arxiv-pdf-unavailable'
        );
      }
      if (strict) {
        throwFirstRejection(pdfRes, otherRes);
      }
      return null;
    };
    if (fmt === 'pdf') {
      tried.add(arxiv.pdfUrl);
      const [absRes, pdfRes] = await Promise.allSettled([
        absReq,
        readResource(arxiv.pdfUrl, 'document')
      ]);
      return finish('pdf', pdfRes, absRes, extractAbsInfo(absRes, parseArticle));
    }
    const [htmlRes, absRes] = await Promise.allSettled([
      readResource(arxiv.htmlUrl, 'document'),
      absReq
    ]);
    const abs = extractAbsInfo(absRes, parseArticle);
    if (htmlRes.status === 'fulfilled') {
      if (isPdfBytes(htmlRes.value.bytes)) {
        return finish('html', htmlRes, htmlRes, abs);
      }
      const info = safeHtmlMeta(parseArticle, htmlRes.value);
      if (info.parsed && !isArxivHtmlUnavailable(info.parsed)) {
        return importWeb(
          info.parsed,
          mergeMeta(seedMeta, mergeMeta(info.meta, abs?.meta ?? {})),
          'html'
        );
      }
    }
    tried.add(arxiv.pdfUrl);
    const [pdfRes] = await Promise.allSettled([readResource(arxiv.pdfUrl, 'document')]);
    return finish('html', pdfRes, htmlRes, abs);
  }

  async function resolveDoi(target: DoiTarget): Promise<OpenDocument | null> {
    const { landRes, cr, oaPdf } = await fetchDoiSources(target, readResource, req.oaDoiUrl);
    const land = landRes.status === 'fulfilled' ? landRes.value : undefined;
    const crMeta = mergeMeta(baseMeta, cr.meta, target.doi);
    if (land && isPdfBytes(land.bytes)) {
      return importPdf(land.bytes, pdfFilename(land.url), land.url.href, crMeta);
    }
    const redirected = parseAcademicInput(land?.url.href);
    if (land && redirected?.kind === 'arxiv') {
      const landMeta = strict ? safeHtmlMeta(parseArticle, land).meta : {};
      const res = await resolveArxiv(
        { ...redirected, explicitFormat: undefined },
        mergeMeta(baseMeta, mergeMeta(landMeta, cr.meta, target.doi))
      );
      if (res || strict) {
        return res;
      }
    }
    const info = land ? safeHtmlMeta(parseArticle, land) : { meta: {} };
    const merged = mergeMeta(baseMeta, mergeMeta(info.meta, cr.meta, target.doi));
    const pdf = await tryPdfs(
      [info.pdfUrl, oaPdf, cr.pdfUrl],
      req.sourceUrl ?? land?.url.href ?? target.url,
      merged
    );
    if (pdf) {
      return pdf;
    }
    if (info.parsed && acceptsDoiHtml(info.parsed)) {
      return importWeb(info.parsed, merged, 'pdf', 'doi-pdf-unavailable');
    }
    if (!strict) {
      return null;
    }
    if (landRes.status === 'rejected') {
      throw landRes.reason;
    }
    failUnreadable();
  }

  return (
    (req.arxiv && (await resolveArxiv(req.arxiv, baseMeta))) ||
    (req.oaPdfUrl && (await tryPdfs([req.oaPdfUrl], req.sourceUrl ?? req.oaPdfUrl, baseMeta))) ||
    (req.doi ? resolveDoi(req.doi) : null)
  );
}
