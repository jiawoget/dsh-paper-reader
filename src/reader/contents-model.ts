import { getErrorCode } from '../shared/errors.js';
import type { DocumentInfo } from '../shared/types.js';
import type { PdfDocument } from './pdf-view.js';
import { api, message, readerLabel as L } from './ui.js';

export type ContentsDestination = { page: number; title: string; anchor?: string; top?: number };
export type ContentsEntry = ContentsDestination & { level: number };
export type TocNode = { id: number; entry: ContentsEntry; children: TocNode[]; parents: number[] };
export type Chapter = { id: string; title: string; items: { id: number; entry: ContentsEntry }[] };
export type Picked = { destination: ContentsDestination; scroll: number; translation: number };
export type OutlineSink = {
  status: (text: string, retry?: () => void) => void;
  tree: (entries: ContentsEntry[], generated?: boolean) => void;
  offer: (detail: string, fail: boolean, connect: boolean) => void;
};

export function outlineErrorPresentation(error: unknown) {
  const code = getErrorCode(error);
  if (code === 'LLM_NOT_CONFIGURED' || code === 'LLM_AUTH_FAILED') {
    return {
      detail: L('Connect an AI model to generate contents.', '连接 AI 模型后即可生成目录。'),
      showConnectModel: true
    };
  }
  const big = L(
    'Split this PDF into smaller volumes to generate contents.',
    '这份 PDF 页数过多，请分卷后生成目录。'
  );
  return { detail: code === 'RESOURCE_TOO_LARGE' ? big : message(error), showConnectModel: false };
}

export function outlineAnchor(top = 0, title = ''): string {
  const name = title.replace(/\s+/gu, ' ').trim().slice(0, 180);
  return 'outline:' + Math.round(Math.max(0, Math.min(1, top)) * 100000) + (name ? ':' + name : '');
}

export function outlineLocation(anchor: string): { top: number; title: string } | undefined {
  const m = /^outline:(\d{1,6})(?::(.{1,180}))?$/u.exec(anchor);
  const top = m ? Number(m[1]) / 100000 : 2;
  return m && top <= 1 ? { top, title: m[2] ?? '' } : undefined;
}

export function buildTocTree(entries: readonly ContentsEntry[]) {
  const nodes: TocNode[] = [];
  const stack: TocNode[] = [];
  const byId = new Map<number, TocNode>();
  const parentIds: number[] = [];
  entries.forEach((entry, id) => {
    while (stack.length && stack[stack.length - 1].entry.level >= entry.level) {
      stack.pop();
    }
    const p = stack[stack.length - 1];
    const node: TocNode = { id, entry, children: [], parents: p ? [...p.parents, p.id] : [] };
    byId.set(id, node);
    if (p) {
      if (!p.children.length) {
        parentIds.push(p.id);
      }
      p.children.push(node);
    } else {
      nodes.push(node);
    }
    stack.push(node);
  });
  return { nodes, byId, parentIds };
}

export function initNonPdfDoc(doc: DocumentInfo) {
  if (doc.book) {
    const chapters: Chapter[] = [];
    const entries = doc.book.sections.map((s, id) => {
      const entry: ContentsEntry = { title: s.title, page: id + 1, level: 1 };
      if (chapters[chapters.length - 1]?.id !== s.chapterId) {
        chapters.push({ id: s.chapterId, title: s.chapterTitle, items: [] });
      }
      chapters[chapters.length - 1].items.push({ id, entry });
      return entry;
    });
    return { kind: 'book' as const, chapters, entries };
  }
  const hs: ContentsEntry[] = [];
  (doc.paragraphs ?? []).forEach((title, i) => {
    const anchor = 'p-' + (i + 1);
    const kind = doc.articleLayout?.[anchor]?.kind ?? '';
    if (/^h[1-6]$/.test(kind) && title.trim() && title.trim() !== doc.title.trim()) {
      hs.push({ title, page: 1, level: Number(kind.slice(1)), anchor });
    }
  });
  const start: ContentsEntry = {
    title: L('Start of article', '文章开头'),
    page: 1,
    level: hs.length ? Math.min(...hs.map(e => e.level)) : 1
  };
  return hs.length
    ? { kind: 'tree' as const, entries: [start, ...hs] }
    : {
        kind: 'empty' as const,
        start,
        text: L('This article has no section headings.', '这篇文章没有小标题。')
      };
}

function pdfActive(entries: readonly ContentsEntry[], page: number, top: number) {
  let best: number | null = null;
  entries.forEach((e, i) => {
    if (e.page > page || (e.page === page && (e.top ?? 0) > top)) {
      return;
    }
    const p = best === null ? undefined : entries[best];
    const same = p && e.page === p.page && (e.page < page || (e.top ?? 0) >= (p.top ?? 0));
    if (!p || e.page > p.page || same) {
      best = i;
    }
  });
  return best;
}

function articleActive(entries: readonly ContentsEntry[], host: HTMLElement, line: number) {
  let cur: number | null = null;
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i].anchor;
    const node = a ? host.querySelector<HTMLElement>(`[data-anchor="${a}"]`) : null;
    if (node && node.getBoundingClientRect().top > line) {
      break;
    }
    cur = i;
  }
  return cur;
}

export function resolveActiveIndex(
  entries: readonly ContentsEntry[],
  ctx: {
    book: boolean;
    pdf: boolean;
    page: number;
    top: number;
    paper: HTMLElement;
    orig: HTMLElement;
    translation: HTMLElement;
    picked?: Picked;
  }
): { id: number | null; kept: boolean } {
  const p = ctx.picked;
  if (
    p &&
    Math.abs(ctx.paper.scrollTop - p.scroll) <= 2 &&
    Math.abs(ctx.translation.scrollTop - p.translation) <= 2
  ) {
    const d = p.destination;
    const i = entries.findIndex(
      e =>
        e === d ||
        (e.page === d.page &&
          (!d.title || e.title.slice(0, 180) === d.title) &&
          Math.abs((e.top ?? 0) - (d.top ?? 0)) < 0.000011)
    );
    if (i >= 0) {
      return { id: i, kept: true };
    }
  }
  if (ctx.book) {
    return { id: ctx.page >= 1 && ctx.page <= entries.length ? ctx.page - 1 : null, kept: false };
  }
  const host = ctx.orig.offsetWidth ? ctx.orig : ctx.translation;
  const line = ctx.paper.getBoundingClientRect().top + 48;
  return {
    id: ctx.pdf ? pdfActive(entries, ctx.page, ctx.top) : articleActive(entries, host, line),
    kept: false
  };
}

export function revealActive(panel: HTMLElement): void {
  const el = panel.querySelector<HTMLElement>('[aria-current="location"]');
  if (!el) {
    return;
  }
  const ch = el.closest('details');
  if (ch) {
    ch.open = true;
  }
  const [b, r] = [panel.getBoundingClientRect(), el.getBoundingClientRect()];
  if (r.top < b.top) {
    panel.scrollTop += r.top - b.top - 8;
  } else if (r.bottom > b.bottom) {
    panel.scrollTop += r.bottom - b.bottom + 8;
  }
}

export async function loadPdfOutline(
  pdf: PdfDocument,
  docId: string,
  sig: AbortSignal,
  sink: OutlineSink
): Promise<void> {
  sink.status(L('Reading PDF bookmarks…', '正在读取 PDF 书签…'));
  try {
    // COMPAT: Some readable PDFs have a damaged bookmark dictionary.
    const entries = await pdf.outline().catch(() => null);
    if (sig.aborted) {
      return;
    }
    if (entries?.length) {
      sink.tree(entries, false);
      return;
    }
    const saved = await api('outline.get', { docId });
    if (sig.aborted) {
      return;
    }
    if (saved.entries.length) {
      sink.tree(saved.entries, true);
    } else {
      const msg =
        entries === null
          ? L('The PDF bookmarks could not be read.', '这份 PDF 的书签无法读取。')
          : L('This PDF has no bookmarks.', '这份 PDF 没有书签。');
      sink.offer(msg, false, false);
    }
  } catch (e) {
    if (!sig.aborted) {
      sink.status(L('Could not open the contents. ', '目录未能打开。') + message(e), () => {
        void loadPdfOutline(pdf, docId, sig, sink);
      });
    }
  }
}

export async function generatePdfOutline(
  pdf: PdfDocument,
  docId: string,
  sig: AbortSignal,
  sink: OutlineSink
): Promise<void> {
  sink.status(L('Reading the PDF…', '正在读取 PDF…'));
  try {
    const pages = await pdf.outlinePages((d, t) => {
      if (!sig.aborted) {
        sink.status(L('Reading pages ', '正在读取页码 ') + d + ' / ' + t);
      }
    }, sig);
    if (sig.aborted) {
      return;
    }
    if (!pages.some(p => p.lines.length)) {
      sink.status(
        L(
          'This PDF has no readable text. Run OCR on the file, then open the searchable copy.',
          '这份 PDF 没有可读取的文字。请先用 OCR 识别文字，再打开识别后的文件。'
        )
      );
      return;
    }
    sink.status(L('Generating contents…', '正在生成目录…'));
    const res = await api('outline.generate', { docId, pageCount: pdf.pages, pages });
    if (!sig.aborted) {
      sink.tree(res.entries, true);
    }
  } catch (e) {
    if (!sig.aborted) {
      const info = outlineErrorPresentation(e);
      sink.offer(info.detail, true, info.showConnectModel);
    }
  }
}
