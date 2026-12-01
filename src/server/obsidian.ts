import { createHash } from 'node:crypto';
import path from 'node:path';
import type { PaperAnnotation } from '../shared/annotations.js';
import {
  chapterPassageLabel,
  escapedComments,
  markdownHeading as heading
} from '../shared/notebook-structure.js';
import {
  formatHighlightsSection,
  formatYamlFrontmatter,
  isLiveAnnotation
} from '../shared/reading-pack.js';
import {
  quoteLocator,
  readSelectionRange,
  readTranslatedLocator,
  writeSelectionRange,
  writeTranslatedLocator
} from '../shared/source-link.js';
import type { DocumentInfo, SourceRecord } from '../shared/types.js';
import { ReaderStore, type NotebookChapter } from './reader-store.js';
import {
  address,
  ServiceError,
  single,
  stringValue,
  type Entries,
  type Entry,
  type Input
} from './service-types.js';
import { vaultMarkdown } from './vault-markdown.js';
import {
  fileContent,
  filenameStem,
  portableCitation,
  vaultFolder,
  writeMarkdown,
  type VaultSources
} from './vault-sources.js';

export { fileContent, filenameStem, vaultFolder, writeMarkdown };

function hash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}
export function filenameFor(title: string, docId: string): string {
  return filenameStem(title) + ' - ' + hash(docId).slice(0, 12) + '.md';
}
export function source(
  base: string,
  docId: string,
  page: number,
  anchor: string,
  quote = ''
): string {
  const url = new URL(base);
  url.pathname = '/api/paper-reader/app/index.html';
  url.search = '';
  url.hash = '';
  url.searchParams.set('doc', docId);
  url.searchParams.set('page', String(page));
  if (anchor) {
    url.searchParams.set('anchor', anchor);
  }
  if (quote.trim()) {
    url.searchParams.set('quote', quoteLocator(quote));
  }
  return url.href;
}
export function sourceText(
  entry: Pick<SourceRecord, 'docId' | 'page' | 'anchor' | 'label' | 'sourceUrl'>,
  fallback: string,
  quote = '',
  section?: string
): string {
  const saved = entry.sourceUrl ? new URL(entry.sourceUrl) : undefined;
  const link = new URL(
    source(
      fallback || entry.sourceUrl,
      entry.docId,
      entry.page,
      entry.anchor,
      quote || saved?.searchParams.get('quote') || ''
    )
  );
  if (saved) {
    writeTranslatedLocator(link, readTranslatedLocator(saved));
    writeSelectionRange(link, readSelectionRange(saved));
  }
  const label = section
    ? chapterPassageLabel(section, entry.label)
    : 'Page ' + entry.page + (entry.label ? ' · ' + entry.label : '');
  return '[' + heading(label) + '](<' + link.href + '>)';
}
function vocabulary(base: string, words: Entry[], chapter?: NotebookChapter): string[] {
  const rows = ['## Vocabulary'];
  for (const word of words) {
    rows.push(
      '',
      '### ' + heading(word.text),
      '',
      sourceText(word, base, '', chapter?.sections.get(word.page)?.title)
    );
    if (word.meaning) {
      rows.push('', escapedComments(word.meaning));
    }
    if (word.context) {
      rows.push(
        '',
        ...escapedComments(word.context)
          .split(/\r?\n/)
          .map(line => '> ' + line)
      );
    }
  }
  return rows;
}
function markdown(
  title: string,
  docId: string,
  base: string,
  entries: Entries,
  highlights = ''
): string {
  const rows = [
    '# ' + heading(title),
    '',
    '[Open in Paper Reader](<' + source(base, docId, 1, '') + '>)'
  ];
  if (entries.notes.length) {
    rows.push('', '## Notes');
  }
  for (const note of entries.notes) {
    rows.push('', sourceText(note, base, note.quote), '');
    if (note.quote) {
      rows.push(
        ...escapedComments(note.quote)
          .split(/\r?\n/)
          .map(line => '> ' + line),
        ''
      );
    }
    rows.push(escapedComments(note.text));
  }
  if (highlights) {
    rows.push('', highlights);
  }
  if (entries.vocabulary.length) {
    rows.push('', ...vocabulary(base, entries.vocabulary));
  }
  return rows.join('\n');
}
function mergeMarkdown(previous: string, content: string, docId: string): string {
  const prefix = '<!-- Paper Reader ' + hash(docId).slice(0, 20);
  const close = prefix + ' end -->';
  const generated = prefix + ' begin ' + hash(content) + ' -->\n' + content + '\n' + close;
  const start = previous.indexOf(prefix + ' begin ');
  const end = previous.indexOf(close);
  if (start < 0 && end < 0) {
    const outside =
      previous && !previous.endsWith('\n\n')
        ? previous + (previous.endsWith('\n') ? '\n' : '\n\n')
        : previous;
    return outside + generated + '\n';
  }
  const headerEnd = previous.indexOf('-->', start);
  if (
    start < 0 ||
    end < start ||
    headerEnd < start ||
    headerEnd >= end ||
    previous.indexOf(close, end + close.length) !== -1
  ) {
    throw new ServiceError(
      409,
      'The generated block markers were edited in Obsidian. Restore the markers or rename the file before exporting.'
    );
  }
  // Keep the untouched prefix/suffix verbatim. If the user edited the managed content, keep that version too.
  const embeddedHash = previous.slice(start + (prefix + ' begin ').length, headerEnd).trim();
  const inner = previous.slice(headerEnd + 3, end).replace(/^\r?\n|\r?\n$/g, '');
  const retained =
    hash(inner.replace(/\r\n/g, '\n')) === embeddedHash
      ? ''
      : '\n\n## Edits retained from Obsidian\n\n' + inner;
  return previous.slice(0, start) + generated + retained + previous.slice(end + close.length);
}
export function exportChapterVocabulary(
  previous: string,
  key: string,
  base: string,
  words: Entry[],
  chapter?: NotebookChapter
): string {
  const id = key + '/vocabulary';
  if (!words.length && !previous.includes('<!-- Paper Reader ' + hash(id).slice(0, 20))) {
    return previous;
  }
  return mergeMarkdown(previous, vocabulary(base, words, chapter).join('\n'), id);
}
const markLink = (ann: PaperAnnotation, base: string, section?: string) =>
  sourceText(
    ann.kind === 'pin' && (ann.label.trim() === 'Page note' || ann.label.trim() === '页边笔记')
      ? { ...ann, label: '' }
      : ann,
    base,
    ann.quote,
    section
  );
export function exportChapterMarks(
  previous: string,
  key: string,
  base: string,
  annotations: PaperAnnotation[],
  chapter?: NotebookChapter
): string {
  const id = key + '/annotations';
  const live = annotations.filter(isLiveAnnotation);
  if (!live.length && !previous.includes('<!-- Paper Reader ' + hash(id).slice(0, 20))) {
    return previous;
  }
  const content = formatHighlightsSection(live, {
    sectionTitle: page => chapter?.sections.get(page)?.title,
    formatLink: ann => markLink(ann, base, chapter?.sections.get(ann.page)?.title)
  });
  return mergeMarkdown(previous, content, id);
}
export function exportNotebook(
  store: ReaderStore,
  input: Input,
  sources: VaultSources,
  notebook?: string
): { path: string; notes: number; words: number; annotations: number } {
  const docId = single(input.docId, 'document ID', 512, true);
  const title = stringValue(input.title, 'paper title', 2048, true);
  const supplied = address(input.sourceUrl);
  return store.notebook(docId, ({ settings, entries, annotations, filename, zotero }) => {
    const candidates = [
      supplied,
      ...entries.notes.map(row => row.sourceUrl),
      ...entries.vocabulary.map(row => row.sourceUrl),
      ...annotations.map(row => row.sourceUrl)
    ];
    sources.useSavedSources([zotero?.original ?? '', ...candidates]);
    const base =
      candidates.find(
        url => url && /^\/api\/paper-reader\/app\/(?:index\.html)?$/.test(new URL(url).pathname)
      ) ??
      (supplied || 'http://localhost/');
    try {
      const folder = vaultFolder(settings.vaultPath, undefined, true);
      const name = filename ?? filenameFor(title, docId);
      if (name !== path.basename(name) || !name.endsWith('.md')) {
        throw new ServiceError(500, 'The stored note filename is invalid.');
      }
      const file = path.join(folder, name);
      const observed = fileContent(file);
      const doc: DocumentInfo = sources.doc ?? {
        id: docId,
        kind: 'pdf',
        title,
        ...(supplied ? { url: supplied } : {})
      };
      const liveMarks = annotations.filter(isLiveAnnotation);
      const highlights = formatHighlightsSection(liveMarks, {
        formatLink: ann => markLink(ann, base),
        isWeb: doc.kind === 'web' && !doc.book
      });
      const content =
        notebook === undefined
          ? markdown(title, docId, base, entries, highlights)
          : [
              notebook
                .replace(/^<!-- paper-reader:(?:note|source|end) [\da-f-]+ -->\r?\n?/gm, '')
                .replace(/<!--(\s*Paper Reader\b[^\n]*?)-->/gi, '&lt;!--$1--&gt;')
                .replace(/<!--(?=\s*Paper Reader\b)/gi, '&lt;!--')
                .trimEnd(),
              highlights,
              entries.vocabulary.length ? vocabulary(base, entries.vocabulary).join('\n') : ''
            ]
              .filter(Boolean)
              .join('\n\n');
      const render = (label: string, url: URL) =>
        portableCitation(label, sources.targets(url, settings.vaultPath, folder, zotero?.link));
      const generated = vaultMarkdown(content, docId, render, false);
      const seed = observed?.trim() ? observed : formatYamlFrontmatter(doc, zotero);
      writeMarkdown(
        file,
        observed,
        vaultMarkdown(mergeMarkdown(seed, generated, docId), docId, render, false)
      );
      return {
        path: file,
        notes: entries.notes.length,
        words: entries.vocabulary.length,
        annotations: liveMarks.length
      };
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error;
      }
      throw new ServiceError(
        503,
        'Cannot write to the configured Obsidian vault. Check its path and write permissions.'
      );
    }
  });
}
