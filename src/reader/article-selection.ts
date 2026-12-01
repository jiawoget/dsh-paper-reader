import type { ReaderBlock, ReadingSide, SelectionHit, SelectionSegment } from '../shared/types.js';
import type { SavedSelectionRange, TranslatedLocator } from '../shared/source-link.js';
import { rangeInArticle } from './article-content.js';
import { pairSelection } from './pdf/alignment.js';
import { ambiguousQuote, restoreSelection } from './saved-selection.js';

export interface ArticlePair {
  block: ReaderBlock;
  source: HTMLElement;
  translation: HTMLElement;
}

export interface SelectionPaintEnv {
  pairs: ReadonlyMap<string, ArticlePair>;
  win: Window;
  onAmbiguousQuote?: () => void;
  regions?: { mark: (id: string, located?: boolean) => void; rect: (id: string) => DOMRect | null };
}

type SavedLoc = {
  id: string;
  quote?: string;
  target?: TranslatedLocator;
  range?: SavedSelectionRange;
  parts?: SelectionSegment[];
};

const hasHighlight = () => 'highlights' in CSS && typeof Highlight !== 'undefined';

function setHighlight(ranges?: Range[]): void {
  if (!hasHighlight()) {
    return;
  }
  if (ranges) {
    CSS.highlights.set('dsh-web-quote', new Highlight(...ranges));
  } else {
    CSS.highlights.delete('dsh-web-quote');
  }
}

export const pairBody = (row: HTMLElement): HTMLElement =>
  row.classList.contains('web-reading-row') ? (row.firstElementChild as HTMLElement) : row;

export const rangeForPairQuote = (
  pair: ArticlePair,
  side: ReadingSide,
  quote: string,
  offset?: number
): Range | null =>
  rangeInArticle(
    pairBody(pair[side]),
    side === 'source' ? pair.block.text : pair.block.translation || '',
    quote,
    offset
  );

function partRanges(pair: ArticlePair, part: SelectionSegment, side: ReadingSide): Range[] {
  const q = side === 'source' ? part.original : (part.translated ?? '');
  const primary = part.ranges.length
    ? part.ranges
    : [rangeForPairQuote(pair, side, q, part.offset)];
  const opp =
    side === 'translation'
      ? rangeForPairQuote(pair, 'source', part.original)
      : rangeForPairQuote(pair, 'translation', part.translated ?? pair.block.translation ?? '');
  return [...primary, opp].filter((r): r is Range => Boolean(r));
}

function revealQuote(win: Window, range: Range): void {
  const first = range.getClientRects()[0];
  if (!first) {
    return;
  }
  let el = range.startContainer.parentElement;
  while (
    el &&
    !(
      el.scrollHeight > el.clientHeight &&
      /auto|scroll|overlay/.test(win.getComputedStyle(el).overflowY)
    )
  ) {
    el = el.parentElement;
  }
  const top = el ? el.getBoundingClientRect().top + el.clientTop : 0;
  const height = el ? el.clientHeight : win.innerHeight;
  if (first.top < top || first.bottom > top + height) {
    const delta = first.top - top - Math.max(0, (height - first.height) / 2);
    if (el) {
      el.scrollTop += delta;
    } else {
      win.scrollBy({ top: delta, behavior: 'instant' });
    }
  }
}

export function createArticleSelection(env: SelectionPaintEnv) {
  let activeId = '';
  let selectionHit: SelectionHit | undefined;
  let location: SavedLoc | undefined;

  const toggle = (id: string, flag: string, value: boolean) => {
    const p = env.pairs.get(id);
    p?.source.classList.toggle(flag, value);
    p?.translation.classList.toggle(flag, value);
  };
  const clearParts = (parts?: SelectionSegment[]) => {
    for (const { id } of parts ?? []) {
      toggle(id, 'is-highlighted', false);
      toggle(id, 'has-text-selection', false);
    }
  };
  const clearLocation = () => {
    if (location) {
      toggle(location.id, 'is-located', false);
    }
    clearParts(location?.parts);
    location = undefined;
  };
  const paintParts = (parts: SelectionSegment[], side: ReadingSide): Range[] => {
    const paintText = hasHighlight();
    const ranges: Range[] = [];
    for (const part of parts) {
      const pair = env.pairs.get(part.id);
      if (pair) {
        toggle(part.id, 'is-highlighted', true);
        toggle(part.id, 'has-text-selection', paintText);
        ranges.push(...partRanges(pair, part, side));
      }
    }
    if (paintText) {
      setHighlight(ranges);
    }
    return ranges;
  };
  const paintLocation = (): Range | undefined => {
    if (!location?.range) {
      return undefined;
    }
    const blocks = Array.from(env.pairs.values(), p => p.block);
    location.parts = restoreSelection(
      blocks,
      location.id,
      location.quote,
      location.target,
      location.range
    );
    return location.parts
      ? paintParts(location.parts, location.target ? 'translation' : 'source')[0]
      : undefined;
  };
  const select = (hit?: SelectionHit): void => {
    env.regions?.mark(hit?.regionText !== undefined ? hit.id : '');
    if (selectionHit) {
      clearParts(selectionHit.segments);
      toggle(selectionHit.id, 'is-highlighted', false);
      setHighlight();
    }
    selectionHit = hit;
    if (!hit) {
      return;
    }
    clearLocation();
    toggle(activeId, 'is-highlighted', false);
    activeId = '';
    if (hit.segments?.length) {
      paintParts(hit.segments, hit.side);
    } else {
      toggle(hit.id, 'is-highlighted', true);
    }
  };
  const paintMarker = (m?: SavedLoc): void => {
    setHighlight();
    const pair = m?.quote ? env.pairs.get(m.id) : undefined;
    if (!pair || !m?.quote || ambiguousQuote(pair.block, m.quote, m.target)) {
      return;
    }
    const side: ReadingSide = m.target ? 'translation' : 'source';
    const q = m.target ? m.target.text : m.quote;
    const aligned = pairSelection(pair.block, q, side === 'source' ? 'original' : 'translated');
    const found = partRanges(
      pair,
      { id: m.id, ...aligned, offset: m.target?.offset, ranges: [] },
      side
    );
    if (found.length) {
      setHighlight(found);
    }
  };
  const highlight = (id: string, on = true, quote?: string, target?: TranslatedLocator): void => {
    if (selectionHit) {
      return;
    }
    if (on && activeId !== id) {
      toggle(activeId, 'is-highlighted', false);
    }
    toggle(id, 'is-highlighted', on);
    if (!on && activeId !== id) {
      return;
    }
    activeId = on ? id : '';
    if (!on && location?.parts) {
      paintParts(location.parts, location.target ? 'translation' : 'source');
    } else {
      paintMarker(on ? { id, quote, target } : location);
    }
  };
  const locate = (
    id: string,
    quote?: string,
    target?: TranslatedLocator,
    range?: SavedSelectionRange
  ): boolean => {
    const pair = env.pairs.get(id);
    if (!pair && !env.regions?.rect(id)) {
      return false;
    }
    select();
    clearLocation();
    if (!pair) {
      env.regions!.mark(id, true);
      return true;
    }
    location = { id, quote, target, range };
    toggle(id, 'is-located', true);
    pair.translation.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    pair.source.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const exact = paintLocation();
    if (exact) {
      revealQuote(env.win, exact);
      return true;
    }
    if (ambiguousQuote(pair.block, quote, target)) {
      env.onAmbiguousQuote?.();
    } else if (quote) {
      const found = target
        ? rangeForPairQuote(pair, 'translation', target.text, target.offset)
        : rangeForPairQuote(pair, 'source', quote) || rangeForPairQuote(pair, 'translation', quote);
      if (found) {
        revealQuote(env.win, found);
      }
    }
    highlight(id, true, quote, target);
    return true;
  };
  return {
    toggle,
    select,
    highlight,
    locate,
    refresh: () =>
      selectionHit ? select(selectionHit) : void (location?.range && paintLocation()),
    dispose: () => setHighlight()
  };
}
