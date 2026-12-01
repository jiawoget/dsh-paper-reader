import type { Operations } from '../shared/types.js';
import { sample, type Library } from './library.js';
import { extractPdfPages } from './pdf-text.js';
import type { ReaderStore } from './reader-store.js';
import { getDocPages } from './research-store.js';
import { single, type Input } from './service-types.js';

const START_SOLO = /^(?:abstract|a\s+b\s+s\s+t\s+r\s+a\s+c\s+t|摘\s*要)\s*[:：.—–-]?\s*$/iu;
const START_INLINE = /^(?:abstract|摘\s*要)\s*[:：.—–-]+\s*(\S.*)$/iu;
const STOP_KNOWN =
  /^(?:(?:1(?:\.0)?|I|一)\s*[.、)]?\s*(?:(?:introduction|background|overview|motivation|preliminaries|related\s+work|problem)\b|引言|绪论|前言|背景)|(?:keywords?|key\s+words|index\s+terms|ccs\s+concepts|categories\s+and\s+subject|general\s+terms|关键词|关键字|中图分类号)(?:\s*[:：.—–-]|\s*$)|(?:introduction|background|引言|绪论)\s*$|acm\s+reference\s+format|permission\s+to\s+make\s+digital|©\s*\d{4}\b)/iu;
const STOP_HEADING =
  /^(?:1(?:\.0)?\.?|I\.)\s+(?:[A-Z]{2,}|[A-Z][a-z]+)(?:\s+(?:[A-Z][A-Za-z0-9-]*|and|of|the|in|for|on|to|with|a|an)){0,5}$/u;
const MAX_ABSTRACT_CHARS = 3500;

function trimAbstract(text: string): string {
  if (text.length <= MAX_ABSTRACT_CHARS) {
    return text;
  }
  const slice = text.slice(0, MAX_ABSTRACT_CHARS);
  const sentence = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('。'));
  if (sentence >= 400) {
    return slice.slice(0, sentence + 1).trim();
  }
  const space = slice.lastIndexOf(' ');
  return (space >= 400 ? slice.slice(0, space) : slice).trim() + '…';
}

export function extractAbstractFromText(text: string): string | null {
  let started = false;
  let charCount = 0;
  const body: string[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    if (!started) {
      if (START_SOLO.test(line)) {
        started = true;
        continue;
      }
      const inline = START_INLINE.exec(line);
      if (inline) {
        started = true;
        const first = inline[1].trim();
        body.push(first);
        charCount += first.length;
      }
      continue;
    }
    if (STOP_KNOWN.test(line) || STOP_HEADING.test(line)) {
      if (!body.length) {
        started = false;
        continue;
      }
      break;
    }
    body.push(line);
    charCount += line.length + 1;
    if (charCount > MAX_ABSTRACT_CHARS + 300) {
      break;
    }
  }
  const cleaned = body.join(' ').replace(/\s+/g, ' ').trim();
  return cleaned.length >= 20 ? trimAbstract(cleaned) : null;
}

export async function resolveDocAbstract(
  input: Input,
  deps: { store: ReaderStore; library: Library }
): Promise<Operations['library.abstract'][1]> {
  const doc = await deps.library.get(single(input.docId, 'document ID', 512, true));
  const existing = doc.abstract?.trim();
  if (existing) {
    return { docId: doc.id, abstract: existing, source: 'metadata' };
  }
  if (doc.kind === 'abstract') {
    return { docId: doc.id, abstract: null, source: 'none' };
  }
  const candidates: string[] = [];
  if (doc.kind === 'web' && !doc.book) {
    if (doc.paragraphs?.length) {
      candidates.push(doc.paragraphs.slice(0, 24).join('\n\n'));
    }
  } else {
    for (const p of deps.store.withDb(false, db => getDocPages(db, doc.id).slice(0, 2))) {
      if (p.text.trim()) {
        candidates.push(p.text);
      }
    }
    if (!candidates.length && doc.book) {
      const sec = deps.library.cachedSection(doc, 1);
      if (sec?.paragraphs?.length) {
        candidates.push(sec.paragraphs.slice(0, 24).join('\n\n'));
      }
    } else if (!candidates.length && doc.kind === 'pdf') {
      try {
        for (const p of await extractPdfPages(await deps.library.bytes(doc.id), 2)) {
          if (p.text.trim()) {
            candidates.push(p.text);
          }
        }
      } catch {}
    }
  }
  const found =
    candidates.map(extractAbstractFromText).find((v): v is string => Boolean(v)) ?? null;
  if (!found) {
    return { docId: doc.id, abstract: null, source: 'none' };
  }
  if (doc.id !== sample.id && deps.library.hasSync(doc.id)) {
    await deps.library.updateMeta({ id: doc.id, abstract: found }).catch(() => undefined);
  }
  return { docId: doc.id, abstract: found, source: 'page_text' };
}
