import { onStage } from './ink-stage.js';

const MAX_LINES = 40;

function lines(range: Range): DOMRect[] {
  const rows: DOMRect[] = [];
  for (const rect of range.getClientRects()) {
    if (rect.width < 1 || rect.height < 1) {
      continue;
    }
    const last = rows.at(-1);
    if (
      last &&
      Math.abs(last.top - rect.top) < last.height / 2 &&
      rect.left >= last.left &&
      rect.left - last.right < 12
    ) {
      const top = Math.min(last.top, rect.top);
      rows[rows.length - 1] = new DOMRect(
        last.left,
        top,
        Math.max(last.right, rect.right) - last.left,
        Math.max(last.bottom, rect.bottom) - top
      );
    } else {
      rows.push(rect);
    }
  }
  return rows;
}

// WHY: the CSS Highlight API cannot animate, so a translucent stroke plays over the committed lines and lifts.
export function animateHighlightStroke(range: Range, color: string, signal?: AbortSignal): void {
  if (signal?.aborted || range.collapsed || !range.startContainer.isConnected) {
    return;
  }
  const rows = lines(range);
  const from =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  const surface = from?.closest<HTMLElement>('.pdf-sheet, .web-reading-sheet');
  if (!surface || !rows.length || rows.length > MAX_LINES) {
    return;
  }
  const ink = getComputedStyle(surface).getPropertyValue('--hl-' + (color || 'yellow'));
  // WHY: beside the print's text layer the stroke blends inside the sheet's existing blend group without a full-window layer.
  const plane = from?.closest<HTMLElement>('.pdf-native-text')?.parentElement;
  const frame = plane?.getBoundingClientRect();
  const scale = plane && frame && plane.offsetWidth > 0 ? frame.width / plane.offsetWidth : 0;
  const each = Math.min(170, 520 / rows.length);
  rows.forEach((row, index) => {
    const stroke = document.createElement('div');
    stroke.className = 'ink-stroke';
    stroke.style.background = ink;
    if (plane && frame && scale) {
      Object.assign(stroke.style, {
        left: (row.left - frame.left) / scale + 'px',
        top: (row.top - frame.top) / scale + 'px',
        width: row.width / scale + 'px',
        height: row.height / scale + 'px'
      });
      plane.append(stroke);
    } else {
      stroke.style.height = row.height + 'px';
      onStage(stroke, row);
    }
    const draw = stroke.animate(
      [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }],
      {
        duration: each,
        delay: index * each,
        easing: 'ease-out',
        fill: 'both'
      }
    );
    const fade = stroke.animate([{ opacity: plane ? 1 : 0.5 }, { opacity: 0 }], {
      duration: 320,
      delay: rows.length * each + 80,
      easing: 'ease-in',
      fill: 'both'
    });
    const lift = () => {
      signal?.removeEventListener('abort', onAbort);
      stroke.remove();
    };
    const onAbort = () => {
      draw.cancel();
      fade.cancel();
      lift();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    fade.finished.then(lift, lift);
  });
}
