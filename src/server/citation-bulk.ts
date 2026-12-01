import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initSync, parse as parseBibTeXRaw, type FieldValue } from '@retorquere/bibtex-parser';
import { parse as parseCsvSync } from 'csv-parse/sync';
import { stringify as stringifyCsvSync } from 'csv-stringify/sync';
import {
  neutralizeCsvFormula,
  type BulkRefEntry,
  type BulkRefFormat
} from '../shared/citation-bulk.js';
import {
  buildCitationMetadata,
  extractYear,
  formatBibTeX,
  formatRIS
} from '../shared/citation-export.js';
import type { DocumentInfo } from '../shared/core-types.js';

const CSV_COLUMNS = ['title', 'authors', 'year', 'venue', 'doi', 'url', 'abstract', 'tags'];
const MAX_BIBTEX_BRACE_DEPTH = 256;
const BIBTEX_PARSE_OPTIONS = {
  english: [] as string[],
  caseProtection: 'off' as const,
  fieldMode: {
    author: 'literallist' as const,
    title: 'literal' as const,
    booktitle: 'literal' as const
  }
};
const RIS_CONTINUABLE_TAGS = new Set(['TI', 'T1', 'AB', 'N2']);

let bibtexWasmReady = false;

function ensureBibTeXReady(): void {
  if (bibtexWasmReady) {
    return;
  }
  const wasmUrl = import.meta.resolve('@retorquere/bibtex-parser/bibtex_parser_bg.wasm');
  initSync({ module: readFileSync(fileURLToPath(wasmUrl)) });
  bibtexWasmReady = true;
}

function clean(raw?: string): string | undefined {
  return raw?.normalize('NFC').replace(/\s+/g, ' ').trim() || undefined;
}

function splitTags(raw?: string): string[] | undefined {
  const tags =
    raw
      ?.split(/[;,]/)
      .map(s => s.trim())
      .filter(Boolean) ?? [];
  return tags.length ? [...new Set(tags)] : undefined;
}

function makeEntry(raw: Partial<BulkRefEntry>): BulkRefEntry | undefined {
  const title = clean(raw.title);
  if (!title) {
    return undefined;
  }
  return {
    title,
    paperTitle: title,
    ...(raw.authors && { authors: raw.authors }),
    ...(raw.venue && { venue: raw.venue }),
    ...(raw.publisher && { publisher: raw.publisher }),
    ...(raw.year && { year: raw.year }),
    ...(raw.doi && { doi: raw.doi }),
    ...(raw.url && { url: raw.url }),
    ...(raw.abstract && { abstract: raw.abstract }),
    ...(raw.tags?.length && { tags: [...new Set(raw.tags)] })
  };
}

function readFieldStrings(value: FieldValue | undefined): string[] {
  const raw = Array.isArray(value) ? value : [value];
  return raw
    .filter((item): item is string => typeof item === 'string')
    .map(clean)
    .filter((text): text is string => Boolean(text));
}

function readFieldText(value: FieldValue | undefined): string | undefined {
  const items = readFieldStrings(value);
  return items.length ? items.join('; ') : undefined;
}

const BIB_VENUE_FIELDS = [
  'journal',
  'journaltitle',
  'booktitle',
  'howpublished',
  'institution',
  'school'
] as const;

function bibEntryToRef(fields: Partial<Record<string, FieldValue>>): BulkRefEntry | undefined {
  const authorList = readFieldStrings(fields.author).filter(name => !/^others$/i.test(name));
  const venue = BIB_VENUE_FIELDS.map(key => readFieldText(fields[key])).find(Boolean);
  const rawDoi = readFieldText(fields.doi);
  const eprint = readFieldText(fields.eprint);
  const archivePrefix = readFieldText(fields.archiveprefix) ?? '';
  const arxivUrl =
    eprint && /arxiv/i.test(archivePrefix) ? `https://arxiv.org/abs/${eprint}` : undefined;
  const tags = [
    ...readFieldStrings(fields.keywords).flatMap(item => splitTags(item) ?? []),
    ...(splitTags(readFieldText(fields.tags)) ?? [])
  ];

  return makeEntry({
    title: readFieldText(fields.title),
    authors: authorList.length ? authorList.join('; ') : undefined,
    venue,
    publisher: readFieldText(fields.publisher),
    year: extractYear(readFieldText(fields.year), readFieldText(fields.date)),
    doi: rawDoi ? clean(rawDoi.replace(/\\([%&#_$])/g, '$1')) : undefined,
    url: readFieldText(fields.url) ?? arxivUrl,
    abstract: readFieldText(fields.abstract),
    tags: tags.length ? tags : undefined
  });
}

// SECURITY: Guard the Rust WASM parser against deep `{` nesting that can overflow its stack and poison the singleton instance.
function exceedsBraceDepth(text: string, limit: number): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') {
      depth++;
      if (depth > limit) {
        return true;
      }
    } else if (ch === '}' && depth > 0) {
      depth--;
    }
  }
  return false;
}

function parseBibTeX(text: string): BulkRefEntry[] {
  if (exceedsBraceDepth(text, MAX_BIBTEX_BRACE_DEPTH)) {
    return [];
  }
  ensureBibTeXReady();
  try {
    return parseBibTeXRaw(text, BIBTEX_PARSE_OPTIONS)
      .entries.map(entry => bibEntryToRef(entry.fields))
      .filter((ref): ref is BulkRefEntry => Boolean(ref));
  } catch {
    return [];
  }
}

function risFieldsToRef(fields: Record<string, string[]>): BulkRefEntry | undefined {
  const arxiv = (fields.N1 ?? []).map(n => /^arxiv:\s*(\S+)/i.exec(n)?.[1]).find(Boolean);
  const authors = [...(fields.AU ?? []), ...(fields.A1 ?? [])]
    .map(s => s.trim())
    .filter(Boolean)
    .join('; ');
  return makeEntry({
    title: (fields.TI ?? fields.T1)?.join(' '),
    authors: authors || undefined,
    venue: clean((fields.JF ?? fields.JO ?? fields.T2 ?? fields.JA)?.[0]),
    publisher: clean(fields.PB?.[0]),
    year: extractYear((fields.PY ?? fields.Y1 ?? fields.DA)?.[0]),
    doi: clean(fields.DO?.[0]),
    url:
      clean((fields.UR ?? fields.L1)?.[0]) ??
      (arxiv ? `https://arxiv.org/abs/${arxiv}` : undefined),
    abstract: clean((fields.AB ?? fields.N2)?.join('\n')),
    tags: (fields.KW ?? []).map(s => s.trim()).filter(Boolean)
  });
}

function appendRisContinuation(
  fields: Record<string, string[]>,
  lastTag: string,
  line: string
): void {
  const trimmed = line.trim();
  const current = trimmed && RIS_CONTINUABLE_TAGS.has(lastTag) ? fields[lastTag] : undefined;
  if (current?.length) {
    current[current.length - 1] += ' ' + trimmed;
  }
}

function parseRIS(text: string): BulkRefEntry[] {
  const out: BulkRefEntry[] = [];
  let fields: Record<string, string[]> = {};
  let lastTag = '';
  const flush = () => {
    const entry = risFieldsToRef(fields);
    if (entry) {
      out.push(entry);
    }
    fields = {};
    lastTag = '';
  };
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9])\s{1,2}-\s?(.*)$/.exec(line);
    if (!match) {
      appendRisContinuation(fields, lastTag, line);
      continue;
    }
    const [, tag, value] = match;
    if (tag === 'ER') {
      flush();
      continue;
    }
    if (tag === 'TY' && Object.keys(fields).length) {
      flush();
    }
    (fields[tag] ??= []).push(value.trim());
    lastTag = tag;
  }
  if (Object.keys(fields).length) {
    flush();
  }
  return out;
}

function parseCsvRows(text: string): string[][] {
  try {
    return parseCsvSync(text, {
      bom: true,
      relax_column_count: true,
      relax_quotes: true,
      skip_empty_lines: true
    }).filter(row => row.some(cell => cell.trim()));
  } catch {
    return [];
  }
}

function parseCsv(text: string): BulkRefEntry[] {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    return [];
  }
  const headers = new Map<string, number>();
  rows[0].forEach((header, idx) => {
    const key = header.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (key && !headers.has(key)) {
      headers.set(key, idx);
    }
  });
  const col = (row: string[], ...keys: string[]) =>
    keys
      .map(key => headers.get(key))
      .filter((idx): idx is number => idx !== undefined)
      .map(idx => row[idx]?.trim())
      .find(Boolean);

  return rows
    .slice(1)
    .map(row =>
      makeEntry({
        title: col(row, 'title', 'papertitle', 'documenttitle'),
        authors: clean(col(row, 'authors', 'author', 'creators')),
        year: extractYear(col(row, 'year', 'publicationyear', 'date')),
        venue: clean(col(row, 'venue', 'journal', 'booktitle', 'publication', 'conference')),
        publisher: clean(col(row, 'publisher')),
        doi: clean(col(row, 'doi')),
        url: clean(col(row, 'url', 'link')),
        abstract: col(row, 'abstract', 'summary'),
        tags: splitTags(col(row, 'tags', 'keywords', 'collections'))
      })
    )
    .filter((entry): entry is BulkRefEntry => Boolean(entry));
}

function resolveFormat(text: string, format: BulkRefFormat | 'auto'): BulkRefFormat {
  if (format !== 'auto') {
    return format;
  }
  if (/^\s*@[a-z]+\s*[{(]/im.test(text)) {
    return 'bibtex';
  }
  if (/^\s*TY\s{1,2}-/m.test(text)) {
    return 'ris';
  }
  return 'csv';
}

export function parseBulkRefs(
  text: string,
  format: BulkRefFormat | 'auto' = 'auto'
): BulkRefEntry[] {
  const trimmed = text.replace(/^\ufeff/, '').trim();
  if (!trimmed) {
    return [];
  }
  const resolved = resolveFormat(trimmed, format);
  if (resolved === 'bibtex') {
    return parseBibTeX(trimmed);
  }
  if (resolved === 'ris') {
    return parseRIS(trimmed);
  }
  return parseCsv(trimmed);
}

export function exportBulkRefs(docs: readonly DocumentInfo[], format: BulkRefFormat): string {
  if (format === 'bibtex' || format === 'ris') {
    const render = format === 'bibtex' ? formatBibTeX : formatRIS;
    return docs.map(d => render(buildCitationMetadata(d))).join('\n\n') + (docs.length ? '\n' : '');
  }
  const rows = docs.map(doc => {
    const meta = buildCitationMetadata(doc);
    return [
      meta.title,
      (meta.authors ?? []).join('; '),
      meta.year ?? '',
      meta.venue ?? '',
      meta.doi ?? '',
      meta.url ?? '',
      meta.abstract ?? '',
      (doc.meta?.tags ?? []).join('; ')
    ].map(neutralizeCsvFormula);
  });
  return stringifyCsvSync(rows, {
    header: true,
    columns: CSV_COLUMNS,
    record_delimiter: '\n',
    quoted_match: /\r/
  });
}
