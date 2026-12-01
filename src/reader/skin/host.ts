import { syncThemeColorMeta } from '../shell-a11y.js';
import type {
  GlideTrack,
  SheetSnapshot,
  SkinDefinition,
  SkinHooks,
  SkinPageState,
  SkinRuntime
} from './types.js';

export const DEFAULT_SKIN_ID = 'ink';
const STORE_KEY = 'reader.skin';

const registry = new Map<string, SkinDefinition>();
const snapshots = new WeakMap<HTMLElement, SheetSnapshot>();
const tracks: GlideTrack[] = [];
const listeners = new Set<(skin: SkinDefinition) => void>();

let active: SkinDefinition | undefined;
let activeHooks: SkinHooks | undefined;
let mounted = false;
let lastPage: SkinPageState | undefined;
let lastSelectionCard: { open: boolean; rect?: DOMRect } = { open: false };
let pendingTransition: AbortController | undefined;

const isReducedMotion = (): boolean =>
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) ||
  (typeof document !== 'undefined' && Boolean(document.hidden));

function pruneDisconnectedTracks(): void {
  for (let i = tracks.length - 1; i >= 0; i--) {
    if (tracks[i].element.isConnected === false) {
      const [removed] = tracks.splice(i, 1);
      activeHooks?.onGlideTrackUnregistered?.(removed.element);
    }
  }
}

const runtime: SkinRuntime = {
  get activeId() {
    return active?.id ?? DEFAULT_SKIN_ID;
  },
  get reducedMotion() {
    return isReducedMotion();
  },
  snapshotOf: sheet => snapshots.get(sheet),
  glideTracks: () => {
    pruneDisconnectedTracks();
    return tracks;
  }
};

function readStoredSkinId(): string | undefined {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(STORE_KEY) : null;
    if (stored) {
      return stored;
    }
  } catch {}
  if (typeof document !== 'undefined') {
    return document.documentElement.dataset.skin || undefined;
  }
  return undefined;
}

function resolveSkin(id?: string | null): SkinDefinition | undefined {
  if (id && registry.has(id)) {
    return registry.get(id);
  }
  return registry.get(DEFAULT_SKIN_ID) ?? registry.values().next().value;
}

function applySkin(next: SkinDefinition, persist: boolean): void {
  activeHooks?.unmount?.();
  activeHooks = undefined;
  active = next;
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.skin = next.id;
    syncThemeColorMeta(root.dataset.theme === 'dark' ? 'dark' : 'light');
  }
  if (persist) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORE_KEY, next.id);
      }
    } catch {}
  }
  if (mounted) {
    pruneDisconnectedTracks();
    activeHooks = next.hooks?.();
    activeHooks?.mount?.(runtime);
    if (lastPage) {
      activeHooks?.onPageChange?.(lastPage);
    }
    if (lastSelectionCard.open) {
      activeHooks?.onSelectionCard?.(true, lastSelectionCard.rect);
    }
  }
  for (const listener of listeners) {
    listener(next);
  }
}

export function registerSkin(def: SkinDefinition): void {
  registry.set(def.id, def);
}

export function listSkins(): readonly SkinDefinition[] {
  return [...registry.values()];
}

export function activeSkin(): SkinDefinition | undefined {
  return active ?? resolveSkin(readStoredSkinId());
}

function cancelPendingTransition(): void {
  pendingTransition?.abort();
  pendingTransition = undefined;
}

export function selectSkin(id: string): boolean {
  const next = registry.get(id);
  if (!next) {
    return false;
  }
  cancelPendingTransition();
  if (active?.id === next.id && mounted) {
    return true;
  }
  const controller = new AbortController();
  pendingTransition = controller;
  let applied = false;
  const apply = () => {
    if (applied || controller.signal.aborted) {
      return;
    }
    applied = true;
    if (pendingTransition === controller) {
      pendingTransition = undefined;
    }
    applySkin(next, true);
  };
  if (activeHooks?.onTransitionTo?.(next, apply, controller.signal) === true) {
    return true;
  }
  apply();
  return true;
}

export function mountSkinHost(): void {
  cancelPendingTransition();
  mounted = true;
  const resolved = resolveSkin(readStoredSkinId());
  if (resolved) {
    applySkin(resolved, false);
  }
}

export function onSkinChange(listener: (skin: SkinDefinition) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function registerSheetSnapshot(sheet: HTMLElement, snapshot: SheetSnapshot): void {
  snapshots.set(sheet, snapshot);
}

export function registerSkinGlideTrack(
  element: HTMLElement,
  currentSelector: string,
  separateMark?: boolean
): () => void {
  pruneDisconnectedTracks();
  const track: GlideTrack = { element, currentSelector, separateMark };
  const idx = tracks.findIndex(item => item.element === element);
  if (idx >= 0) {
    tracks[idx] = track;
  } else {
    tracks.push(track);
  }
  activeHooks?.onGlideTrackRegistered?.(track);
  return () => {
    const currentIdx = tracks.findIndex(item => item.element === element);
    if (currentIdx >= 0) {
      tracks.splice(currentIdx, 1);
    }
    activeHooks?.onGlideTrackUnregistered?.(element);
  };
}

export function notifySkinPage(state: SkinPageState): void {
  lastPage = state;
  activeHooks?.onPageChange?.(state);
}

export function notifySkinSheetMounted(
  host: HTMLElement,
  prev: HTMLElement | undefined,
  next: HTMLElement
): void {
  activeHooks?.onSheetMounted?.(host, prev, next);
}

export function runSkinLayoutTransition(
  update: () => void,
  hosts: () => (HTMLElement | null)[]
): void {
  if (activeHooks?.onLayoutTransition?.(update, hosts) !== true) {
    update();
  }
}

export function notifySkinHighlight(range: Range, color: string): void {
  activeHooks?.onHighlightCommit?.(range, color);
}

export function notifySkinSelectionCard(open: boolean, rect?: DOMRect): void {
  lastSelectionCard = open ? { open: true, rect } : { open: false };
  activeHooks?.onSelectionCard?.(open, rect);
}
