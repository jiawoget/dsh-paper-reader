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
const DOI_RE = /^10\.\d{4,9}\/[^\s<>"]+$/i;
const arxiv = (id: string, versionedId: string, explicitFormat?: ArxivFormat): AcademicTarget => ({
  kind: 'arxiv',
  id,
  versionedId,
  htmlUrl: 'https://arxiv.org/html/' + versionedId,
  absUrl: 'https://arxiv.org/abs/' + versionedId,
  pdfUrl: 'https://arxiv.org/pdf/' + versionedId + '.pdf',
  ...(explicitFormat ? { explicitFormat } : {})
});

function doiTarget(raw: string): AcademicTarget | null {
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {}
  const doi = decoded.replace(/[.,;]+$/, '').trim();
  return DOI_RE.test(doi) && !/\\/.test(decoded) && !/(?:^|\/)\.\.(?:\/|$)/.test(decoded)
    ? { kind: 'doi', doi, url: 'https://doi.org/' + encodeURI(doi) }
    : null;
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
  const ver = (s: string) => /(v\d+)\/?$/i.exec(s)?.[1]?.toLowerCase() ?? '';
  if (scheme === 'http' || scheme === 'https') {
    const url = URL.parse(text);
    if (!url || url.username || url.password) {
      return null;
    }
    if (/(?:^|\.)arxiv\.org$/i.test(url.hostname)) {
      const m = ARXIV_URL_RE.exec(url.pathname);
      if (!m) {
        return { kind: 'url', url: url.href };
      }
      const seg = m[1].toLowerCase();
      const versionedId = m[2].toLowerCase();
      const fmt: ArxivFormat | undefined =
        seg === 'pdf' ? 'pdf' : seg === 'html' ? 'html' : undefined;
      return arxiv(extractArxivId(url.href) ?? versionedId.replace(/v\d+$/, ''), versionedId, fmt);
    }
    if (/^(?:dx\.)?doi\.org$/i.test(url.hostname)) {
      const id = extractArxivId(url.href);
      return id
        ? arxiv(id, id + ver(url.pathname))
        : doiTarget(url.pathname.slice(1).replace(/\/+$/, ''));
    }
    return { kind: 'url', url: url.href };
  }
  const id = extractArxivId(text);
  return id ? arxiv(id, id + ver(text)) : doiTarget(text.replace(/^doi:\s*/i, '').trim());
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
  const text = String(raw).trim();
  if (/^https?:\/\//i.test(text)) {
    const url = URL.parse(text);
    if (url && /(?:^|\.)arxiv\.org$/i.test(url.hostname)) {
      const seg = ARXIV_URL_RE.exec(url.pathname)?.[1]?.toLowerCase();
      if (seg === 'abs') {
        return 'arxiv-abs';
      }
      if (seg === 'pdf') {
        return 'arxiv-pdf';
      }
      if (seg === 'html') {
        return 'arxiv-html';
      }
    }
  }
  return 'arxiv-id';
}
