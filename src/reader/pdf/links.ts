import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api.js';
import { registerPdfCiteLinks, type PlaneBox } from '../citation-registry.js';
import { el, readerLabel as label, safeWeb } from '../ui.js';
import { resolvePdfDestination, type PdfDestCache, type PdfLinkDestination } from './outline.js';

interface LinkAnnotation {
  subtype?: string;
  rect?: number[];
  url?: string;
  unsafeUrl?: string;
  dest?: string | unknown[];
}
const destCaches = new WeakMap<PDFDocumentProxy, PdfDestCache>();

export function viewportBox(
  viewport: Pick<ReturnType<PDFPageProxy['getViewport']>, 'convertToViewportPoint'>,
  rect?: readonly number[]
): { x: number; y: number; width: number; height: number } | undefined {
  if (!rect || rect.length < 4 || !rect.slice(0, 4).every(Number.isFinite)) {
    return;
  }
  const [x1, y1] = viewport.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y2] = viewport.convertToViewportPoint(rect[2], rect[3]);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  if (Number.isFinite(width) && Number.isFinite(height) && width >= 1 && height >= 1) {
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width, height };
  }
  return undefined;
}

function makeLinkNode(
  annot: LinkAnnotation,
  isDrag: (e: MouseEvent) => boolean,
  onDest: (dest: string | unknown[]) => void
): HTMLElement | undefined {
  const href = safeWeb(annot.url) ?? safeWeb(annot.unsafeUrl);
  if (href) {
    const link = Object.assign(el('a', 'pdf-link pdf-link-external'), {
      href,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: href,
      ariaLabel: label('Open external link', '打开外部链接')
    });
    link.addEventListener('click', e => isDrag(e) && e.preventDefault());
    return link;
  }
  if (!annot.dest) {
    return undefined;
  }
  const rawDest = annot.dest;
  const btn = Object.assign(el('button', 'pdf-link pdf-link-internal'), {
    type: 'button',
    ariaLabel: label('Jump to linked location', '跳转到链接位置')
  });
  btn.dataset.linkKind =
    typeof rawDest === 'string' && /^cite\./i.test(rawDest) ? 'cite' : 'internal';
  btn.addEventListener('click', e => {
    if (!isDrag(e)) {
      onDest(rawDest);
    }
  });
  return btn;
}

export async function mountPdfLinks(
  pdf: PDFDocumentProxy,
  page: PDFPageProxy,
  viewport: ReturnType<PDFPageProxy['getViewport']>,
  plane: HTMLElement,
  signal: AbortSignal,
  onInternal?: (dest: PdfLinkDestination) => void
): Promise<void> {
  const annots = (await page
    .getAnnotations({ intent: 'display' })
    .catch(() => [])) as LinkAnnotation[];
  if (signal.aborted || !plane.isConnected || !annots.length) {
    return;
  }
  const layer = el('div', 'pdf-link-layer');
  const citeLinks: { node: HTMLElement; box: PlaneBox }[] = [];
  let down: { x: number; y: number } | undefined;
  const isDrag = (e: MouseEvent) => {
    const moved =
      e.detail > 0 && down ? Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5 : false;
    down = undefined;
    return moved || !(window.getSelection()?.isCollapsed ?? true);
  };
  const cache =
    destCaches.get(pdf) ??
    destCaches.set(pdf, { pages: new Map(), viewports: new Map() }).get(pdf)!;
  const onDest = (rawDest: string | unknown[]) => {
    void resolvePdfDestination(pdf, rawDest, cache)
      .catch(() => undefined)
      .then(target => !signal.aborted && target && onInternal?.(target));
  };
  for (const annot of annots) {
    const box = annot.subtype === 'Link' ? viewportBox(viewport, annot.rect) : undefined;
    const node = box ? makeLinkNode(annot, isDrag, onDest) : undefined;
    if (!box || !node) {
      continue;
    }
    if (node.dataset.linkKind === 'cite') {
      citeLinks.push({ node, box });
    }
    node.draggable = false;
    node.addEventListener('pointerdown', e => {
      down = { x: e.clientX, y: e.clientY };
    });
    node.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px`;
    layer.append(node);
  }
  if (!layer.childElementCount || signal.aborted || !plane.isConnected) {
    return;
  }
  plane.append(layer);
  registerPdfCiteLinks(plane, citeLinks);
}
