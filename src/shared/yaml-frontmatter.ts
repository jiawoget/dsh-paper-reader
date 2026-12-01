import { parse, stringify } from 'yaml';

export type YamlFrontmatterValue = string | number | boolean | readonly string[] | undefined;

export interface ParsedYamlFrontmatter {
  data: Record<string, unknown>;
  body: string;
}

const MAX_FRONTMATTER_CHARS = 64_000;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EMPTY_FENCE = /^(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const CLOSE_FENCE = /\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;
const CONTROL_CHARS = /[\r\n\u0000-\u001f\u007f-\u009f\u2028\u2029\ufffe\uffff]+/g;

const emptyRecord = (): Record<string, unknown> => Object.create(null) as Record<string, unknown>;

const sanitizeInline = (text: string): string => text.replace(CONTROL_CHARS, ' ').trim();

function sanitizeParsedObject(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw instanceof Date) {
    return emptyRecord();
  }
  const safe = emptyRecord();
  for (const [key, value] of Object.entries(raw)) {
    if (!FORBIDDEN_KEYS.has(key)) {
      safe[key] = value;
    }
  }
  return safe;
}

export function parseYamlFrontmatter(raw: string): ParsedYamlFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { data: emptyRecord(), body: normalized };
  }
  const rest = normalized.slice(4);
  const emptyMatch = EMPTY_FENCE.exec(rest);
  if (emptyMatch) {
    return { data: emptyRecord(), body: rest.slice(emptyMatch[0].length) };
  }
  const closeMatch = CLOSE_FENCE.exec(rest);
  if (!closeMatch) {
    return { data: emptyRecord(), body: normalized };
  }
  const header = rest.slice(0, closeMatch.index);
  const body = rest.slice(closeMatch.index + closeMatch[0].length);
  if (header.length > MAX_FRONTMATTER_CHARS) {
    return { data: emptyRecord(), body };
  }
  try {
    const parsed: unknown = parse(header, {
      maxAliasCount: 25,
      uniqueKeys: false,
      prettyErrors: false
    });
    return { data: sanitizeParsedObject(parsed), body };
  } catch {
    return { data: emptyRecord(), body };
  }
}

function sanitizeFieldValue(
  value: YamlFrontmatterValue
): string | number | boolean | string[] | undefined {
  if (typeof value === 'string') {
    return sanitizeInline(value) || undefined;
  }
  if (Array.isArray(value)) {
    const list = value.map(sanitizeInline).filter(Boolean);
    return list.length ? list : undefined;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  return typeof value === 'boolean' ? value : undefined;
}

export function stringifyYamlFrontmatter(fields: Record<string, YamlFrontmatterValue>): string {
  const clean: Record<string, string | number | boolean | string[]> = {};
  for (const [key, value] of Object.entries(fields)) {
    const sanitized = sanitizeFieldValue(value);
    if (sanitized !== undefined) {
      clean[key] = sanitized;
    }
  }
  if (!Object.keys(clean).length) {
    return '---\n---';
  }
  const serialized = stringify(clean, {
    defaultStringType: 'QUOTE_DOUBLE',
    defaultKeyType: 'PLAIN',
    lineWidth: 0,
    indentSeq: true
  }).trimEnd();
  return `---\n${serialized}\n---`;
}
