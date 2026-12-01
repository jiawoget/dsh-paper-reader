import { stdin, stdout } from 'node:process';
import { Converter } from 'opencc-js/t2cn';
import type { TranslationPipeline } from '@huggingface/transformers';
import type { GlossaryEntry } from '../shared/glossary.js';
import { hasDecoderRepetition, translationQualityError } from '../shared/translation-quality.js';
import {
  normalizeModelTerms,
  protectedTerms,
  resolveHeading,
  type ProtectedTerm
} from './local-translation-terms.js';

// WHY: Inlined to keep zod/rpc-schema out of the standalone local-translation-worker bundle.
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const simplify = Converter({ from: 't', to: 'cn' });
const englishSentences = new Intl.Segmenter('en', { granularity: 'sentence' });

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
  const cut = left > middle / 2 ? left : right > 0 && right < sentence.length - 1 ? right : middle;
  return [
    ...splitToFit(sentence.slice(0, cut).trim(), model),
    ...splitToFit(sentence.slice(cut).trim(), model)
  ];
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

async function decode(
  source: string,
  model: TranslationPipeline,
  terms: readonly ProtectedTerm[] = []
): Promise<string> {
  if (!/[A-Za-z]{2}/.test(source)) {
    return simplify(source);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const options = attempt === 0 ? undefined : { no_repeat_ngram_size: 3 };
    const [row] = await model(source, options);
    const target = normalizeModelTerms(simplify(row?.translation_text.trim() ?? ''), terms);
    if (target && !translationQualityError(source, target)) {
      return target;
    }
  }
  throw new Error('Unusable model output.');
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

  let natural = '';
  try {
    natural = await decode(source, model, terms);
  } catch {
    natural = '';
  }
  if (natural) {
    const counts = new Map<string, number>();
    for (const { target } of terms) {
      counts.set(target, (counts.get(target) ?? 0) + 1);
    }
    if ([...counts].every(([target, count]) => natural.split(target).length - 1 >= count)) {
      return natural;
    }
  }

  const fragments: string[] = [];
  const existing = new Set(
    Array.from(source.matchAll(/x\s*(\d+)\s*>/gi), match => Number(match[1]))
  );
  let end = 0;
  let offset = 1;
  while (terms.some((_, i) => existing.has(offset + i))) {
    offset += terms.length;
  }
  let masked = '';
  for (const [index, term] of terms.entries()) {
    const prefix = source.slice(end, term.start);
    fragments.push(prefix);
    masked += prefix + '<x' + (offset + index) + '>';
    end = term.end;
  }
  fragments.push(source.slice(end));
  masked += source.slice(end);
  const output = await decode(masked, model);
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
  // Rarely the model drops or duplicates a marker. Translate the intervening
  // text separately so every identifier is restored exactly once in that case.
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

async function run(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const bytes of stdin) {
    chunks.push(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes));
  }
  const request: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (
    !isObject(request) ||
    typeof request.directory !== 'string' ||
    !Array.isArray(request.blocks)
  ) {
    throw new Error('Bad worker request.');
  }
  let model: TranslationPipeline;
  try {
    const { env, pipeline } = await import('@huggingface/transformers');
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    model = await pipeline<'translation'>('translation', request.directory, {
      dtype: 'q8',
      device: 'cpu',
      local_files_only: true,
      session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 }
    });
  } catch {
    stdout.write(JSON.stringify({ failure: 'load' }));
    return;
  }
  const userGlossary: GlossaryEntry[] = [];
  if (Array.isArray(request.glossary)) {
    for (const entry of request.glossary) {
      if (!isObject(entry) || typeof entry.term !== 'string' || !entry.term.trim()) {
        continue;
      }
      const translation =
        typeof entry.translation === 'string' && entry.translation.trim()
          ? entry.translation.trim()
          : undefined;
      userGlossary.push(
        translation ? { term: entry.term.trim(), translation } : { term: entry.term.trim() }
      );
    }
  }
  try {
    const translations: Record<string, string> = {};
    for (const item of request.blocks) {
      if (!isObject(item) || typeof item.id !== 'string' || typeof item.text !== 'string') {
        throw new Error('Bad passage.');
      }
      translations[item.id] = await translatePassage(item.text, model, userGlossary);
    }
    stdout.write(JSON.stringify({ translations }));
  } finally {
    await model.dispose();
  }
}
run().catch(() => stdout.write(JSON.stringify({ failure: 'translation' })));
