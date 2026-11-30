import { syncThemeColorMeta } from '../shell-a11y.js';

const STORE_KEY = 'reader.skin';
export const INK_EASE = 'cubic-bezier(.16, 1, .3, 1)';
const FLIGHT_MS = 520;

const calm = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden;

export const inkActive = (): boolean => document.documentElement.dataset.skin !== 'classic';

export const inkMoves = (): boolean => inkActive() && !calm();

// WHY: the app sizes text layers, pins and selections from live rects, so live sheets are never transformed.
// WHY: Anything that has to travel is a flat picture of the sheet, flown on a stage clipped to the paper area.
// WHY: The picture borrows the page's pixels as a bitmap snapshot. Drawing them into a second canvas stalls a turn
// WHY: for the length of the copy. `dropped` runs when the snapshot arrives too late to show without a blank flash.
export function pictureOf(sheet: HTMLElement, styledLike = sheet, dropped?: () => void): HTMLElement | undefined {
  if (sheet.dataset.pdfSide !== 'source') return;
  const raster = sheet.querySelector<HTMLCanvasElement>('canvas.pdf-raster'),
    plane = sheet.querySelector<HTMLElement>('.pdf-coordinate-plane'),
    stage = sheet.querySelector<HTMLElement>('.pdf-stage');
  const [boxWidth, boxHeight] = (stage?.style.aspectRatio ?? '').split('/').map(Number);
  const [left, top, width, height] = [plane?.style.left, plane?.style.top, plane?.style.width, plane?.style.height].map(
    value => parseFloat(value ?? '')
  );
  if (!raster || raster.width <= 1 || !(boxWidth > 0) || !(boxHeight > 0) || !(width > 0) || !(height > 0)) return;
  const picture = document.createElement('div'),
    print = document.createElement('canvas');
  picture.className = 'ink-leaf';
  picture.style.aspectRatio = boxWidth + ' / ' + boxHeight;
  picture.style.background = getComputedStyle(styledLike).backgroundColor;
  print.width = raster.width;
  print.height = raster.height;
  Object.assign(print.style, {
    left: ((left || 0) / boxWidth) * 100 + '%',
    top: ((top || 0) / boxHeight) * 100 + '%',
    width: (width / boxWidth) * 100 + '%',
    height: (height / boxHeight) * 100 + '%',
    filter: getComputedStyle(styledLike.querySelector('.pdf-stage') ?? styledLike).filter
  });
  picture.append(print);
  let shown = false;
  requestAnimationFrame(() => (shown = true));
  const drop = () => {
    picture.remove();
    dropped?.();
  };
  createImageBitmap(raster).then(bitmap => {
    if (shown) drop();
    else print.getContext('bitmaprenderer')?.transferFromImageBitmap(bitmap);
  }, drop);
  return picture;
}

export function onStage(picture: HTMLElement, at: DOMRect): HTMLElement | undefined {
  const paper = document.getElementById('paperScroll');
  if (!paper) return;
  let stage = document.querySelector<HTMLElement>('.ink-stage');
  if (!stage) {
    stage = document.createElement('div');
    stage.className = 'ink-stage';
    stage.setAttribute('aria-hidden', 'true');
    document.body.append(stage);
  }
  const frame = paper.getBoundingClientRect();
  Object.assign(stage.style, {
    left: frame.left + 'px',
    top: frame.top + 'px',
    width: paper.clientWidth + 'px',
    height: paper.clientHeight + 'px'
  });
  Object.assign(picture.style, {
    left: at.left - frame.left + 'px',
    top: at.top - frame.top + 'px',
    width: at.width + 'px'
  });
  stage.append(picture);
  return stage;
}

export function inkFlip(update: () => void, hosts: () => (HTMLElement | null)[]): void {
  if (!inkMoves()) {
    update();
    return;
  }
  const before = hosts().map(host => {
    const sheet = host?.querySelector<HTMLElement>(':scope > .pdf-sheet');
    return host && sheet?.getClientRects().length ? { host, sheet, from: sheet.getBoundingClientRect() } : undefined;
  });
  update();
  for (const entry of before) {
    if (!entry) continue;
    const { host, sheet, from } = entry,
      to = sheet.getBoundingClientRect();
    const still =
      Math.abs(from.left - to.left) < 1 && Math.abs(from.top - to.top) < 1 && Math.abs(from.width - to.width) < 1;
    if (!to.width || still) continue;
    let hidden: Animation | undefined;
    const picture = pictureOf(sheet, sheet, () => hidden?.cancel());
    if (!picture) {
      host.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
      continue;
    }
    picture.style.transformOrigin = '0 0';
    picture.style.boxShadow = getComputedStyle(host).boxShadow;
    onStage(picture, to);
    const timing = { duration: FLIGHT_MS, easing: INK_EASE };
    const start = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
    hidden = host.animate([{ opacity: 0 }, { opacity: 0 }], timing);
    const land = () => picture.remove();
    picture.animate([{ transform: start }, { transform: 'none' }], timing).finished.then(land, land);
  }
}

export function toggleSkin(): void {
  const next = inkActive() ? 'classic' : 'ink';
  const apply = () => {
    const root = document.documentElement;
    root.dataset.skin = next;
    syncThemeColorMeta(root.dataset.theme === 'dark' ? 'dark' : 'light');
    try {
      localStorage.setItem(STORE_KEY, next);
    } catch {}
  };
  if (calm()) {
    apply();
    return;
  }
  const wash = document.createElement('div');
  wash.className = 'ink-wash';
  wash.setAttribute('aria-hidden', 'true');
  document.body.append(wash);
  const flood = [{ clipPath: 'circle(0 at 100% 0)' }, { clipPath: 'circle(150vmax at 100% 0)' }];
  const ebb = [{ clipPath: 'circle(150vmax at 0 100%)' }, { clipPath: 'circle(0 at 0 100%)' }];
  const clear = () => wash.remove();
  const recede = () => {
    apply();
    wash.animate(ebb, { duration: 560, easing: INK_EASE, fill: 'forwards' }).finished.then(clear, clear);
  };
  wash
    .animate(flood, { duration: 380, easing: 'cubic-bezier(.5, 0, .75, .5)', fill: 'forwards' })
    .finished.then(recede, recede);
}
