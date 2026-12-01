import { normalizeDoi } from './academic-utils.js';
import { extractArxivId } from './citation-export.js';
import type { ArxivFormat } from './core-types.js';

export type IntakeInputKind =
  'arxiv-id' | 'arxiv-abs' | 'arxiv-html' | 'arxiv-pdf' | 'doi' | 'pdf-url' | 'web-url';
export type IntakeCarrier = 'html' | 'pdf';
export type IntakeFallbackReason =
  'arxiv-html-unavailable' | 'arxiv-pdf-unavailable' | 'arxiv-abs-fallback' | 'doi-pdf-unavailable';
export interface IntakeMetadata {
  inputKind: IntakeInputKind;
  preferred?: IntakeCarrier;
  acquired: IntakeCarrier;
  fallback?: IntakeFallbackReason;
}

export type AcademicTarget =
  | {
      kind: 'arxiv';
      id: string;
      versionedId: string;
      htmlUrl: string;
      absUrl: string;
      pdfUrl: string;
      explicitFormat?: ArxivFormat;
    }
  | { kind: 'doi'; doi: string; url: string }
  | { kind: 'url'; url: string };

const ARXIV_URL_RE =
  /^\/(abs|pdf|html)\/((?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?)(?:\.pdf)?\/?$/i;
const ARXIV_SEGMENT_FORMAT: Partial<Record<string, ArxivFormat>> = { pdf: 'pdf', html: 'html' };
const ARXIV_SEGMENT_KIND: Partial<Record<string, IntakeInputKind>> = {
  abs: 'arxiv-abs',
  pdf: 'arxiv-pdf',
  html: 'arxiv-html'
};

const arxiv = (id: string, versionedId: string, explicitFormat?: ArxivFormat): AcademicTarget => ({
  kind: 'arxiv',
  id,
  versionedId,
  htmlUrl: 'https://arxiv.org/html/' + versionedId,
  absUrl: 'https://arxiv.org/abs/' + versionedId,
  pdfUrl: 'https://arxiv.org/pdf/' + versionedId + '.pdf',
  ...(explicitFormat ? { explicitFormat } : {})
});

const versionSuffix = (s: string): string => /(v\d+)\/?$/i.exec(s)?.[1]?.toLowerCase() ?? '';

function doiTarget(raw: string): AcademicTarget | null {
  const doi = normalizeDoi(raw, { strict: true, stripTrailingPunct: true });
  return doi ? { kind: 'doi', doi, url: 'https://doi.org/' + encodeURI(doi) } : null;
}

function parseHttpTarget(text: string): AcademicTarget | null {
  const url = URL.parse(text);
  if (!url || url.username || url.password) {
    return null;
  }
  if (/(?:^|\.)arxiv\.org$/i.test(url.hostname)) {
    const m = ARXIV_URL_RE.exec(url.pathname);
    if (!m) {
      return { kind: 'url', url: url.href };
    }
    const versionedId = m[2].toLowerCase();
    return arxiv(
      extractArxivId(url.href) ?? versionedId.replace(/v\d+$/, ''),
      versionedId,
      ARXIV_SEGMENT_FORMAT[m[1].toLowerCase()]
    );
  }
  if (/^(?:dx\.)?doi\.org$/i.test(url.hostname)) {
    const id = extractArxivId(url.href);
    return id
      ? arxiv(id, id + versionSuffix(url.pathname))
      : doiTarget(url.pathname.slice(1).replace(/\/+$/, ''));
  }
  return { kind: 'url', url: url.href };
}

export function parseAcademicInput(raw: unknown): AcademicTarget | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const text = raw.trim();
  if (!text || text.length > 8192 || /[\u0000-\u001f\u007f]/.test(text)) {
    return null;
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (scheme && !['http', 'https', 'arxiv', 'doi'].includes(scheme)) {
    return null;
  }
  if (scheme === 'http' || scheme === 'https') {
    return parseHttpTarget(text);
  }
  const id = extractArxivId(text);
  return id ? arxiv(id, id + versionSuffix(text)) : doiTarget(text.replace(/^doi:\s*/i, '').trim());
}

export function classifyAcademicInput(raw: unknown): IntakeInputKind | null {
  const target = parseAcademicInput(raw);
  if (!target) {
    return null;
  }
  if (target.kind === 'doi') {
    return 'doi';
  }
  if (target.kind === 'url') {
    return /\.pdf$/i.test(new URL(target.url).pathname) ? 'pdf-url' : 'web-url';
  }
  const url = URL.parse(String(raw).trim());
  const seg =
    url && /(?:^|\.)arxiv\.org$/i.test(url.hostname)
      ? ARXIV_URL_RE.exec(url.pathname)?.[1]?.toLowerCase()
      : undefined;
  return (seg && ARXIV_SEGMENT_KIND[seg]) || 'arxiv-id';
}
