import type { Box, Passage } from './model.js';
import type { ReadingSide } from '../../shared/types.js';
import { DEFAULT_TARGET_LANGUAGE, targetLanguageLabel } from '../../shared/languages.js';
import { notifySkinSheetMounted } from '../skin/host.js';
import type { SheetSnapshot } from '../skin/types.js';
import { readerLabel as label } from '../ui.js';

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

export function place(node: HTMLElement, r: Box): void {
  Object.assign(node.style, {
    left: r.x + 'px',
    top: r.y + 'px',
    width: r.width + 'px',
    height: r.height + 'px'
  });
}

export interface Sheet {
  outer: HTMLElement;
  plane: HTMLDivElement;
  readonly scale: number;
  attach(host: HTMLElement, zoom: number): void;
  setWindow(bounds: Box): void;
  resize(): void;
  snapshot(raster: HTMLCanvasElement, ready: Promise<void>): SheetSnapshot;
}

export function makeSheet(
  side: ReadingSide,
  page: number,
  window: Box,
  width: number,
  height: number,
  targetLanguage = DEFAULT_TARGET_LANGUAGE
): Sheet {
  const outer = element('div', 'pdf-sheet');
  outer.dataset.pdfSide = side;
  outer.setAttribute('role', 'group');
  outer.ariaLabel =
    side === 'source'
      ? label('Original, page ' + page, '原文，第 ' + page + ' 页')
      : label(
          targetLanguageLabel(targetLanguage, false) + ', page ' + page,
          targetLanguageLabel(targetLanguage, true) + '，第 ' + page + ' 页'
        );
  const stage = element('div', 'pdf-stage');
  const scale = element('div', 'pdf-scale-plane');
  const plane = element('div', 'pdf-coordinate-plane');
  place(plane, { x: -window.x, y: -window.y, width, height });
  scale.append(plane);
  stage.append(scale);
  outer.append(stage);
  let ratio = 1;
  const syncAspect = () => {
    stage.style.aspectRatio =
      side === 'translation' && outer.dataset.focus === 'passage'
        ? 'auto'
        : window.width + ' / ' + window.height;
  };
  return {
    outer,
    plane,
    get scale() {
      return ratio;
    },
    attach(host, zoom) {
      const prev = host.querySelector<HTMLElement>(':scope > .pdf-sheet') ?? undefined;
      outer.style.width = zoom * 100 + '%';
      host.replaceChildren(outer);
      this.resize();
      notifySkinSheetMounted(host, prev, outer);
    },
    setWindow(bounds) {
      window = bounds;
      syncAspect();
      place(plane, { x: -bounds.x, y: -bounds.y, width, height });
      this.resize();
    },
    resize() {
      syncAspect();
      const pixels = stage.getBoundingClientRect().width || outer.getBoundingClientRect().width;
      if (pixels) {
        ratio = pixels / window.width;
        scale.style.transform = 'scale(' + ratio + ')';
      }
    },
    snapshot(raster, ready) {
      return {
        raster,
        stage,
        ready,
        get boxWidth() {
          return window.width;
        },
        get boxHeight() {
          return window.height;
        },
        get plane() {
          return { left: -window.x, top: -window.y, width, height };
        }
      };
    }
  };
}

export function fitPageScale(
  paperScroll: HTMLElement | null,
  sheetOuter: HTMLElement,
  win: Box,
  currentFactor: number
): number {
  if (!paperScroll || currentFactor <= 0 || sheetOuter.dataset.focus === 'passage') {
    return 1;
  }
  const stage = sheetOuter.querySelector<HTMLElement>('.pdf-stage') ?? sheetOuter;
  const rect = stage.getBoundingClientRect();
  if (!rect.width) {
    return 1;
  }
  const cs = getComputedStyle(paperScroll);
  const availH =
    paperScroll.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  if (availH <= 0) {
    return 1;
  }
  const baseHeight =
    rect.height > 0
      ? rect.height / currentFactor
      : (rect.width / currentFactor) * (win.height / win.width);
  if (baseHeight <= 0) {
    return 1;
  }
  return Math.max(0.35, Math.min(1, availH / baseHeight));
}

export function newAnchor(passage: Passage, figure = false): HTMLElement {
  const area = figure ? passage.illustration : passage.box;
  const node = figure ? element('button', 'pdf-figure') : element('div', 'pdf-anchor');
  node.dataset.blockId = passage.id;
  const displayLabel = figure
    ? passage.label
        .replace(/^Figure\s+(\d+)$/u, (_, n: string) => label('Figure ' + n, '图 ' + n))
        .replace(/^Table\s+(\d+)$/u, (_, n: string) => label('Table ' + n, '表 ' + n))
    : passage.label;
  node.ariaLabel = displayLabel;
  if (node instanceof HTMLButtonElement) {
    node.type = 'button';
    node.title = displayLabel;
  } else {
    node.setAttribute('aria-hidden', 'true');
  }
  if (area) {
    place(node, area);
  }
  return node;
}

export function translatedText(passage: Passage, lang: string | null = 'zh-CN'): HTMLDivElement {
  const node = element('div', 'pdf-translated-text');
  if (lang) {
    node.lang = lang;
  }
  node.dir = 'auto';
  node.dataset.blockId = passage.id;
  node.dataset.role = passage.role;
  place(node, passage.box);
  return node;
}

export function writeTranslation(node: HTMLElement, passage: Passage, value: string): void {
  node.textContent = value;
  const lead = passage.boldLead;
  if (!lead) {
    return;
  }
  const source = new Intl.Segmenter('en', { granularity: 'sentence' });
  const firstSource = source.segment(passage.text).containing(0)?.segment.trimEnd();
  if (firstSource !== lead) {
    return;
  }
  const target = new Intl.Segmenter(node.lang || undefined, { granularity: 'sentence' });
  const firstTarget = target.segment(value).containing(0)?.segment.trimEnd();
  if (!firstTarget || firstTarget.length === value.length) {
    return;
  }
  const strong = node.ownerDocument.createElement('strong');
  strong.textContent = firstTarget;
  node.replaceChildren(strong, value.slice(firstTarget.length));
}

export function fitText(
  node: HTMLElement,
  passage: Passage,
  sheetScale = 1,
  minVisualPx = 0
): void {
  if (node.hidden || !node.isConnected || node.clientHeight === 0) {
    return;
  }
  node.classList.remove('needs-scroll');
  node.style.removeProperty('line-height');
  const baseMax = Math.max(
    6,
    Math.min(58, passage.fontSize * (passage.role === 'heading' ? 1.08 : 1))
  );
  let floor = Math.min(baseMax, Math.max(5, baseMax * 0.65));
  let maximum = baseMax;
  // Keep translated prose readable at <=1440px (rail open or closed) and smoothly hand off to
  // native box-fit sizing before wide desktop sheets (scale >= 1.13) where zero-clipping applies.
  if (minVisualPx > 0 && sheetScale > 0 && sheetScale < 1.125) {
    const isSmallNote =
      passage.role === 'caption' || passage.fontSize < 8.5 || passage.id.startsWith('ref-');
    const targetVisualPx = isSmallNote ? Math.min(minVisualPx, 11.5) : minVisualPx;
    const scaledFloor = Math.min(24, targetVisualPx / sheetScale);
    const weight = sheetScale <= 1.11 ? 1 : (1.125 - sheetScale) / 0.015;
    const base = scaledFloor > baseMax ? baseMax : floor;
    floor = Math.max(floor, base + (scaledFloor - base) * weight);
    maximum = Math.max(maximum, floor);
  }
  let lower = floor;
  let upper = maximum;
  node.style.fontSize = maximum + 'px';
  const fits = () => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth;
  if (fits()) {
    return;
  }
  for (let i = 0; i < 7; i++) {
    const middle = (lower + upper) / 2;
    node.style.fontSize = middle + 'px';
    if (fits()) {
      lower = middle;
    } else {
      upper = middle;
    }
  }
  node.style.fontSize = lower + 'px';
  if (!fits()) {
    const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
    const lines = Math.max(1, Math.round(node.scrollHeight / lineHeight));
    const available = node.clientHeight / lines;
    if (available >= lower * 1.09 && available < lineHeight) {
      node.style.lineHeight = available + 'px';
      const overhang = node.scrollHeight - node.clientHeight;
      if (overhang > 0) {
        node.style.lineHeight = Math.max(lower, available - overhang / lines) + 'px';
      }
    }
  }
  if (!fits()) {
    node.classList.add('needs-scroll');
  }
}

export function cropFigure(
  canvas: HTMLCanvasElement,
  rect: Box,
  pageWidth: number,
  pageHeight: number
): string | null {
  const target = document.createElement('canvas');
  target.width = Math.max(1, Math.min(800, Math.round((rect.width * canvas.width) / pageWidth)));
  target.height = Math.max(1, Math.round((target.width * rect.height) / rect.width));
  const ctx = target.getContext('2d');
  if (!ctx) {
    return null;
  }
  ctx.drawImage(
    canvas,
    (rect.x * canvas.width) / pageWidth,
    (rect.y * canvas.height) / pageHeight,
    (rect.width * canvas.width) / pageWidth,
    (rect.height * canvas.height) / pageHeight,
    0,
    0,
    target.width,
    target.height
  );
  return target.toDataURL('image/png');
}

/** Keep original paper ink everywhere except the regions reserved for translated passages. */
export function paintArtwork(
  canvas: HTMLCanvasElement,
  image: HTMLCanvasElement,
  areas: Box[],
  pageWidth: number,
  pageHeight: number
): void {
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) {
    throw new Error(
      label('The browser could not display the translated page.', '浏览器无法显示译文页面。')
    );
  }
  context.drawImage(image, 0, 0);
  const sx = canvas.width / pageWidth;
  const sy = canvas.height / pageHeight;
  context.fillStyle = '#fff';
  for (const r of areas) {
    const x = Math.floor(r.x * sx);
    const y = Math.floor(r.y * sy);
    context.fillRect(
      x,
      y,
      Math.ceil((r.x + r.width) * sx) - x,
      Math.ceil((r.y + r.height) * sy) - y
    );
  }
}
