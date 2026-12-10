import { parentPort } from 'node:worker_threads';
import { Converter } from 'opencc-js/t2cn';
import type { TranslationPipeline } from '@huggingface/transformers';
import type { GlossaryEntry } from '../shared/glossary.js';
import { hasDecoderRepetition, translationQualityError } from '../shared/translation-quality.js';
import { protectedTerms, resolveHeading, type ProtectedTerm } from './local-translation-terms.js';

export interface TranslationBlock {
  literals?: string[];
  id: string;
  text: string;
}

export interface WorkerRequest {
  id: number;
  modelDir: string;
  paragraphs: readonly TranslationBlock[];
  glossary?: readonly GlossaryEntry[];
}

export type WorkerErrorCode = 'load_failed' | 'translation_failed' | 'bad_request';

export type WorkerResponse =
  | {
      id: number;
      ok: true;
      translations: Record<string, string>;
    }
  | {
      id: number;
      ok: false;
      error: string;
      code?: WorkerErrorCode;
    };

// WHY: Inlined to keep zod/rpc-schema out of the standalone local-translation-worker bundle.
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const simplify = Converter({ from: 't', to: 'cn' });
const englishSentences = new Intl.Segmenter('en', { granularity: 'sentence' });

let cachedModelDir: string | undefined;
let cachedModel: TranslationPipeline | undefined;

function isByline(source: string): boolean {
  const names = source.split(/[\s,&]+/).filter(word => word && word !== 'and');
  return (
    (names.length >= 8 || (names.length >= 3 && /,|&| and /.test(source))) &&
    names.every(name => /^\p{Lu}[\p{Ll}\p{M}'’-]+$|^\p{Lu}\.$/u.test(name)) &&
    !/\b(?:the|a|an|of|for|in|with|by|from|learning|methods?|networks?|models?)\b/i.test(source)
  );
}

function splitToFit(sentence: string, model: TranslationPipeline): string[] {
  if (model.tokenizer.encode(sentence).length <= 160) {
    return [sentence];
  }
  const middle = Math.floor(sentence.length / 2);
  const left = sentence.lastIndexOf(' ', middle);
  const right = sentence.indexOf(' ', middle);
  let cut = middle;
  if (left > middle / 2) {
    cut = left;
  } else if (right > 0 && right < sentence.length - 1) {
    cut = right;
  }
  return [
    ...splitToFit(sentence.slice(0, cut).trim(), model),
    ...splitToFit(sentence.slice(cut).trim(), model)
  ];
}

async function decode(source: string, model: TranslationPipeline): Promise<string> {
  if (!/[A-Za-z]{2}/.test(source)) {
    return simplify(source);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const options = attempt === 0 ? undefined : { no_repeat_ngram_size: 3 };
    const [row] = await model(source, options);
    const target = simplify(row?.translation_text.trim() ?? '');
    if (target && !translationQualityError(source, target)) {
      return target;
    }
  }
  throw new Error('Unusable model output.');
}

function preservesAllTerms(output: string, terms: readonly ProtectedTerm[]): boolean {
  const counts = new Map<string, number>();
  for (const { target } of terms) {
    counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return [...counts].every(([target, count]) => output.split(target).length - 1 >= count);
}

function maskTerms(
  source: string,
  terms: readonly ProtectedTerm[]
): { masked: string; fragments: string[]; offset: number } {
  const existing = new Set(
    Array.from(source.matchAll(/x\s*(\d+)\s*>/gi), match => Number(match[1]))
  );
  let offset = 1;
  while (terms.some((_, i) => existing.has(offset + i))) {
    offset += terms.length;
  }
  const fragments: string[] = [];
  let end = 0;
  let masked = '';
  for (const [index, term] of terms.entries()) {
    const prefix = source.slice(end, term.start);
    fragments.push(prefix);
    masked += prefix + '<x' + (offset + index) + '>';
    end = term.end;
  }
  fragments.push(source.slice(end));
  masked += source.slice(end);
  return { masked, fragments, offset };
}

function restoreTerms(
  output: string,
  source: string,
  terms: readonly ProtectedTerm[],
  offset: number
): string | undefined {
  const seen = new Set<number>();
  let valid = true;
  const restored = output.replace(/[<\x60'"‘“]\s*x\s*(\d+)\s*>/gi, (word, digits: string) => {
    const index = Number(digits) - offset;
    if (!terms[index] || seen.has(index)) {
      valid = false;
      return word;
    }
    seen.add(index);
    return terms[index].target;
  });
  if (valid && seen.size === terms.length && !hasDecoderRepetition(restored, source)) {
    return restored;
  }
  return undefined;
}

async function tryNaturalDecode(
  source: string,
  model: TranslationPipeline,
  terms: readonly ProtectedTerm[]
): Promise<string | undefined> {
  try {
    const natural = await decode(source, model);
    if (natural && preservesAllTerms(natural, terms)) {
      return natural;
    }
  } catch {
    /* Fall through to masked translation when natural decoding fails. */
  }
  return undefined;
}

async function translateSentence(
  source: string,
  model: TranslationPipeline,
  userGlossary: readonly GlossaryEntry[] = []
): Promise<string> {
  const terms = protectedTerms(source, userGlossary);
  if (!terms.length) {
    return decode(source, model);
  }
  if (terms.length === 1) {
    const [term] = terms;
    const before = source.slice(0, term.start);
    const after = source.slice(term.end);
    if (/^[\s\p{P}]*$/u.test(before + after)) {
      return before + term.target + after.replace(/\.$/, '。');
    }
  }
  const natural = await tryNaturalDecode(source, model, terms);
  if (natural) {
    return natural;
  }
  const { masked, fragments, offset } = maskTerms(source, terms);
  const restored = restoreTerms(await decode(masked, model), source, terms, offset);
  if (restored) {
    return restored;
  }
  // WHY: Rarely the model drops or duplicates a placeholder; decode intervening spans so each term is restored once.
  const parts: string[] = [];
  for (const [index, fragment] of fragments.entries()) {
    if (fragment.trim()) {
      parts.push(await decode(fragment.trim(), model));
    }
    if (terms[index]) {
      parts.push(terms[index].target);
    }
  }
  return parts.join(' ');
}

async function translatePassage(
  source: string,
  model: TranslationPipeline,
  userGlossary: readonly GlossaryEntry[] = []
): Promise<string> {
  const title = resolveHeading(source, userGlossary);
  if (title) {
    return title;
  }
  if (
    isByline(source) ||
    /^(?:[A-Z][\p{L}'’-]+ ){1,3}(?:Research|Laboratories|Labs)$/u.test(source)
  ) {
    return source;
  }
  const prepared = source.replace(/\bFig\.\s*(?=\d)/gi, 'Figure ');
  const parts = [...englishSentences.segment(prepared)].flatMap(({ segment }) =>
    splitToFit(segment.trim(), model)
  );
  const translated: string[] = [];
  for (const part of parts) {
    translated.push(await translateSentence(part, model, userGlossary));
  }
  return translated.join(' ');
}

function normalizeGlossary(raw: unknown): GlossaryEntry[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries: GlossaryEntry[] = [];
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.term !== 'string' || !entry.term.trim()) {
      continue;
    }
    const term = entry.term.trim();
    const translation =
      typeof entry.translation === 'string' && entry.translation.trim()
        ? entry.translation.trim()
        : undefined;
    entries.push(translation ? { term, translation } : { term });
  }
  return entries;
}

function parseParagraphs(raw: unknown): TranslationBlock[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const paragraphs: TranslationBlock[] = [];
  for (const item of raw) {
    if (!isObject(item) || typeof item.id !== 'string' || typeof item.text !== 'string') {
      return undefined;
    }
    const literals = item.literals;
    if (
      literals !== undefined &&
      (!Array.isArray(literals) || !literals.every(term => typeof term === 'string'))
    ) {
      return undefined;
    }
    paragraphs.push({ id: item.id, text: item.text, literals });
  }
  return paragraphs;
}

async function loadModel(modelDir: string): Promise<TranslationPipeline> {
  if (cachedModel && cachedModelDir === modelDir) {
    return cachedModel;
  }
  if (cachedModel) {
    const stale = cachedModel;
    cachedModel = undefined;
    cachedModelDir = undefined;
    await stale.dispose().catch(() => undefined);
  }
  const { env, pipeline } = await import('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  const loaded = await pipeline<'translation'>('translation', modelDir, {
    dtype: 'q8',
    device: 'cpu',
    local_files_only: true,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 }
  });
  cachedModel = loaded;
  cachedModelDir = modelDir;
  return loaded;
}

async function handleRequest(raw: unknown): Promise<WorkerResponse | undefined> {
  if (!isObject(raw) || typeof raw.id !== 'number') {
    return undefined;
  }
  const { id } = raw;
  const paragraphs = parseParagraphs(raw.paragraphs);
  if (typeof raw.modelDir !== 'string' || !paragraphs) {
    return { id, ok: false, code: 'bad_request', error: 'Bad worker request.' };
  }
  let model: TranslationPipeline;
  try {
    model = await loadModel(raw.modelDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Model load failed.';
    return { id, ok: false, code: 'load_failed', error: message };
  }
  const userGlossary = normalizeGlossary(raw.glossary);
  try {
    const translations: Record<string, string> = {};
    for (const item of paragraphs) {
      translations[item.id] = await translatePassage(item.text, model, [
        ...(item.literals ?? []).map(term => ({ term, translation: term })),
        ...userGlossary
      ]);
    }
    return { id, ok: true, translations };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Translation failed.';
    return { id, ok: false, code: 'translation_failed', error: message };
  }
}

if (parentPort) {
  const port = parentPort;
  let queue: Promise<void> = Promise.resolve();
  port.on('message', (raw: unknown) => {
    queue = queue.then(async () => {
      const response = await handleRequest(raw);
      if (response) {
        port.postMessage(response);
      }
    });
  });
}
