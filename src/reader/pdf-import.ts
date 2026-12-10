import type { DocumentInfo } from '../shared/types.js';
import type { PdfMetadata } from './pdf/metadata.js';
import { loadPdfView } from './pdf-loader.js';
import { researchText } from './research/labels.js';
import { api, el, icon, message, readerLabel as label, responseJson } from './ui.js';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const IMPORT_FILE_ACCEPT = `.pdf,.pptx,.docx,.ppt,.md,.markdown,.html,.htm,application/pdf,${PPTX_MIME},${DOCX_MIME},application/vnd.ms-powerpoint,text/markdown,text/html`;
const LOCAL_DOC_LIMIT = 32 * 1024 * 1024;
let importing = false;

export const isPdfFile = (file: File): boolean =>
  file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

type ImportKind = 'pdf' | 'pptx' | 'docx' | 'ppt' | 'md' | 'html';
function detectImportKind(file: File): ImportKind | undefined {
  if (isPdfFile(file)) {
    return 'pdf';
  }
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  if (/\.pptx$/.test(name) || type === PPTX_MIME) {
    return 'pptx';
  }
  if (/\.docx$/.test(name) || type === DOCX_MIME) {
    return 'docx';
  }
  if (/\.ppt$/.test(name) || type === 'application/vnd.ms-powerpoint') {
    return 'ppt';
  }
  if (/\.(?:md|markdown)$/.test(name) || type === 'text/markdown' || type === 'text/x-markdown') {
    return 'md';
  }
  if (/\.(?:html|htm)$/.test(name) || type === 'text/html' || type === 'application/xhtml+xml') {
    return 'html';
  }
  return undefined;
}

async function importSinglePdf(file: File): Promise<DocumentInfo> {
  if (!isPdfFile(file)) {
    throw new Error(label('Choose a PDF file.', '请选择 PDF 文件。'));
  }
  if (file.size > 80 * 1024 * 1024) {
    throw new Error(label('Choose a PDF of up to 80 MB.', '请选择不超过 80 MB 的 PDF 文件。'));
  }
  const [{ openPdf }, bytes] = await Promise.all([loadPdfView(), file.arrayBuffer()]);
  const check = await openPdf(new Uint8Array(bytes));
  let meta: PdfMetadata = {};
  try {
    meta = await check.metadata();
  } finally {
    await check.destroy();
  }
  const params = new URLSearchParams({ title: file.name });
  const overflow: Partial<Record<'paperTitle' | 'authors' | 'venue' | 'year' | 'doi', string>> = {};
  for (const k of ['url', 'doi', 'year', 'venue', 'paperTitle', 'authors'] as const) {
    const v = meta[k];
    if (v) {
      params.set(k, v);
      if (params.toString().length > 4096) {
        params.delete(k);
        if (k !== 'url') {
          overflow[k] = v;
        }
      }
    }
  }
  const response = await fetch('../import-pdf?' + params.toString(), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/pdf' },
    body: file
  });
  const { doc } = await responseJson<{ doc: DocumentInfo }>(response);
  const patch: Partial<Record<'paperTitle' | 'authors' | 'venue' | 'year' | 'doi', string>> = {};
  for (const k of ['paperTitle', 'authors', 'venue', 'year', 'doi'] as const) {
    if (overflow[k] && !doc[k]) {
      patch[k] = overflow[k];
    }
  }
  return Object.keys(patch).length
    ? ((await api('library.updateMeta', { id: doc.id, ...patch }).catch(() => undefined))?.doc ??
        doc)
    : doc;
}

async function importSingleLocalFile(
  file: File,
  kind: Exclude<ImportKind, 'pdf' | 'ppt'>,
  refreshedCopy = false
): Promise<DocumentInfo> {
  if (file.size > LOCAL_DOC_LIMIT) {
    throw new Error(researchText.fileTooLarge32Mb());
  }
  const params = new URLSearchParams({ filename: file.name });
  if (refreshedCopy) {
    params.set('copy', 'refreshed');
  }
  const contentType =
    kind === 'pptx'
      ? PPTX_MIME
      : kind === 'docx'
        ? DOCX_MIME
        : kind === 'md'
          ? 'text/markdown; charset=utf-8'
          : 'text/html; charset=utf-8';
  const response = await fetch('../import-file?' + params.toString(), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': contentType, 'x-filename': encodeURIComponent(file.name) },
    body: file
  });
  const { doc } = await responseJson<{ doc: DocumentInfo }>(response);
  return doc;
}

export async function importRefreshedHtml(file: File): Promise<DocumentInfo> {
  if (detectImportKind(file) !== 'html') {
    throw new Error(label('Choose an HTML file.', '请选择 HTML 文件。'));
  }
  return importSingleLocalFile(file, 'html', true);
}

export async function importSingleFile(file: File): Promise<DocumentInfo> {
  const kind = detectImportKind(file);
  if (!kind) {
    throw new Error(researchText.chooseSupportedFile());
  }
  if (kind === 'ppt') {
    throw new Error(researchText.legacyPptUnsupported());
  }
  return kind === 'pdf' ? importSinglePdf(file) : importSingleLocalFile(file, kind);
}

interface FileImportOutcome {
  file: File;
  status: 'imported' | 'duplicate' | 'failed';
  doc?: DocumentInfo;
  reason?: string;
}

export async function importPdfFiles(
  files: readonly File[],
  onProgress?: (text: string) => void,
  existingIds?: ReadonlySet<string>
): Promise<{ imported: DocumentInfo[]; items: FileImportOutcome[]; summary: string }> {
  if (!files.length) {
    return { imported: [], items: [], summary: '' };
  }
  if (importing) {
    throw new Error(label('An import is already in progress.', '正在导入中，请稍候。'));
  }
  importing = true;
  try {
    if (files.length === 1) {
      const doc = await importSingleFile(files[0]);
      return {
        imported: [doc],
        items: [
          { file: files[0], status: existingIds?.has(doc.id) ? 'duplicate' : 'imported', doc }
        ],
        summary: ''
      };
    }
    const imported: DocumentInfo[] = [];
    const items: FileImportOutcome[] = [];
    const seen = new Set<string>(existingIds);
    for (let i = 0; i < files.length; i++) {
      onProgress?.(
        label(`Importing ${i + 1}/${files.length}…`, `正在导入 ${i + 1}/${files.length}…`)
      );
      try {
        const doc = await importSingleFile(files[i]);
        const dup = seen.has(doc.id);
        seen.add(doc.id);
        imported.push(doc);
        items.push({ file: files[i], status: dup ? 'duplicate' : 'imported', doc });
      } catch (error) {
        items.push({ file: files[i], status: 'failed', reason: message(error) });
      }
    }
    const added = items.filter(i => i.status === 'imported');
    const dups = items.filter(i => i.status === 'duplicate');
    const failed = items.filter(i => i.status === 'failed');
    const names =
      failed
        .slice(0, 2)
        .map(f => f.file.name)
        .join(', ') + (failed.length > 2 ? '…' : '');
    const allPdf = added.every(i => i.doc?.kind === 'pdf');
    const unitEn = allPdf
      ? added.length === 1
        ? 'PDF'
        : 'PDFs'
      : added.length === 1
        ? 'file'
        : 'files';
    const parts: string[] = [];
    if (added.length) {
      parts.push(
        label(
          `Imported ${added.length} ${unitEn}`,
          `已导入 ${added.length} ${allPdf ? '份 PDF' : '份文档'}`
        )
      );
    }
    if (dups.length) {
      parts.push(label(`${dups.length} already in library`, `${dups.length} 份已在资料库中`));
    }
    if (failed.length) {
      parts.push(
        label(`${failed.length} failed (${names})`, `${failed.length} 份失败（${names}）`)
      );
    }
    const summary =
      added.length || dups.length
        ? parts.join(label('; ', '，')) + label('.', '。')
        : failed[0]?.reason || researchText.chooseSupportedFile();
    return { imported, items, summary };
  } finally {
    importing = false;
  }
}

export function bindPdfDropTarget(
  target: HTMLElement,
  onFiles: (files: File[]) => void,
  opts?: { isBlocked?: () => boolean; signal?: AbortSignal }
): void {
  const overlay = el(
    'div',
    'pdf-drop-overlay absolute inset-2 [.reader-library>&]:inset-0 z-[60] flex-col items-center justify-center gap-2.5 border-2 border-dashed border-purple rounded-md bg-surface-tint text-purple text-[15px] font-semibold leading-[1.4] pointer-events-none shadow-card motion-safe:transition-opacity motion-safe:duration-150'
  );
  overlay.setAttribute('aria-hidden', 'true');
  overlay.append(icon('import', 26), el('span', '', researchText.dropFilesToImport()));
  target.append(overlay);
  let depth = 0;
  const hasFiles = (e: DragEvent) =>
    Boolean(e.dataTransfer?.types && Array.from(e.dataTransfer.types).includes('Files'));
  const clear = () => {
    depth = 0;
    delete target.dataset.pdfDrop;
  };
  const ev = opts?.signal ? { signal: opts.signal } : undefined;
  target.addEventListener(
    'dragenter',
    e => {
      if (opts?.isBlocked?.() || !hasFiles(e)) {
        return;
      }
      e.preventDefault();
      depth++;
      target.dataset.pdfDrop = 'active';
    },
    ev
  );
  target.addEventListener(
    'dragover',
    e => {
      if (opts?.isBlocked?.() || !hasFiles(e)) {
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
      if (depth === 0) {
        depth = 1;
      }
      target.dataset.pdfDrop = 'active';
    },
    ev
  );
  target.addEventListener(
    'dragleave',
    () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        delete target.dataset.pdfDrop;
      }
    },
    ev
  );
  target.addEventListener(
    'drop',
    e => {
      clear();
      if (e.defaultPrevented || opts?.isBlocked?.() || !hasFiles(e)) {
        return;
      }
      e.preventDefault();
      const list = Array.from(e.dataTransfer?.files ?? []);
      if (list.length) {
        onFiles(list);
      }
    },
    ev
  );
  window.addEventListener('dragend', clear, ev);
  window.addEventListener('drop', clear, ev);
  opts?.signal?.addEventListener(
    'abort',
    () => {
      clear();
      overlay.remove();
    },
    { once: true }
  );
}
