import { parseAcademicInput } from '../shared/academic-intake.js';
import { normalizeDoi } from '../shared/academic-utils.js';
import { extractArxivId } from '../shared/citation-export.js';
import { openStaxLocation } from '../shared/openstax.js';
import {
  captureArtifactKind,
  type ArxivFormat,
  type DocumentInfo,
  type OpenDocument
} from '../shared/types.js';
import { articleUrl } from '../shared/web-article.js';
import type { ResourceReader } from './academic-intake.js';
import type { Library } from './library.js';
import type { Input } from './service-types.js';
import { openWebArticle } from './web-article.js';

interface CaptureDeps {
  documents: Library;
  readResource: ResourceReader;
  indexDoc: (doc: DocumentInfo, force?: boolean) => Promise<number>;
  scheduleDiscover: (doc: DocumentInfo) => void;
  defaultArxivFormat?: ArxivFormat;
  readArxivFormat: (v: unknown) => ArxivFormat;
}
const TRACKING_RE = /^(?:utm_|fbclid$|gclid$)/i;
const KIND_RANK: Record<DocumentInfo['kind'], number> = { pdf: 3, web: 2, abstract: 1 };
const rank = (d: DocumentInfo): number => KIND_RANK[d.kind];
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

export function canonicalCaptureUrl(raw?: string): string | undefined {
  const url = articleUrl(raw);
  if (!url) {
    return undefined;
  }
  url.hash = '';
  for (const k of [...url.searchParams.keys()]) {
    if (TRACKING_RE.test(k)) {
      url.searchParams.delete(k);
    }
  }
  return url.origin.toLowerCase() + (url.pathname.replace(/\/+$/, '') || '/') + url.search;
}
export function findExistingCaptureDoc(
  docs: DocumentInfo[],
  c: { url?: string; doi?: string; arxivId?: string }
): DocumentInfo | undefined {
  const doi = normalizeDoi(c.doi)?.toLowerCase();
  const ax = (c.arxivId || extractArxivId(c.url, c.doi))?.toLowerCase();
  const url = canonicalCaptureUrl(c.url);
  const book = openStaxLocation(c.url)?.book;
  return docs
    .filter(
      d =>
        !d.isSample &&
        ((doi && normalizeDoi(d.doi)?.toLowerCase() === doi) ||
          (ax && extractArxivId(d.url, d.doi)?.toLowerCase() === ax) ||
          (book && d.book?.slug === book) ||
          Boolean(url && canonicalCaptureUrl(d.url) === url))
    )
    .sort((a, b) => rank(b) - rank(a))[0];
}
async function runCapture(
  deps: CaptureDeps,
  dedupe: boolean,
  candidate: { url?: string; doi?: string; arxivId?: string },
  open: () => Promise<OpenDocument>
): Promise<OpenDocument> {
  const before = await deps.documents.list();
  const hit = dedupe ? findExistingCaptureDoc(before, candidate) : undefined;
  if (hit) {
    return {
      doc: hit,
      page: hit.defaultPage ?? 1,
      duplicate: true,
      artifactKind: captureArtifactKind(hit)
    };
  }
  const opened = await open();
  await deps.indexDoc(opened.doc, true).catch(() => 0);
  deps.scheduleDiscover(opened.doc);
  return {
    ...opened,
    duplicate: before.some(d => d.id === opened.doc.id),
    artifactKind: captureArtifactKind(opened.doc)
  };
}
export const captureWebImport = (deps: CaptureDeps, input: Input): Promise<OpenDocument> =>
  runCapture(
    deps,
    input.dedupe === true,
    {
      url: str(input.url),
      doi: str(input.doi),
      arxivId: extractArxivId(str(input.url), str(input.doi))
    },
    () => deps.documents.importWebDocument(input)
  );
export const captureWebOpen = (deps: CaptureDeps, input: Input): Promise<OpenDocument> => {
  const arxivFormat =
    input.arxivFormat === undefined ? undefined : deps.readArxivFormat(input.arxivFormat);
  const url = str(input.url);
  const target = parseAcademicInput(url);
  return runCapture(
    deps,
    input.dedupe === true && !arxivFormat,
    {
      url,
      doi: target?.kind === 'doi' ? target.doi : undefined,
      arxivId: target?.kind === 'arxiv' ? target.id : extractArxivId(url)
    },
    () =>
      openWebArticle(deps.documents, input.url, deps.readResource, {
        arxivFormat,
        defaultArxivFormat: deps.defaultArxivFormat
      })
  );
};
