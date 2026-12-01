const NAME_SUFFIX_RE = /^(?:jr\.?|sr\.?|ii|iii|iv|v|ph\.?d\.?|m\.?d\.?)$/i;
const NOBILIARY_PARTICLE_RE = /^(?:van|von|de|del|della|di|da|du|la|le|der|den|ter|ten|dos|das)\b/i;
const INCOMPLETE_ET_AL_RE = /\bet\s+al\.?(?=$|[\s,;)\\\]])/i;
const INCOMPLETE_AND_OTHERS_RE = /(?:^|[\s,;])and\s+others(?=$|[\s,;.)\]])/i;
const OTHERS_ONLY_RE = /^others\.?$/i;
const CJK_ET_AL_RE = /(?:^|[\s,，、;；]|[\u4e00-\u9fff]{2,})等人?$/;

export function normalizeInlineText(value: string): string {
  return value
    .replace(/[\r\n\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitCommaAuthors(segment: string): string[] {
  if (!segment.includes(',')) {
    return [segment];
  }
  const parts = segment
    .split(/\s*,\s*/)
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length < 2) {
    return parts;
  }
  if (parts.some(part => NAME_SUFFIX_RE.test(part))) {
    return [segment];
  }
  if (NOBILIARY_PARTICLE_RE.test(parts[0])) {
    return [segment];
  }
  const allMultiWord = parts.every(part => part.split(/\s+/).length >= 2);
  return allMultiWord ? parts : [segment];
}

export function parseAuthors(raw?: string): string[] {
  const cleaned = typeof raw === 'string' ? normalizeInlineText(raw) : '';
  if (!cleaned) {
    return [];
  }

  let source = cleaned;
  let trailingEtAl = false;
  if (/,\s*et\s+al\.?$/i.test(source)) {
    source = source.replace(/,\s*et\s+al\.?$/i, '').trim();
    trailingEtAl = true;
  }

  let segments: string[];
  if (source.includes(';')) {
    segments = source.split(/\s*;\s*/);
  } else if (source.includes('、')) {
    segments = source.split(/\s*、\s*/);
  } else {
    segments = source
      .split(/\s*,\s+and\s+|\s+and\s+|\s*,\s*&\s+|\s+&\s+/i)
      .flatMap(segment => splitCommaAuthors(segment.trim()));
  }

  const authors: string[] = [];
  for (const part of segments) {
    const trimmed = part
      .trim()
      .replace(/^,+|,+$/g, '')
      .trim();
    if (!trimmed) {
      continue;
    }
    if (/^et\s+al\.?$/i.test(trimmed)) {
      if (authors.length && !/\bet\s+al\.?$/i.test(authors[authors.length - 1])) {
        authors[authors.length - 1] += ' et al.';
      }
      continue;
    }
    authors.push(trimmed);
  }

  if (trailingEtAl && authors.length && !/\bet\s+al\.?$/i.test(authors[authors.length - 1])) {
    authors[authors.length - 1] += ' et al.';
  }
  return authors;
}

export function resolveAuthors(authors?: string, authorList?: readonly string[]): string[] {
  if (authorList?.length) {
    const cleaned = authorList.map(author => normalizeInlineText(author ?? '')).filter(Boolean);
    if (cleaned.length) {
      return cleaned;
    }
  }
  return parseAuthors(authors);
}

export function hasIncompleteAuthors(authors?: string | readonly string[] | null): boolean {
  if (!authors) {
    return false;
  }
  const items = typeof authors === 'string' ? [authors] : authors;
  return items.some(raw => {
    const text = normalizeInlineText(raw ?? '');
    if (!text) {
      return false;
    }
    return (
      INCOMPLETE_ET_AL_RE.test(text) ||
      INCOMPLETE_AND_OTHERS_RE.test(text) ||
      OTHERS_ONLY_RE.test(text) ||
      CJK_ET_AL_RE.test(text)
    );
  });
}

export function formatFullAuthors(
  authors?: string,
  authorList?: readonly string[]
): string | undefined {
  const list = authorList?.length ? resolveAuthors(undefined, authorList) : [];
  return list.length ? list.join(', ') : authors;
}

export function formatCompactAuthors(
  authors?: string,
  authorList?: readonly string[]
): string | undefined {
  const list = resolveAuthors(authors, authorList);
  if (!list.length) {
    return undefined;
  }
  if (list.length === 1) {
    return list[0];
  }
  if (list.length === 2 && !OTHERS_ONLY_RE.test(list[1])) {
    return `${list[0]}, ${list[1]}`;
  }
  return INCOMPLETE_ET_AL_RE.test(list[0]) ? list[0] : `${list[0]} et al.`;
}
