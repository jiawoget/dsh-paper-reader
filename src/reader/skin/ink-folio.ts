import { byId, el, readerLabel as label } from '../ui.js';
import { INK_EASE, inkMoves, pictureOf, onStage } from './skin.js';

const TURN_WINDOW_MS = 1500;
const RASTER_WAIT_MS = 700;
const MAX_LEAVES = 9;
const NO_STACK = '0 0 0 0 transparent';
const MIN_MARGIN = 96;
const TURN_MS = 480;
const TURN_AWAY = [
  { transform: 'rotateY(0)', opacity: 1 },
  { transform: 'rotateY(-76deg)', opacity: 1, offset: 0.72 },
  { transform: 'rotateY(-102deg)', opacity: 0 }
];
const TURN_BACK = [
  { transform: 'rotateY(-102deg)', opacity: 0 },
  { transform: 'rotateY(-76deg)', opacity: 1, offset: 0.28 },
  { transform: 'rotateY(0)', opacity: 1 }
];

const isSheet = (node: Node): node is HTMLElement =>
  node instanceof HTMLElement && node.classList.contains('pdf-sheet');

function fan(count: number, side: 1 | -1): string {
  const leaves = count <= 0 ? 0 : Math.min(MAX_LEAVES, Math.max(1, Math.round(1.4 * Math.sqrt(count))));
  const shadows = Array.from({ length: leaves }, (_, index) => {
    const leaf = index + 1,
      x = side * 3 * leaf;
    return `${x}px 0 0 ${-leaf}px var(--ink-sheet), ${x}px 0 0 ${1 - leaf}px var(--ink-sheet-edge)`;
  });
  return shadows.join(', ') || NO_STACK;
}

function whenRastered(sheet: HTMLElement, run: () => void): void {
  const painted = () => [...sheet.querySelectorAll('canvas')].some(canvas => canvas.width > 1);
  if (painted()) {
    run();
    return;
  }
  const finish = () => {
    watcher.disconnect();
    clearTimeout(timer);
    run();
  };
  const watcher = new MutationObserver(() => painted() && finish());
  const timer = setTimeout(finish, RASTER_WAIT_MS);
  watcher.observe(sheet, { attributes: true, attributeFilter: ['width'], subtree: true });
}

export function mountInkFolio(): void {
  const reader = byId('reader'),
    count = byId('pageCount'),
    title = byId('docTitle'),
    paper = byId('paperScroll'),
    original = byId('original');
  const hosts = [original, byId('translated')];
  const workspace = reader.querySelector<HTMLElement>('.workspace')!;
  const folio = el('div', 'ink-folio'),
    now = el('span', 'ink-folio-now'),
    total = el('span', 'ink-folio-of');
  const thread = el('div', 'ink-thread');
  folio.setAttribute('aria-hidden', 'true');
  thread.setAttribute('aria-hidden', 'true');
  folio.append(now, total);
  workspace.append(folio, thread);
  let page = 0,
    doc = '',
    turn = 0,
    turnedAt = 0;
  const sync = () => {
    const match = /^(\d+)\s*\/\s*(\d+)$/.exec(count.textContent?.trim() ?? '');
    const next = match ? Number(match[1]) : 0,
      pages = match ? Number(match[2]) : 0,
      sameDoc = doc === title.textContent;
    doc = title.textContent ?? '';
    folio.hidden = pages < 2;
    for (const host of hosts) {
      host.style.setProperty('--ink-stack-read', fan(next - 1, -1));
      host.style.setProperty('--ink-stack-left', fan(pages - next, 1));
    }
    if (next === page && sameDoc) return;
    turn = sameDoc && page ? Math.sign(next - page) : 0;
    turnedAt = performance.now();
    page = next;
    now.textContent = String(next);
    now.dataset.digits = String(String(next).length);
    total.textContent = label('of ' + pages, '共 ' + pages + ' 页');
    if (turn && inkMoves())
      now.animate(
        [
          { transform: `translateY(${turn * 0.24}em)`, opacity: 0 },
          { transform: 'none', opacity: 1 }
        ],
        { duration: 520, easing: INK_EASE }
      );
  };
  new MutationObserver(sync).observe(count, { childList: true, characterData: true, subtree: true });
  sync();
  // WHY: the measures are written on the two marks that use them. A custom property set on the workspace would
  // WHY: restyle every text run of the page on each frame of a resize.
  const measure = () => {
    const room = original.getBoundingClientRect().left - paper.getBoundingClientRect().left;
    folio.dataset.room = String(room >= MIN_MARGIN);
    for (const mark of [folio, thread]) {
      mark.style.setProperty('--ink-margin', Math.max(0, room) + 'px');
      mark.style.setProperty('--ink-paper-x', paper.offsetLeft + 'px');
      mark.style.setProperty('--ink-paper-y', paper.offsetTop + 'px');
      mark.style.setProperty('--ink-paper-h', paper.offsetHeight + 'px');
    }
  };
  const card = byId('card');
  // WHY: a floating slip may land on the margin; the numeral steps back rather than show through in pieces.
  const cover = () => {
    const slip = card.hidden || card.dataset.docked ? undefined : card.getBoundingClientRect(),
      mark = now.getBoundingClientRect();
    const covered =
      slip && slip.left < mark.right && slip.right > mark.left && slip.top < mark.bottom && slip.bottom > mark.top;
    folio.dataset.covered = String(Boolean(covered));
  };
  let checking = 0;
  const coverSoon = () => {
    cancelAnimationFrame(checking);
    checking = requestAnimationFrame(cover);
  };
  new MutationObserver(coverSoon).observe(card, {
    attributes: true,
    attributeFilter: ['hidden', 'style', 'data-docked']
  });
  const sizes = new ResizeObserver(() => {
    measure();
    coverSoon();
  });
  sizes.observe(paper);
  sizes.observe(original);
  const develop = (came: HTMLElement) => {
    const arrival = came.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: 520,
      easing: 'ease-out',
      fill: 'backwards'
    });
    arrival.pause();
    whenRastered(came, () => arrival.play());
  };
  let flying: HTMLElement[] = [];
  const turnLeaf = (gone: HTMLElement, came: HTMLElement, direction: number) => {
    const old = pictureOf(gone, came);
    if (!old) {
      develop(came);
      return;
    }
    const leaves = [old];
    flying = leaves;
    const at = came.getBoundingClientRect();
    const stage = onStage(old, at);
    if (stage) stage.style.perspectiveOrigin = at.left - stage.getBoundingClientRect().left + 'px 50%';
    const land = () => {
      for (const leaf of leaves) leaf.remove();
    };
    whenRastered(came, () => {
      if (flying !== leaves) return;
      const fresh = direction < 0 ? pictureOf(came, came, land) : undefined;
      if (fresh) {
        leaves.push(fresh);
        onStage(fresh, came.getBoundingClientRect());
      }
      const motion = fresh
        ? fresh.animate(TURN_BACK, { duration: TURN_MS, easing: 'cubic-bezier(.2, .7, .2, 1)' })
        : old.animate(TURN_AWAY, { duration: TURN_MS, easing: 'cubic-bezier(.3, .55, .25, 1)', fill: 'forwards' });
      motion.finished.then(land, land);
    });
  };
  for (const host of hosts)
    new MutationObserver(records => {
      let gone: HTMLElement | undefined, came: HTMLElement | undefined;
      for (const record of records) {
        gone = [...record.removedNodes].find(isSheet) ?? gone;
        came = [...record.addedNodes].find(isSheet) ?? came;
      }
      if (!came?.isConnected || gone === came || !inkMoves() || !came.getClientRects().length) return;
      const recent = performance.now() - turnedAt < TURN_WINDOW_MS;
      if (host === original) {
        for (const leaf of flying) leaf.remove();
        flying = [];
      }
      if (host === original && gone && recent && turn) turnLeaf(gone, came, turn);
      else if (!gone || recent) develop(came);
    }).observe(host, { childList: true });
}
