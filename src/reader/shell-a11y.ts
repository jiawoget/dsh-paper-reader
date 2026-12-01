import {
  quoteLocator,
  writeTranslatedLocator,
  type TranslatedLocator
} from '../shared/source-link.js';
import type { ResearchViewId } from './research/view-types.js';

export const THEME_COLORS = { light: '#ffffff', dark: '#16181f' } as const;
const WORKSPACE_VIEW_IDS: readonly ResearchViewId[] = [
  'deep-search',
  'citation-map',
  'citations',
  'review-table',
  'field-trends',
  'library-chat'
];

interface ThemeMetaDoc {
  documentElement: Element;
  head: { append(node: HTMLMetaElement): void };
  querySelector<T extends Element = Element>(selectors: string): T | null;
  createElement(tagName: 'meta'): HTMLMetaElement;
  defaultView: { getComputedStyle(el: Element): { getPropertyValue(prop: string): string } } | null;
}

export function syncThemeColorMeta(theme: 'light' | 'dark', doc: ThemeMetaDoc = document): void {
  let meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = doc.createElement('meta');
    meta.name = 'theme-color';
    doc.head.append(meta);
  }
  const computed = doc.defaultView
    ?.getComputedStyle(doc.documentElement)
    .getPropertyValue('--paper')
    .trim();
  meta.content = computed || THEME_COLORS[theme];
}

export const isTouchOrNarrowViewport = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(max-width: 700px), (pointer: coarse)').matches;

export function initSkipLink(text: string): void {
  const link = document.getElementById('skipLink');
  if (!(link instanceof HTMLAnchorElement)) {
    return;
  }
  link.textContent = text;
  link.addEventListener('click', event => {
    event.preventDefault();
    const ws = document.getElementById('researchWorkspace');
    (ws && !ws.hidden
      ? ws.querySelector<HTMLElement>('.rw-main')
      : document.getElementById('paperScroll')
    )?.focus();
  });
}

export function buildSourceLinkHref(
  baseHref: string,
  source: { docId: string; page: number; anchor?: string; sourceUrl?: string },
  quote = '',
  translatedTarget?: TranslatedLocator
): string {
  const target = new URL('index.html', baseHref);
  const parsed =
    source.sourceUrl && URL.canParse(source.sourceUrl) ? new URL(source.sourceUrl) : undefined;
  if (parsed) {
    for (const [key, value] of parsed.searchParams) {
      target.searchParams.set(key, value);
    }
  }
  if (!target.searchParams.has('doc')) {
    target.searchParams.set('doc', source.docId);
  }
  if (!target.searchParams.has('page')) {
    target.searchParams.set('page', String(source.page));
  }
  if (source.anchor && !target.searchParams.has('anchor')) {
    target.searchParams.set('anchor', source.anchor);
  }
  if (quote && !target.searchParams.has('quote')) {
    target.searchParams.set('quote', quoteLocator(quote));
  }
  if (translatedTarget && !target.searchParams.has('targetQuote')) {
    writeTranslatedLocator(target, translatedTarget);
  }
  return target.href;
}

export function parseWorkspaceHash(
  hash: string
): { mode: 'research'; view: ResearchViewId } | { mode: 'reader' } | null {
  const raw = hash.replace(/^#/, '').trim();
  if (!raw || raw === 'reader') {
    return { mode: 'reader' };
  }
  if (raw === 'research' || raw === 'research/') {
    return { mode: 'research', view: 'deep-search' };
  }
  if (!raw.startsWith('research/')) {
    return null;
  }
  const view = WORKSPACE_VIEW_IDS.find(
    id => id === raw.slice('research/'.length).split(/[/?#]/)[0]
  );
  return view ? { mode: 'research', view } : null;
}

export function workspaceHashUrl(href: string, target: 'reader' | ResearchViewId): string {
  const url = new URL(href);
  url.hash = target === 'reader' ? '#reader' : '#research/' + target;
  return url.href;
}

export function pushWorkspaceHash(target: 'reader' | ResearchViewId, replace = false): void {
  const next = workspaceHashUrl(location.href, target);
  if (location.href !== next) {
    history[replace ? 'replaceState' : 'pushState'](null, '', next);
  }
}

export function moveMenuFocus(items: readonly HTMLElement[], event: KeyboardEvent): boolean {
  if (!items.length) {
    return false;
  }
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next =
    event.key === 'ArrowDown'
      ? (index + 1) % items.length
      : event.key === 'ArrowUp'
        ? (index <= 0 ? items.length : index) - 1
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : -1;
  if (next < 0) {
    return false;
  }
  event.preventDefault();
  items[next].focus({ preventScroll: true });
  return true;
}
