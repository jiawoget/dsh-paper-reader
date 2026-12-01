import { XMLParser } from 'fast-xml-parser';
import { isRecord } from './library-base.js';

export interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  parts: (string | XmlNode)[];
  text: string;
}
type XmlInput = XmlNode | readonly XmlNode[] | undefined;

const INLINE_TAGS = new Set(['i', 'italic', 'b', 'bold', 'em', 'strong', 'sub', 'sup', 'u', 'sc']);
const XML_PARSER = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseTagValue: false,
  trimValues: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  htmlEntities: true,
  maxNestedTags: 256,
  processEntities: {
    maxEntityCount: 20,
    maxEntitySize: 1024,
    maxExpansionDepth: 2,
    maxTotalExpansions: 200_000,
    maxExpandedLength: 16_000_000
  }
});

const toParts = (raw: unknown, lower: boolean): (string | XmlNode)[] =>
  (Array.isArray(raw) ? raw.filter(isRecord) : []).flatMap<string | XmlNode>(item => {
    if (typeof item['#text'] === 'string') {
      return [item['#text']];
    }
    const rawTag = Object.keys(item).find(k => k !== ':@' && k !== '#text');
    if (!rawTag || !Array.isArray(item[rawTag])) {
      return [];
    }
    const nested = toParts(item[rawTag], lower);
    const attrs = isRecord(item[':@'])
      ? Object.fromEntries(
          Object.entries(item[':@']).map(([k, v]) => [lower ? k.toLowerCase() : k, String(v)])
        )
      : {};
    return [
      {
        tag: lower ? rawTag.toLowerCase() : rawTag,
        attrs,
        children: nested.filter((p): p is XmlNode => typeof p !== 'string'),
        parts: nested,
        text: nested.filter((p): p is string => typeof p === 'string').join('')
      }
    ];
  });

export function parseXml(xml: string | undefined, onInvalid?: () => never): XmlNode[] {
  if (!xml) {
    return [];
  }
  // SECURITY: Strict mode (OOXML, ECMA-376) forbids DOCTYPE entirely; loose mode (Atom/JATS)
  // allows standard JATS PUBLIC/SYSTEM DOCTYPE headers while rejecting inline <!ENTITY declarations.
  try {
    if (onInvalid ? /<!DOCTYPE\b/i.test(xml) : /<!ENTITY\b/i.test(xml)) {
      throw new Error('blocked');
    }
    return toParts(XML_PARSER.parse(xml), !onInvalid).filter(
      (p): p is XmlNode => typeof p !== 'string'
    );
  } catch {
    return onInvalid ? onInvalid() : [];
  }
}

export const collect = (
  root: XmlInput,
  match: string | ReadonlySet<string>,
  skip?: (n: XmlNode) => boolean,
  descend = true
): XmlNode[] =>
  (root && 'children' in root ? root.children : (root ?? [])).flatMap(n => {
    if (skip?.(n)) {
      return [];
    }
    const hit = typeof match === 'string' ? n.tag === match : match.has(n.tag);
    return [
      ...(hit ? [n] : []),
      ...(!hit || descend ? collect(n.children, match, skip, descend) : [])
    ];
  });

export const first = (root: XmlInput, tag: string) => collect(root, tag, undefined, false)[0];
export const normSpace = (s: string): string => s.replace(/\s+/g, ' ').trim();

export function xmlText(root: XmlInput, mark?: XmlNode): string {
  const walk = (p: string | XmlNode): string => {
    if (typeof p === 'string') {
      return p;
    }
    const pad = INLINE_TAGS.has(p.tag) ? '' : ' ';
    return `${pad}${p === mark ? '\0' : ''}${p.parts.map(walk).join('')}${pad}`;
  };
  return normSpace((root && 'parts' in root ? root.parts : (root ?? [])).map(walk).join(''));
}

export const decodeXmlText = (s: string): string =>
  /[&<]/.test(s)
    ? xmlText(parseXml(`<r>${s.replace(/<(?![/?!a-zA-Z])/g, '&lt;')}</r>`)) || normSpace(s)
    : normSpace(s);
