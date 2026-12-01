import { parseAcademicInput, type AcademicTarget } from '../shared/academic-intake.js';
import { normalizeDoi } from '../shared/academic-utils.js';
import type {
  ArxivFormat,
  DocMetadata,
  DocumentInfo,
  GraphPaper,
  SaveGraphPaperResult,
  SavePaperMode
} from '../shared/types.js';
import type { WebArticle } from '../shared/web-article.js';
import { abstractDocId } from './abstract-library.js';
import { attachLibraryMatch, oaUrl } from './academic-graph.js';
import {
  isPdfBytes,
  resolvePaperIntake,
  type IntakeLibrary,
  type ResourceReader
} from './academic-intake.js';
import type { Library } from './library.js';
import type { ReaderStore } from './reader-store.js';
import { replaceDocPages } from './research-store.js';
import { ServiceError, single, type PrivateSettings } from './service-types.js';
import { parseWebArticle } from './web-article.js';

interface SaveGraphPaperInput {
  paper: GraphPaper;
  mode?: SavePaperMode;
  arxivFormat?: ArxivFormat;
  topicTag?: string;
}
interface SaveGraphPaperDeps {
  library: Library;
  store: ReaderStore;
  readResource: ResourceReader;
  indexDoc: (doc: DocumentInfo, force?: boolean) => Promise<number>;
  settings?: Partial<PrivateSettings>;
}

const PAYWALL_RE =
  /\b(?:purchase\s+pdf|buy\s+article|subscribe\s+to\s+read|institutional\s+login|access\s+through\s+your\s+institution|get\s+access|rent\s+this\s+article|sign\s+in\s+to\s+view\s+full\s+text|paywall)\b/i;

const isSubstantialOaHtml = (parsed: WebArticle): boolean => {
  const text = parsed.paragraphs.join(' ');
  return (
    parsed.paragraphs.length >= 12 && text.length >= 4000 && !PAYWALL_RE.test(text.slice(0, 3000))
  );
};

function findPaperArxiv(
  paper: GraphPaper,
  doi?: string
): Extract<AcademicTarget, { kind: 'arxiv' }> | undefined {
  let first: Extract<AcademicTarget, { kind: 'arxiv' }> | undefined;
  for (const raw of [paper.arxivId, doi, paper.url, paper.oaPdfUrl]) {
    const parsed = parseAcademicInput(raw);
    if (parsed?.kind !== 'arxiv') {
      continue;
    }
    const target = { ...parsed, explicitFormat: undefined };
    if (target.versionedId !== target.id) {
      return target;
    }
    first ??= target;
  }
  return first;
}

function buildPaperMeta(paper: GraphPaper, title: string, doi?: string): DocMetadata {
  const authorList = paper.authors.map(a => a.trim()).filter(Boolean);
  return {
    paperTitle: title,
    authors: authorList.join('; ') || undefined,
    ...(authorList.length ? { authorList } : {}),
    venue: paper.venue,
    year: paper.year ? String(paper.year) : undefined,
    doi,
    abstract: paper.abstract
  };
}

export async function saveGraphPaper(
  input: SaveGraphPaperInput,
  deps: SaveGraphPaperDeps
): Promise<SaveGraphPaperResult> {
  const { paper } = input;
  const mode: SavePaperMode = input.mode ?? 'auto';
  const title = single(paper.title, 'paper title', 250, true);
  const topicTag = input.topicTag ? single(input.topicTag, 'topic tag', 40) : '';
  const doi = normalizeDoi(paper.doi);
  const meta = buildPaperMeta(paper, title, doi);
  const arxiv = findPaperArxiv(paper, doi);

  const finalize = async (doc: DocumentInfo, indexForce?: boolean): Promise<DocumentInfo> => {
    if (indexForce !== undefined) {
      await deps.indexDoc(doc, indexForce).catch(() => 0);
    }
    if (!topicTag) {
      return doc;
    }
    return {
      ...doc,
      meta: deps.store.updateDocTriage({
        docId: doc.id,
        tags: [...new Set([...(doc.meta?.tags ?? []), topicTag])].slice(0, 50)
      })
    };
  };

  const savePdf = async (
    bytes: Buffer,
    sourceUrl: string,
    docMeta: DocMetadata = meta
  ): Promise<SaveGraphPaperResult> => {
    const docs = await deps.library.list();
    const absId = abstractDocId({ title, url: paper.url, ...meta });
    const matchedId = attachLibraryMatch(paper, docs).docId;
    const existing =
      docs.find(d => d.id === absId) ??
      (matchedId ? docs.find(d => d.id === matchedId) : undefined);
    if (existing?.kind === 'abstract') {
      const { doc, pages } = await deps.library.attachPdf(existing.id, bytes);
      if (pages.length && deps.library.hasSync(doc.id)) {
        deps.store.withDb(true, db => replaceDocPages(db, doc.id, pages));
      }
      return { doc: await finalize(doc), upgraded: true, mode: 'oa-pdf' };
    }
    const doc = await deps.library.importPdf(title, bytes, sourceUrl, docMeta);
    return { doc: await finalize(doc, true), upgraded: false, mode: 'oa-pdf' };
  };

  const saveAbstract = async (fallback: boolean): Promise<SaveGraphPaperResult> => {
    const doc = await deps.library.createAbstract({ title, url: paper.url, ...meta });
    return {
      doc: await finalize(doc, doc.kind === 'abstract'),
      mode: 'abstract',
      ...(fallback ? { fallback: 'abstract_only' as const, attachPdfSuggested: true } : {})
    };
  };

  if (mode === 'abstract') {
    return saveAbstract(false);
  }
  if (mode === 'oa-pdf') {
    const pdfUrl = paper.oaPdfUrl ?? arxiv?.pdfUrl;
    if (!pdfUrl) {
      throw new ServiceError(400, 'No open-access PDF URL is available for this paper.');
    }
    const res = await deps.readResource(pdfUrl, 'document');
    if (!isPdfBytes(res.bytes)) {
      throw new ServiceError(415, 'The open-access link did not return a valid PDF.');
    }
    return savePdf(res.bytes, paper.url ?? pdfUrl);
  }

  let upgraded = false;
  const intakeLibrary: IntakeLibrary = {
    importPdf: async (_name, bytes, sourceUrl, docMeta) => {
      const saved = await savePdf(bytes, sourceUrl ?? paper.url ?? '', docMeta ?? meta);
      upgraded = saved.upgraded ?? false;
      return saved.doc;
    },
    importWebDocument: async webInput => {
      const opened = await deps.library.importWebDocument(webInput);
      return { ...opened, doc: await finalize(opened.doc, true) };
    }
  };
  const readFast: ResourceReader = (url, kind, opts) =>
    deps.readResource(url, kind, { ...opts, signal: opts?.signal ?? AbortSignal.timeout(15_000) });
  const parsedDoi = parseAcademicInput(doi);
  const opened = await resolvePaperIntake(
    intakeLibrary,
    {
      arxiv,
      oaPdfUrl: paper.oaPdfUrl,
      doi: parsedDoi?.kind === 'doi' ? parsedDoi : undefined,
      sourceUrl: paper.url,
      arxivFormat: input.arxivFormat,
      defaultArxivFormat: deps.settings?.arxivFormat,
      meta,
      acceptDoiHtml: isSubstantialOaHtml,
      oaDoiUrl: d =>
        oaUrl(
          '/works/https://doi.org/' + encodeURIComponent(d.toLowerCase()),
          { select: 'best_oa_location' },
          deps.settings
        ),
      optional: true
    },
    readFast,
    parseWebArticle
  );
  if (!opened) {
    return saveAbstract(true);
  }
  if (opened.intake?.acquired === 'pdf') {
    return {
      doc: opened.doc,
      upgraded,
      mode: 'oa-pdf',
      ...(opened.arxivFallback ? { arxivFallback: opened.arxivFallback } : {})
    };
  }
  return { doc: opened.doc, upgraded: false, mode: 'oa-html' };
}
