import { XMLParser } from 'fast-xml-parser';
import { posix } from 'node:path';
import type { ArticleBlock, ArticleLayout } from '../shared/web-article.js';
import { fail, hash, isRecord } from './library-base.js';
import { openZip, type ZipArchive } from './zip-reader.js';

export interface LocalMediaAsset {
  mime: string;
  bytes: Buffer;
}
export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}
export type OoxmlPackage = ReturnType<typeof openOoxml>;
export type BlockCollector = ReturnType<OoxmlPackage['collector']>;
type RelMap = Map<string, { target: string; type: string }>;

const MAX_CHARS = 16_000_000;
const MAX_BLOCK = 20_000;
const RASTER_MIMES: readonly [string, string, RegExp][] = [
  ['image/png', 'png', /^89504e470d0a1a0a/],
  ['image/jpeg', 'jpg', /^ffd8ff/],
  ['image/gif', 'gif', /^474946383[79]61/],
  ['image/webp', 'webp', /^52494646.{8}57454250/]
];
const RUN_TAGS = { a: new Set(['a:t', 'a:br', 'a:tab']), w: new Set(['w:t', 'w:br', 'w:tab']) };
const RUN_SEP: Record<string, string> = { 'a:br': '\n', 'w:br': '\n', 'a:tab': ' ', 'w:tab': ' ' };
const xmlParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  trimValues: false,
  ignoreDeclaration: true,
  htmlEntities: true,
  maxNestedTags: 256,
  processEntities: { maxTotalExpansions: 200_000, maxExpandedLength: MAX_CHARS }
});
const cleanLine = (raw: string): string => raw.replace(/\s+/g, ' ').trim();
export const isWordDel = (n: XmlNode): boolean => n.tag === 'w:del';

type XmlInput = XmlNode | readonly XmlNode[] | undefined;

function toNodes(raw: unknown): XmlNode[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: XmlNode[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      continue;
    }
    const tag = Object.keys(item).find(k => k !== ':@' && k !== '#text');
    const body = tag ? item[tag] : undefined;
    if (!tag || !Array.isArray(body)) {
      continue;
    }
    const attrs: Record<string, string> = {};
    if (isRecord(item[':@'])) {
      Object.assign(attrs, item[':@']);
    }
    const text = body
      .map(c => (isRecord(c) && typeof c['#text'] === 'string' ? c['#text'] : ''))
      .join('');
    out.push({ tag, attrs, children: toNodes(body), text });
  }
  return out;
}

function parseXml(xml: string | undefined): XmlNode[] {
  if (!xml) {
    return [];
  }
  // SECURITY: OOXML (ECMA-376 Part 2 §9.1.4) forbids DOCTYPE; fast-xml-parser clamps
  // maxEntityCount/maxEntitySize to >= 1, so reject DOCTYPE explicitly before parsing.
  if (/<!DOCTYPE\b/i.test(xml)) {
    fail('This document contains invalid XML.', 400);
  }
  try {
    return toNodes(xmlParser.parse(xml));
  } catch {
    fail('This document contains invalid XML.', 400);
  }
}

export function collect(
  root: XmlInput,
  match: string | ReadonlySet<string>,
  skip?: (n: XmlNode) => boolean,
  descend = true,
  out: XmlNode[] = []
): XmlNode[] {
  if (!root) {
    return out;
  }
  const nodes = 'children' in root ? root.children : root;
  for (const n of nodes) {
    if (skip?.(n)) {
      continue;
    }
    const hit = typeof match === 'string' ? n.tag === match : match.has(n.tag);
    if (hit) {
      out.push(n);
    }
    if (!hit || descend) {
      collect(n.children, match, skip, descend, out);
    }
  }
  return out;
}

export const first = (root: XmlInput, tag: string) => collect(root, tag, undefined, false)[0];

export function extractRuns(
  root: XmlInput,
  prefix: 'a' | 'w',
  multiline = false,
  skip?: (n: XmlNode) => boolean
): string {
  const out = collect(root, RUN_TAGS[prefix], skip, false)
    .map(n => RUN_SEP[n.tag] ?? n.text)
    .join('');
  return multiline ? out.split('\n').map(cleanLine).filter(Boolean).join('\n') : cleanLine(out);
}

function readRels(archive: ZipArchive, partPath: string): RelMap {
  const dir = posix.dirname(partPath);
  const relsFile = posix.join(dir, '_rels', posix.basename(partPath) + '.rels');
  const out: RelMap = new Map();
  for (const { attrs: a } of collect(parseXml(archive.readText(relsFile)), 'Relationship')) {
    const t = a.Target ?? '';
    if (!a.Id || !t || /^external$/i.test(a.TargetMode ?? '')) {
      continue;
    }
    const target = t.startsWith('/') ? t.replace(/^\/+/, '') : posix.normalize(posix.join(dir, t));
    if (target && !/^(?:\.\.|\/)/.test(target)) {
      out.set(a.Id, { target, type: a.Type ?? '' });
    }
  }
  return out;
}

function addTable(add: (t: string, b: ArticleBlock) => void, table: XmlNode, prefix: 'a' | 'w') {
  const skip = prefix === 'w' ? isWordDel : undefined;
  let chunk: string[][] = [];
  let len = 0;
  const flush = () => {
    if (chunk.length) {
      add(chunk.map(r => r.join('\t')).join('\n'), { kind: 'table', cells: chunk });
      chunk = [];
      len = 0;
    }
  };
  for (const tr of table.children.filter(c => c.tag === `${prefix}:tr`)) {
    let row = tr.children
      .filter(c => c.tag === `${prefix}:tc`)
      .map(tc =>
        collect(tc, `${prefix}:p`, skip)
          .map(p => extractRuns(p, prefix, false, skip))
          .filter(Boolean)
          .join(' ')
      );
    if (!row.some(Boolean)) {
      continue;
    }
    if (row.join('\t').length > MAX_BLOCK) {
      const cap = Math.max(1, Math.floor((MAX_BLOCK - row.length + 1) / row.length));
      row = row.map(c => c.slice(0, cap));
    }
    const rowLen = row.join('\t').length;
    if (chunk.length && len + rowLen + 1 > MAX_BLOCK) {
      flush();
    }
    chunk.push(row);
    len += rowLen + (chunk.length > 1 ? 1 : 0);
  }
  flush();
}

function makeBlockAdder(paragraphs: string[], layout: ArticleLayout) {
  let chars = 0;
  return (text: string, block: ArticleBlock) => {
    const pieces =
      text.length > MAX_BLOCK && !block.image && !block.cells
        ? (text.match(/[\s\S]{1,20000}/g) ?? [])
        : [text];
    for (const raw of pieces) {
      const piece = raw.trim();
      if (!piece) {
        continue;
      }
      chars += piece.length;
      if (chars > MAX_CHARS || paragraphs.length >= 25_000) {
        fail('This document is too long to open in the reader.', 413);
      }
      paragraphs.push(piece);
      if (block.kind !== 'p') {
        layout['p-' + paragraphs.length] = block;
      }
    }
  };
}

export function openOoxml(bytes: Buffer) {
  const archive = openZip(bytes);
  const media = new Map<string, LocalMediaAsset>();
  const urls = new Map<string, string>();
  const xml = (partPath?: string) => (partPath ? parseXml(archive.readText(partPath)) : []);
  const coreRoots = xml('docProps/core.xml');
  const title = cleanLine(first(coreRoots, 'dc:title')?.text ?? '').slice(0, 250);
  const authors = cleanLine(first(coreRoots, 'dc:creator')?.text ?? '').slice(0, 300);
  const mediaUrl = (entry: string): string | undefined => {
    let url = urls.get(entry);
    if (!url) {
      const data = archive.read(entry);
      const hit =
        data?.length && data.length <= 10 * 1024 * 1024
          ? RASTER_MIMES.find(([, , re]) => re.test(data.toString('hex', 0, 12)))
          : undefined;
      if (!data || !hit) {
        return undefined;
      }
      url = `local:${hash(data).slice(0, 16)}.${hit[1]}`;
      media.set(url, { mime: hit[0], bytes: data });
      urls.set(entry, url);
    }
    return url;
  };
  return {
    archive,
    media,
    core: { ...(title ? { title } : {}), ...(authors ? { authors } : {}) },
    xml,
    rels: (partPath: string) => readRels(archive, partPath),
    collector(partPath: string) {
      const rels = readRels(archive, partPath);
      const paragraphs: string[] = [];
      const layout: ArticleLayout = {};
      const add = makeBlockAdder(paragraphs, layout);
      return {
        rels,
        paragraphs,
        layout,
        add,
        addTable: (table: XmlNode, prefix: 'a' | 'w') => addTable(add, table, prefix),
        addBlip(fallback: string, blip?: XmlNode, altEl?: XmlNode) {
          const entry = rels.get(blip?.attrs['r:embed'] ?? '')?.target;
          const url = entry ? mediaUrl(entry) : undefined;
          if (url) {
            const alt = cleanLine(altEl?.attrs.descr || altEl?.attrs.name || '').slice(0, 1024);
            add(alt || fallback, { kind: 'image', image: { url, alt } });
          }
        }
      };
    }
  };
}
