import { el, readerLabel as label } from '../../ui.js';
import {
  FLIGHT_MS,
  INK_EASE,
  onStage,
  pictureOf,
  removeStage,
  runInkFlip,
  runInkWash
} from '../ink-stage.js';
import { animateHighlightStroke } from '../ink-stroke.js';
import type {
  GlideTrack,
  SkinDefinition,
  SkinHooks,
  SkinPageState,
  SkinRuntime
} from '../types.js';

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

function fan(count: number, side: 1 | -1): string {
  const leaves =
    count <= 0 ? 0 : Math.min(MAX_LEAVES, Math.max(1, Math.round(1.4 * Math.sqrt(count))));
  const shadows = Array.from({ length: leaves }, (_, index) => {
    const leaf = index + 1;
    const x = side * 3 * leaf;
    return `${x}px 0 0 ${-leaf}px var(--ink-sheet), ${x}px 0 0 ${1 - leaf}px var(--ink-sheet-edge)`;
  });
  return shadows.join(', ') || NO_STACK;
}

function createInkHooks(): SkinHooks {
  const ac = new AbortController();
  const cleanups: (() => void)[] = [];
  const gliders = new Map<HTMLElement, () => void>();
  const animations = new Set<Animation>();
  let rt: SkinRuntime | undefined;
  let original: HTMLElement | undefined;
  let translated: HTMLElement | undefined;
  let folio: HTMLElement | undefined;
  let nowEl: HTMLElement | undefined;
  let totalEl: HTMLElement | undefined;
  let thread: HTMLElement | undefined;
  let page = 0;
  let docId = '';
  let turn = 0;
  let pendingHosts = new Set<HTMLElement>();
  let flying: HTMLElement[] = [];
  let checking = 0;
  let cardRect: DOMRect | undefined;
  let coverSoon: (() => void) | undefined;

  const moves = () => Boolean(rt && !rt.reducedMotion && !ac.signal.aborted);

  const trackAnim = (anim: Animation): Animation => {
    animations.add(anim);
    const release = () => animations.delete(anim);
    anim.finished.then(release, release);
    return anim;
  };

  const whenReady = (sheet: HTMLElement, run: () => void) => {
    if (ac.signal.aborted) {
      return;
    }
    const snap = rt?.snapshotOf(sheet);
    if (!snap || snap.raster.width > 1) {
      run();
      return;
    }
    let done = false;
    const stopTimer = () => clearTimeout(timer);
    const finish = () => {
      if (done || ac.signal.aborted) {
        return;
      }
      done = true;
      stopTimer();
      ac.signal.removeEventListener('abort', stopTimer);
      run();
    };
    const timer = setTimeout(finish, RASTER_WAIT_MS);
    ac.signal.addEventListener('abort', stopTimer, { once: true });
    void snap.ready.then(finish, finish);
  };

  const develop = (came: HTMLElement) => {
    const arrival = trackAnim(
      came.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: FLIGHT_MS,
        easing: 'ease-out',
        fill: 'backwards'
      })
    );
    arrival.pause();
    whenReady(came, () => arrival.play());
  };

  const turnLeaf = (gone: HTMLElement, came: HTMLElement, direction: number) => {
    const old = pictureOf(rt?.snapshotOf(gone), came, undefined, ac.signal);
    if (!old) {
      develop(came);
      return;
    }
    const leaves = [old];
    flying = leaves;
    const at = came.getBoundingClientRect();
    const stage = onStage(old, at);
    if (stage) {
      stage.style.perspectiveOrigin = at.left - stage.getBoundingClientRect().left + 'px 50%';
    }
    const land = () => {
      for (const leaf of leaves) {
        leaf.remove();
      }
    };
    whenReady(came, () => {
      if (flying !== leaves || ac.signal.aborted) {
        return;
      }
      const fresh =
        direction < 0 ? pictureOf(rt?.snapshotOf(came), came, land, ac.signal) : undefined;
      if (fresh) {
        leaves.push(fresh);
        onStage(fresh, came.getBoundingClientRect());
      }
      const motion = trackAnim(
        fresh
          ? fresh.animate(TURN_BACK, { duration: TURN_MS, easing: 'cubic-bezier(.2, .7, .2, 1)' })
          : old.animate(TURN_AWAY, {
              duration: TURN_MS,
              easing: 'cubic-bezier(.3, .55, .25, 1)',
              fill: 'forwards'
            })
      );
      motion.finished.then(land, land);
    });
  };

  // WHY: the position is written on `mark` for long lists so moving the indicator does not restyle every row.
  const attachGlide = (track: GlideTrack) => {
    if (ac.signal.aborted) {
      return;
    }
    gliders.get(track.element)?.();
    gliders.delete(track.element);
    const mark = track.separateMark ? el('div', 'ink-place') : undefined;
    if (mark) {
      mark.setAttribute('aria-hidden', 'true');
    }
    const holder = mark ?? track.element;
    const sync = () => {
      if (mark && mark.parentElement !== track.element) {
        track.element.append(mark);
      }
      const active = track.element.querySelector<HTMLElement>(track.currentSelector);
      if (!active?.offsetWidth) {
        delete track.element.dataset.inkGlide;
        return;
      }
      const from = track.element.getBoundingClientRect();
      const to = active.getBoundingClientRect();
      holder.style.setProperty(
        '--ink-glide-x',
        to.left - from.left + track.element.scrollLeft + 'px'
      );
      holder.style.setProperty('--ink-glide-y', to.top - from.top + track.element.scrollTop + 'px');
      holder.style.setProperty('--ink-glide-w', String(to.width));
      holder.style.setProperty('--ink-glide-h', String(to.height));
      track.element.dataset.inkGlide = 'on';
    };
    const mo = new MutationObserver(sync);
    mo.observe(track.element, {
      attributes: true,
      subtree: true,
      childList: true,
      attributeFilter: ['aria-selected', 'aria-pressed', 'aria-current', 'hidden', 'open']
    });
    const ro = new ResizeObserver(sync);
    ro.observe(track.element);
    document.fonts?.addEventListener('loadingdone', sync, { signal: ac.signal });
    sync();
    gliders.set(track.element, () => {
      mo.disconnect();
      ro.disconnect();
      document.fonts?.removeEventListener('loadingdone', sync);
      mark?.remove();
      delete track.element.dataset.inkGlide;
      for (const prop of ['--ink-glide-x', '--ink-glide-y', '--ink-glide-w', '--ink-glide-h']) {
        holder.style.removeProperty(prop);
      }
    });
  };

  return {
    mount(runtime) {
      rt = runtime;
      const reader = document.getElementById('reader');
      const paper = document.getElementById('paperScroll');
      original = document.getElementById('original') ?? undefined;
      translated = document.getElementById('translated') ?? undefined;
      const workspace = reader?.querySelector<HTMLElement>('.workspace');
      if (workspace && paper && original && translated) {
        folio = el('div', 'ink-folio');
        nowEl = el('span', 'ink-folio-now');
        totalEl = el('span', 'ink-folio-of');
        thread = el('div', 'ink-thread');
        folio.hidden = true;
        folio.setAttribute('aria-hidden', 'true');
        thread.setAttribute('aria-hidden', 'true');
        folio.append(nowEl, totalEl);
        workspace.append(folio, thread);
        // WHY: measures are written on the two marks that use them so resizing never restyles every text run.
        const measure = () => {
          if (!folio || !thread || !original) {
            return;
          }
          const room = original.getBoundingClientRect().left - paper.getBoundingClientRect().left;
          folio.dataset.room = String(room >= MIN_MARGIN);
          for (const mark of [folio, thread]) {
            mark.style.setProperty('--ink-margin', Math.max(0, room) + 'px');
            mark.style.setProperty('--ink-paper-x', paper.offsetLeft + 'px');
            mark.style.setProperty('--ink-paper-y', paper.offsetTop + 'px');
            mark.style.setProperty('--ink-paper-h', paper.offsetHeight + 'px');
          }
        };
        const cover = () => {
          checking = 0;
          if (!folio || !nowEl || ac.signal.aborted) {
            return;
          }
          const mark = nowEl.getBoundingClientRect();
          const covered =
            cardRect &&
            cardRect.left < mark.right &&
            cardRect.right > mark.left &&
            cardRect.top < mark.bottom &&
            cardRect.bottom > mark.top;
          folio.dataset.covered = String(Boolean(covered));
        };
        coverSoon = () => {
          if (checking) {
            cancelAnimationFrame(checking);
            checking = 0;
          }
          if (typeof requestAnimationFrame === 'function') {
            checking = requestAnimationFrame(cover);
          } else {
            cover();
          }
        };
        const sizes = new ResizeObserver(() => {
          measure();
          if (cardRect) {
            coverSoon?.();
          }
        });
        sizes.observe(paper);
        sizes.observe(original);
        cleanups.push(() => {
          sizes.disconnect();
        });
        measure();
      }
      for (const track of runtime.glideTracks()) {
        attachGlide(track);
      }
    },

    unmount() {
      ac.abort();
      if (checking) {
        cancelAnimationFrame(checking);
        checking = 0;
      }
      cardRect = undefined;
      coverSoon = undefined;
      for (const anim of animations) {
        anim.cancel();
      }
      animations.clear();
      for (const leaf of flying) {
        leaf.remove();
      }
      flying = [];
      for (const stroke of document.querySelectorAll('.ink-stroke')) {
        stroke.remove();
      }
      for (const fn of cleanups) {
        fn();
      }
      cleanups.length = 0;
      for (const teardown of gliders.values()) {
        teardown();
      }
      gliders.clear();
      folio?.remove();
      thread?.remove();
      removeStage();
      for (const host of [original, translated]) {
        host?.style.removeProperty('--ink-stack-read');
        host?.style.removeProperty('--ink-stack-left');
      }
      pendingHosts.clear();
      folio = nowEl = totalEl = thread = original = translated = undefined;
      rt = undefined;
    },

    onPageChange(state: SkinPageState) {
      if (ac.signal.aborted) {
        return;
      }
      const sameDoc = docId === state.docId;
      docId = state.docId;
      if (folio) {
        folio.hidden = state.pages < 2;
      }
      for (const host of [original, translated]) {
        host?.style.setProperty('--ink-stack-read', fan(state.page - 1, -1));
        host?.style.setProperty('--ink-stack-left', fan(state.pages - state.page, 1));
      }
      if (state.page === page && sameDoc) {
        return;
      }
      turn = sameDoc && page ? Math.sign(state.page - page) : 0;
      page = state.page;
      pendingHosts = new Set([original, translated].filter((h): h is HTMLElement => Boolean(h)));
      if (nowEl && totalEl) {
        nowEl.textContent = String(state.page);
        nowEl.dataset.digits = String(String(state.page).length);
        totalEl.textContent = label('of ' + state.pages, '共 ' + state.pages + ' 页');
        if (turn && moves()) {
          trackAnim(
            nowEl.animate(
              [
                { transform: `translateY(${turn * 0.24}em)`, opacity: 0 },
                { transform: 'none', opacity: 1 }
              ],
              { duration: FLIGHT_MS, easing: INK_EASE }
            )
          );
        }
      }
    },

    onSheetMounted(host, prev, next) {
      if (
        ac.signal.aborted ||
        !next.isConnected ||
        prev === next ||
        !moves() ||
        !next.getClientRects().length
      ) {
        return;
      }
      const isPending = pendingHosts.delete(host);
      if (host === original) {
        for (const leaf of flying) {
          leaf.remove();
        }
        flying = [];
      }
      if (host === original && prev && isPending && turn) {
        turnLeaf(prev, next, turn);
      } else if (!prev || isPending) {
        develop(next);
      }
    },

    onLayoutTransition(update, hosts) {
      if (!moves() || !rt) {
        return false;
      }
      runInkFlip(update, hosts, rt.snapshotOf, trackAnim, ac.signal);
      return true;
    },

    onHighlightCommit(range, color) {
      if (moves()) {
        animateHighlightStroke(range, color, ac.signal);
      }
    },

    onSelectionCard(open, rect) {
      if (ac.signal.aborted) {
        return;
      }
      cardRect = open ? rect : undefined;
      if (!cardRect) {
        if (checking) {
          cancelAnimationFrame(checking);
          checking = 0;
        }
        if (folio) {
          folio.dataset.covered = 'false';
        }
        return;
      }
      coverSoon?.();
    },

    onGlideTrackRegistered(track) {
      attachGlide(track);
    },

    onGlideTrackUnregistered(element) {
      gliders.get(element)?.();
      gliders.delete(element);
    },

    onTransitionTo(_next, apply, signal) {
      if (!moves()) {
        return false;
      }
      runInkWash(apply, signal);
      return true;
    }
  };
}

export const inkSkin: SkinDefinition = {
  id: 'ink',
  label: () => label('Blue Ink', '蓝墨'),
  hooks: createInkHooks
};
