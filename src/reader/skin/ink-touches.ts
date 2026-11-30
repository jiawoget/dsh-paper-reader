import { byId } from '../ui.js';
import { inkMoves, onStage } from './skin.js';

const MAX_LINES = 40;

// WHY: the position is written on `mark` when one is given. Custom properties on a long list would restyle every
// WHY: row each time the place moves; a short strip of tabs carries them itself and draws the mark as ::after.
function glide(track: HTMLElement | null, current: string, mark?: HTMLElement): void {
  if (!track) return;
  const holder = mark ?? track;
  const sync = () => {
    if (mark && mark.parentElement !== track) track.append(mark);
    const active = track.querySelector<HTMLElement>(current);
    if (!active?.offsetWidth) {
      delete track.dataset.inkGlide;
      return;
    }
    const from = track.getBoundingClientRect(),
      to = active.getBoundingClientRect();
    holder.style.setProperty('--ink-glide-x', to.left - from.left + track.scrollLeft + 'px');
    holder.style.setProperty('--ink-glide-y', to.top - from.top + track.scrollTop + 'px');
    holder.style.setProperty('--ink-glide-w', String(to.width));
    holder.style.setProperty('--ink-glide-h', String(to.height));
    track.dataset.inkGlide = 'on';
  };
  new MutationObserver(sync).observe(track, {
    attributes: true,
    subtree: true,
    childList: true,
    attributeFilter: ['aria-selected', 'aria-pressed', 'aria-current', 'hidden', 'open']
  });
  new ResizeObserver(sync).observe(track);
  // WHY: a late font swap changes label widths and line wraps without resizing the track.
  document.fonts.addEventListener('loadingdone', sync);
  sync();
}

function lines(range: Range): DOMRect[] {
  const rows: DOMRect[] = [];
  for (const rect of range.getClientRects()) {
    if (rect.width < 1 || rect.height < 1) continue;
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
    } else rows.push(rect);
  }
  return rows;
}

// WHY: the saved highlight is painted by the CSS Highlight API, which cannot animate. The stroke is a second pass of
// WHY: the same ink over the same lines, laid on at once and left to dry, so the real mark is never delayed.
function strokeOnHighlight(card: HTMLElement): void {
  card.addEventListener(
    'click',
    event => {
      const button =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.selection-highlight, .highlight-dot')
          : null;
      const selection = document.getSelection();
      if (!button || !inkMoves() || !selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0),
        rows = lines(range),
        from = range.startContainer.parentElement;
      const surface = from?.closest<HTMLElement>('.pdf-sheet, .web-reading-sheet');
      if (!surface || !rows.length || rows.length > MAX_LINES) return;
      const ink = getComputedStyle(surface).getPropertyValue('--hl-' + (button.dataset.color ?? 'yellow'));
      // WHY: beside the print's text layer the pass blends with the page exactly as the mark does, in every paper
      // WHY: theme, and joins a blend group that already exists; a blend layer over the whole window costs a frame.
      const plane = from?.closest<HTMLElement>('.pdf-native-text')?.parentElement,
        frame = plane?.getBoundingClientRect(),
        scale = plane && frame ? frame.width / plane.offsetWidth : 0;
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
        stroke.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], {
          duration: each,
          delay: index * each,
          easing: 'ease-out',
          fill: 'both'
        });
        const lift = () => stroke.remove();
        stroke
          .animate([{ opacity: plane ? 1 : 0.5 }, { opacity: 0 }], {
            duration: 320,
            delay: rows.length * each + 80,
            easing: 'ease-in',
            fill: 'both'
          })
          .finished.then(lift, lift);
      });
    },
    true
  );
}

export function mountInkTouches(): void {
  glide(document.querySelector<HTMLElement>('.rail-head [role="tablist"]'), '[role="tab"][aria-selected="true"]');
  glide(document.querySelector<HTMLElement>('.reader-mode-switch'), 'button[aria-pressed="true"]');
  const place = document.createElement('div');
  place.className = 'ink-place';
  place.setAttribute('aria-hidden', 'true');
  glide(byId('contentsPanel'), '.toc-entry[aria-current="location"]', place);
  glide(document.querySelector<HTMLElement>('.rw-nav'), '.rw-nav-btn[aria-current="page"]');
  strokeOnHighlight(byId('card'));
}
