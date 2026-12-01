import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { DOI_RE } from '../shared/academic-utils.js';
import { readArticleRegion } from '../shared/article-region.js';
import { markdownHeading } from '../shared/notebook-structure.js';
import { isLoopbackHost } from '../shared/reading-pack.js';
import { quoteLocator } from '../shared/source-link.js';
import type { DocumentInfo } from '../shared/types.js';
import type { Library } from './library.js';
import { isObject, ServiceError } from './service-types.js';

export const readerRoute = /^\/api\/paper-reader\/app(?:\/(?:index\.html)?)?$/;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export function filenameStem(title: string, max = 75): string {
  let name = title
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+/g, '')
    .slice(0, max)
    .replace(/[ .]+$/g, '');
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i.test(name)) {
    name = '_' + name;
  }
  return name || 'Paper';
}

export function vaultFolder(vaultPath: string, bookSlug?: string, create = false): string {
  let folder = realpathSync(vaultPath);
  if (!statSync(folder).isDirectory()) {
    throw new ServiceError(
      400,
      'Choose an existing Obsidian vault directory.',
      'OBSIDIAN_PATH_INVALID'
    );
  }
  const segments = ['Paper Reader'];
  if (bookSlug) {
    const name = filenameStem(bookSlug, 160);
    segments.push(name === bookSlug ? name : name + ' - ' + sha256(bookSlug).slice(0, 12));
  }
  for (const part of segments) {
    folder = path.join(folder, part);
    if (create) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    }
    const info = lstatSync(folder, { throwIfNoEntry: false });
    if (info && (!info.isDirectory() || path.relative(folder, realpathSync(folder)) !== '')) {
      throw new ServiceError(
        409,
        'The notebook folder must be inside the selected vault.',
        'OBSIDIAN_PATH_INVALID'
      );
    }
  }
  return folder;
}

export function fileContent(file: string): string | undefined {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) {
      throw new ServiceError(
        409,
        'The vault destination must be a regular Markdown file smaller than 16 MB.',
        'OBSIDIAN_PATH_INVALID'
      );
    }
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (isObject(error) && error.code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

export function writeMarkdown(file: string, observed: string | undefined, next: string): void {
  if (observed === next) {
    return;
  }
  const temp = path.join(path.dirname(file), '.paper-reader-' + randomUUID() + '.tmp');
  const fd = openSync(temp, 'wx', 0o600);
  let cleanupErr: unknown;
  try {
    try {
      writeFileSync(fd, next, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (fileContent(file) !== observed) {
      throw new ServiceError(
        409,
        'The file changed in Obsidian. Refresh the notebook and review your draft.'
      );
    }
    if (observed === undefined) {
      // INVARIANT: Publishing a new note must never replace a file created by another writer.
      try {
        linkSync(temp, file);
      } catch (error) {
        if (isObject(error) && error.code === 'EEXIST') {
          throw new ServiceError(409, 'Another file was created here. Refresh the notebook.');
        }
        if (
          !isObject(error) ||
          !['EPERM', 'ENOSYS', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(String(error.code))
        ) {
          throw error;
        }
        // COMPAT: Some removable and network volumes do not support hard links.
        copyFileSync(temp, file, constants.COPYFILE_EXCL);
      }
    } else {
      renameSync(temp, file);
    }
  } finally {
    try {
      unlinkSync(temp);
    } catch (error) {
      if (!isObject(error) || error.code !== 'ENOENT') {
        cleanupErr = error;
      }
    }
  }
  if (cleanupErr) {
    throw cleanupErr;
  }
}
function publicSource(value?: string): URL | undefined {
  const url = value && URL.parse(value);
  if (
    url &&
    ['https:', 'http:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !isLoopbackHost(url.hostname) &&
    !readerRoute.test(url.pathname)
  ) {
    return url;
  }
  return undefined;
}
interface Targets {
  original?: string;
  copy?: string;
  zotero?: string;
}

function publishPdf(original: string, file: string): void {
  const temp = path.join(path.dirname(file), '.source-' + randomUUID() + '.tmp');
  copyFileSync(original, temp, constants.COPYFILE_EXCL);
  try {
    try {
      linkSync(temp, file);
    } catch (error) {
      if (
        !isObject(error) ||
        !['EPERM', 'ENOSYS', 'ENOTSUP', 'EXDEV', 'EMLINK'].includes(String(error.code))
      ) {
        throw error;
      }
      copyFileSync(temp, file, constants.COPYFILE_EXCL);
    }
  } finally {
    unlinkSync(temp);
  }
}

// Source copies belong to the vault. They can move with it and are never
// overwritten when a reader revisits a notebook.
export class VaultSources {
  private pages = new Map<number, Pick<DocumentInfo, 'paragraphs' | 'articleLayout'> | undefined>();
  constructor(
    private library: Library,
    readonly doc: DocumentInfo | undefined,
    private fallback?: string
  ) {}

  useSavedSources(addresses: string[]): void {
    if (!publicSource(this.fallback)) {
      this.fallback = addresses.find(value => publicSource(value));
    }
  }

  targets(reader: URL, vault: string, folder: string, zotero?: string): Targets {
    const doc = this.doc;
    const page = Number(reader.searchParams.get('page')) || 1;
    const section = doc?.book?.sections[page - 1];
    const url =
      publicSource(section?.url ?? doc?.url) ??
      publicSource(this.fallback) ??
      (doc?.doi && DOI_RE.test(doc.doi) ? publicSource('https://doi.org/' + doc.doi) : undefined);
    const rawAnchor = reader.searchParams.get('anchor') || '';
    const anchor = readArticleRegion(rawAnchor)?.start ?? rawAnchor;
    const quote = reader.searchParams.get('quote');
    let copy: string | undefined;
    if (doc && (!doc.book || section)) {
      if (!this.pages.has(page)) {
        this.pages.set(page, section ? this.library.cachedSection(doc, page) : doc);
      }
      const material = this.pages.get(page);
      const publisherId = material?.articleLayout?.[anchor]?.ids?.[0];
      if (url && doc.kind === 'web') {
        if (publisherId) {
          url.hash = encodeURIComponent(publisherId);
        } else if (quote && anchor && !readArticleRegion(rawAnchor)) {
          url.hash = ':~:text=' + encodeURIComponent(quoteLocator(quote)).replaceAll('-', '%2D');
        }
      }
      if (
        url &&
        doc.kind === 'pdf' &&
        (/\.pdf$/i.test(url.pathname) || /\/pdf\//.test(url.pathname))
      ) {
        url.hash = 'page=' + page;
      }
      if (doc.kind === 'pdf' || material?.paragraphs?.length) {
        const id = createHash('sha256')
          .update(doc.id + '/' + (section?.slug ?? ''))
          .digest('hex')
          .slice(0, 12);
        const title = section?.title ?? doc.title.replace(/\.pdf$/i, '');
        const name = filenameStem(title, 64) + ' - ' + id + (doc.kind === 'pdf' ? '.pdf' : '.md');
        const file = path.join(vaultFolder(vault, 'Sources', true), name);
        const existing = lstatSync(file, { throwIfNoEntry: false });
        if (existing && !existing.isFile()) {
          throw new ServiceError(409, 'The library copy in the vault must be a regular file.');
        }
        if (!existing) {
          if (doc.kind === 'pdf') {
            publishPdf(this.library.pdfFile(doc), file);
          } else {
            const paragraphs = material!.paragraphs!.map(
              (text, i) =>
                text.trim().replace(/([\\`*_{}[\]()<>#+!|~$-])/g, '\\$1') + ' ^p-' + (i + 1)
            );
            const original = publicSource(section?.url ?? doc.url);
            writeMarkdown(
              file,
              undefined,
              [
                '# ' + markdownHeading(title),
                ...(original ? ['[Original source](<' + original.href + '>)'] : []),
                ...paragraphs
              ].join('\n\n') + '\n'
            );
          }
        }
        copy = path.relative(folder, file).split(path.sep).map(encodeURIComponent).join('/');
        if (doc.kind === 'pdf') {
          copy += '#page=' + page;
        } else if (
          /^p-[1-9]\d*$/.test(anchor) &&
          material?.paragraphs?.[Number(anchor.slice(2)) - 1]
        ) {
          copy += '#^' + anchor;
        }
      }
    }
    return { original: url?.href, copy, zotero };
  }
}

export function portableCitation(label: string, targets: Targets): string {
  const links: string[] = [];
  const primary = targets.original ?? targets.copy ?? targets.zotero;
  const caption =
    label === 'Open in Paper Reader'
      ? targets.original
        ? 'Original source'
        : targets.copy
          ? 'Library copy'
          : 'Zotero'
      : label;
  if (primary) {
    links.push('[' + caption + '](<' + primary + '>)');
  } else if (label !== 'Open in Paper Reader') {
    links.push(label);
  }
  if (targets.copy && targets.copy !== primary) {
    links.push('[Library copy](<' + targets.copy + '>)');
  }
  if (targets.zotero && targets.zotero !== primary) {
    links.push('[Zotero](<' + targets.zotero + '>)');
  }
  return links.join(' · ');
}
