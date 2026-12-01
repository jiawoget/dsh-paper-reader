import { regionCanvas, regionPng } from './region-png.js';
import { readerLabel as label } from './ui.js';

const OVERLAY = '.annotation-layer, .pdf-capture-surface, .pdf-region-marker, .pdf-capture-actions';
const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const BLOCKS =
  ':scope > .web-reading-row > :first-child, :scope > .web-reading-source, :scope > .web-reading-empty';
const contains = (a: DOMRect, b: DOMRect) =>
  b.left >= a.left && b.top >= a.top && b.right <= a.right && b.bottom <= a.bottom;

function clipRect(a: DOMRect, b: DOMRect): DOMRect | undefined {
  const l = Math.max(a.left, b.left);
  const t = Math.max(a.top, b.top);
  const r = Math.min(a.right, b.right);
  const bt = Math.min(a.bottom, b.bottom);
  return r > l && bt > t ? new DOMRect(l, t, r - l, bt - t) : undefined;
}

function overflowClip(a: DOMRect, el: Element, s: CSSStyleDeclaration): DOMRect | undefined {
  const cx = s.overflowX !== 'visible';
  const cy = s.overflowY !== 'visible';
  if (!cx && !cy) {
    return a;
  }
  const r = el.getBoundingClientRect();
  return clipRect(
    a,
    new DOMRect(
      cx ? r.left + el.clientLeft : a.left,
      cy ? r.top + el.clientTop : a.top,
      cx ? el.clientWidth : a.width,
      cy ? el.clientHeight : a.height
    )
  );
}

function textInside(node: Text, clip: DOMRect, range: Range): string {
  let out = '';
  let prev = 0;
  const visit = (s: number, e: number): void => {
    range.setStart(node, s);
    range.setEnd(node, e);
    const r = range.getBoundingClientRect();
    if (!clipRect(clip, r)) {
      return;
    }
    if (!contains(clip, r)) {
      let m = s + ((e - s) >> 1);
      if (m > s && /[\uDC00-\uDFFF]/.test(node.data[m])) {
        m++;
      }
      if (m > s && m < e) {
        visit(s, m);
        visit(m, e);
        return;
      }
      if (!contains(clip, new DOMRect(r.left + r.width / 2, r.top + r.height / 2, 0, 0))) {
        return;
      }
    }
    out += (prev !== s && out ? ' ' : '') + node.substringData(s, e - s);
    prev = e;
  };
  if (node.length) {
    visit(0, node.length);
  }
  return out;
}

function extractClippedText(root: HTMLElement, area: DOMRect): string {
  const owner = root.ownerDocument;
  const view = owner.defaultView!;
  const range = owner.createRange();
  const paragraphs: string[] = [];
  const walk = (el: Element, clip: DOMRect, out: string[]): void => {
    const s = view.getComputedStyle(el);
    const ok =
      s.visibility === 'visible' &&
      s.display !== 'none' &&
      !/^(?:img|annotation)$/.test(el.localName);
    const vis = ok ? overflowClip(clip, el, s) : undefined;
    if (!vis) {
      return;
    }
    const formula = el.getAttribute('data-article-text');
    if (formula && contains(vis, el.getBoundingClientRect())) {
      out.push(formula);
      return;
    }
    for (const c of el.childNodes) {
      if (c.nodeType === Node.ELEMENT_NODE) {
        walk(c as Element, vis, out);
      } else if (c.nodeType === Node.TEXT_NODE) {
        out.push(textInside(c as Text, vis, range));
      }
    }
  };
  for (const sheet of root.querySelectorAll<HTMLElement>('.web-reading-sheet')) {
    let clip = clipRect(area, sheet.getBoundingClientRect());
    for (let p = sheet.parentElement; p && clip; p = p.parentElement) {
      clip = overflowClip(clip, p, view.getComputedStyle(p));
    }
    for (const block of clip ? sheet.querySelectorAll<HTMLElement>(BLOCKS) : []) {
      if (clipRect(clip!, block.getBoundingClientRect())) {
        const text: string[] = [];
        walk(block, clip!, text);
        const line = text.join('').replace(/\s+/gu, ' ').trim();
        if (line) {
          paragraphs.push(line);
        }
      }
    }
  }
  return paragraphs.join('\n\n').slice(0, 100_000);
}

function inlineImage(img: HTMLImageElement, owner: Document): string | false {
  if (!img.naturalWidth || !img.naturalHeight) {
    return false;
  }
  const c = Object.assign(owner.createElement('canvas'), {
    width: img.naturalWidth,
    height: img.naturalHeight
  });
  try {
    c.getContext('2d')!.drawImage(img, 0, 0);
    return c.toDataURL('image/png');
  } catch {
    return false;
  }
}

function withAbort<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function captureArticleArea(
  root: HTMLElement,
  area: DOMRect,
  signal: AbortSignal
): Promise<{ image: string; regionText: string }> {
  signal.throwIfAborted();
  if (!(
    area.width > 0 &&
    area.height > 0 &&
    Number.isFinite(area.x + area.y + area.width + area.height)
  )) {
    throw new Error(
      label('Choose an area of the article to capture.', '请先框选要截取的文章区域。')
    );
  }
  const owner = root.ownerDocument;
  const view = owner.defaultView!;
  const rr = root.getBoundingClientRect();
  const { scale } = regionCanvas(owner, area.width, area.height);
  const regionText = extractClippedText(root, area);
  const imgs = [...root.querySelectorAll<HTMLImageElement>('img')];
  const visibleImgs = imgs.filter(img => {
    const r = img.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && Boolean(clipRect(area, r));
  });
  await Promise.all(
    visibleImgs
      .filter(img => !img.complete || !img.naturalWidth)
      .map(img => withAbort(img.decode(), signal))
  );
  let bgEl: HTMLElement | null = root;
  while (
    bgEl &&
    /rgba\(0, 0, 0, 0\)|transparent/.test(view.getComputedStyle(bgEl).backgroundColor)
  ) {
    bgEl = bgEl.parentElement;
  }
  const { createContext, destroyContext, domToCanvas } = await withAbort(
    import('modern-screenshot'),
    signal
  );
  // COMPAT: waitUntilLoad in createContext waits timeout ms on off-screen loading="lazy" or hidden-pane <img>s.
  // Visible intersecting <img>s are decoded above; use timeout:1 for context creation, then restore for SVG decode.
  const ctx = await withAbort(
    createContext(root, {
      width: area.width,
      height: area.height,
      scale,
      timeout: 1,
      backgroundColor: bgEl ? view.getComputedStyle(bgEl).backgroundColor : 'white',
      features: { restoreScrollPosition: true },
      filter: node =>
        !(
          node instanceof Element &&
          (node.matches(OVERLAY) || view.getComputedStyle(node).display === 'none')
        ),
      fetchFn: async url => {
        const img = visibleImgs.find(i => i.currentSrc === url || i.src === url);
        return img ? inlineImage(img, owner) : BLANK_IMG;
      },
      onCloneNode: clone => {
        if (clone instanceof HTMLElement) {
          clone.style.cssText += `;width:${rr.width}px!important;height:${rr.height}px!important;position:relative!important;left:${rr.left - area.left}px!important;top:${rr.top - area.top}px!important;margin:0!important`;
        }
      }
    }),
    signal
  );
  let canvas: HTMLCanvasElement;
  try {
    ctx.timeout = 10_000;
    canvas = await withAbort(domToCanvas(ctx), signal);
  } finally {
    destroyContext(ctx);
  }
  signal.throwIfAborted();
  return { image: regionPng(canvas), regionText };
}
