import type { SheetSnapshot } from './types.js';

export const INK_EASE = 'cubic-bezier(.16, 1, .3, 1)';
export const FLIGHT_MS = 520;

function hasValidSnapshot(snapshot: SheetSnapshot | undefined): snapshot is SheetSnapshot {
  if (!snapshot) {
    return false;
  }
  const { raster, boxWidth, boxHeight, plane } = snapshot;
  return raster.width > 1 && boxWidth > 0 && boxHeight > 0 && plane.width > 0 && plane.height > 0;
}

// WHY: the app sizes text layers, pins and selections from live rects, so live sheets are never transformed.
// WHY: Anything that has to travel is a flat bitmap snapshot flown on a stage clipped to the paper area.
export function pictureOf(
  snapshot: SheetSnapshot | undefined,
  styledLike: HTMLElement,
  dropped?: () => void,
  signal?: AbortSignal
): HTMLElement | undefined {
  if (!hasValidSnapshot(snapshot) || signal?.aborted) {
    return;
  }
  const { raster, boxWidth, boxHeight, plane, stage } = snapshot;
  const picture = document.createElement('div');
  const print = document.createElement('canvas');
  picture.className = 'ink-leaf';
  picture.style.aspectRatio = boxWidth + ' / ' + boxHeight;
  picture.style.background = getComputedStyle(styledLike).backgroundColor;
  print.width = raster.width;
  print.height = raster.height;
  Object.assign(print.style, {
    left: (plane.left / boxWidth) * 100 + '%',
    top: (plane.top / boxHeight) * 100 + '%',
    width: (plane.width / boxWidth) * 100 + '%',
    height: (plane.height / boxHeight) * 100 + '%',
    filter: getComputedStyle(stage).filter
  });
  picture.append(print);
  let shown = false;
  let settled = false;
  let frame = 0;
  const clearFrame = () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
  const cleanup = () => {
    clearFrame();
    signal?.removeEventListener('abort', onAbort);
  };
  const onAbort = () => {
    if (settled) {
      return;
    }
    settled = true;
    clearFrame();
    picture.remove();
  };
  const drop = () => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
    picture.remove();
    if (!signal?.aborted) {
      dropped?.();
    }
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  frame = requestAnimationFrame(() => {
    frame = 0;
    shown = true;
  });
  createImageBitmap(raster).then(bitmap => {
    if (settled || signal?.aborted || shown || !picture.isConnected) {
      bitmap.close();
      drop();
      return;
    }
    const ctx = print.getContext('bitmaprenderer');
    if (ctx) {
      settled = true;
      cleanup();
      ctx.transferFromImageBitmap(bitmap);
    } else {
      bitmap.close();
      drop();
    }
  }, drop);
  return picture;
}

export function onStage(picture: HTMLElement, at: DOMRect): HTMLElement | undefined {
  const paper = document.getElementById('paperScroll');
  if (!paper) {
    return;
  }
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

export function removeStage(): void {
  document.querySelector('.ink-stage')?.remove();
}

export function runInkFlip(
  update: () => void,
  hosts: () => (HTMLElement | null)[],
  snapshotOf: (sheet: HTMLElement) => SheetSnapshot | undefined,
  trackAnimation?: (anim: Animation) => void,
  signal?: AbortSignal
): void {
  const before = hosts().map(host => {
    const sheet = host?.querySelector<HTMLElement>(':scope > .pdf-sheet');
    return host && sheet?.getClientRects().length
      ? { host, sheet, from: sheet.getBoundingClientRect() }
      : undefined;
  });
  update();
  if (signal?.aborted) {
    return;
  }
  for (const entry of before) {
    if (!entry) {
      continue;
    }
    const { host, sheet, from } = entry;
    const to = sheet.getBoundingClientRect();
    const still =
      Math.abs(from.left - to.left) < 1 &&
      Math.abs(from.top - to.top) < 1 &&
      Math.abs(from.width - to.width) < 1;
    if (!to.width || still) {
      continue;
    }
    let hidden: Animation | undefined;
    const picture = pictureOf(snapshotOf(sheet), sheet, () => hidden?.cancel(), signal);
    if (!picture) {
      const fade = host.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 320,
        easing: 'ease-out'
      });
      trackAnimation?.(fade);
      continue;
    }
    picture.style.transformOrigin = '0 0';
    picture.style.boxShadow = getComputedStyle(host).boxShadow;
    onStage(picture, to);
    const timing = { duration: FLIGHT_MS, easing: INK_EASE };
    const start = `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`;
    hidden = host.animate([{ opacity: 0 }, { opacity: 0 }], timing);
    trackAnimation?.(hidden);
    const land = () => picture.remove();
    const flight = picture.animate([{ transform: start }, { transform: 'none' }], timing);
    trackAnimation?.(flight);
    flight.finished.then(land, land);
  }
}

export function runInkWash(apply: () => void, signal?: AbortSignal): void {
  if (signal?.aborted) {
    return;
  }
  const wash = document.createElement('div');
  wash.className = 'ink-wash';
  wash.setAttribute('aria-hidden', 'true');
  document.body.append(wash);
  const flood = [{ clipPath: 'circle(0 at 100% 0)' }, { clipPath: 'circle(150vmax at 100% 0)' }];
  const ebb = [{ clipPath: 'circle(150vmax at 0 100%)' }, { clipPath: 'circle(0 at 0 100%)' }];
  let current: Animation | undefined;
  const clear = () => {
    signal?.removeEventListener('abort', onAbort);
    wash.remove();
  };
  const onAbort = () => {
    current?.cancel();
    clear();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const recede = () => {
    if (signal?.aborted) {
      clear();
      return;
    }
    apply();
    if (signal?.aborted) {
      clear();
      return;
    }
    current = wash.animate(ebb, { duration: 560, easing: INK_EASE, fill: 'forwards' });
    current.finished.then(clear, clear);
  };
  current = wash.animate(flood, {
    duration: 380,
    easing: 'cubic-bezier(.5, 0, .75, .5)',
    fill: 'forwards'
  });
  current.finished.then(recede, clear);
}
