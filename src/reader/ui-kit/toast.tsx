import { signal } from '@preact/signals';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { message } from '../error-messages.js';
import { mountIsland } from './mount.js';

export interface ToastAction {
  label: string;
  run: () => unknown;
}

interface ToastPayload {
  id: number;
  text: string;
  actions: readonly ToastAction[];
}

const toastState = signal<ToastPayload | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;
let nextId = 0;
let mountedRoot: HTMLElement | null = null;
let mountedHomeParent: HTMLElement | null = null;
let unmountHost: (() => void) | undefined;

function activeModalDialog(): HTMLDialogElement | null {
  const modals = document.querySelectorAll<HTMLDialogElement>('dialog:modal');
  return modals.length ? modals.item(modals.length - 1) : null;
}

function attachToLayerHost(root: HTMLElement, homeParent: HTMLElement, node: HTMLElement): void {
  // COMPAT: HTML modal <dialog> marks nodes outside its subtree inert even in the Top Layer,
  // blocking clicks on #toast action buttons unless #toastRoot lives inside the topmost modal.
  const modal = activeModalDialog();
  const desiredParent = modal ?? homeParent;
  if (root.parentElement === desiredParent) {
    return;
  }
  if (modal) {
    modal.addEventListener(
      'close',
      () => {
        if (root.parentElement === modal && homeParent.isConnected) {
          attachToLayerHost(root, homeParent, node);
          if (toastState.value && node.isConnected && !node.matches(':popover-open')) {
            node.showPopover();
          }
        }
      },
      { once: true }
    );
  }
  desiredParent.append(root);
}

export function hideToast(): void {
  clearTimeout(timer);
  timer = undefined;
  toastState.value = null;
}

function ToastHost() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const current = toastState.value;
  const busy = current !== null && busyId === current.id;

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !node.isConnected) {
      return;
    }
    if (current) {
      if (mountedRoot && mountedHomeParent) {
        attachToLayerHost(mountedRoot, mountedHomeParent, node);
      }
      // INVARIANT: LIFO Top-Layer re-promotion keeps #toast above any modal <dialog>.
      if (node.matches(':popover-open')) {
        node.hidePopover();
      }
      node.showPopover();
    } else if (node.matches(':popover-open')) {
      node.hidePopover();
    }
  }, [current?.id]);

  async function handleAction(item: ToastAction): Promise<void> {
    const activeId = toastState.value?.id;
    if (activeId === undefined || busyId === activeId) {
      return;
    }
    setBusyId(activeId);
    clearTimeout(timer);
    timer = undefined;
    try {
      await item.run();
      if (toastState.value?.id === activeId) {
        hideToast();
      }
    } catch (error) {
      showToast(message(error));
    } finally {
      setBusyId(prev => (prev === activeId ? null : prev));
    }
  }

  return (
    <div
      id="toast"
      ref={ref}
      role="status"
      popover="manual"
      class="fixed top-auto inset-x-0 bottom-4 mx-auto my-0 w-fit max-w-[90vw] open:flex flex-wrap items-center gap-x-2 gap-y-1 border-0 rounded-md bg-toast-bg text-toast-ink px-4 py-2 text-xs font-sans shadow-[var(--toast-shadow)] overflow-visible mobile:bottom-[calc(58px+env(safe-area-inset-bottom))]"
    >
      {current ? (
        <>
          <span>{current.text}</span>
          {current.actions.map((item, index) => (
            <button
              key={`${current.id}-${index}-${item.label}`}
              type="button"
              disabled={busy}
              class="toast-action inline-flex items-center justify-center min-h-6 px-1.5 ml-1 text-inherit bg-transparent border-0 rounded-sm underline underline-offset-2 font-[inherit] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-60 disabled:cursor-default mobile:min-w-11 mobile:min-h-11"
              onClick={() => void handleAction(item)}
            >
              {item.label}
            </button>
          ))}
        </>
      ) : null}
    </div>
  );
}

export function mountToastHost(root?: HTMLElement): () => void {
  if (mountedRoot?.isConnected && (!root || mountedRoot === root)) {
    return unmountHost!;
  }
  if (unmountHost) {
    unmountHost();
    unmountHost = undefined;
    mountedRoot = null;
  }
  let target = root ?? document.getElementById('toastRoot');
  // COMPAT: Remove legacy static #toast placeholders in standalone test fixtures to prevent duplicate IDs.
  const legacy = document.getElementById('toast');
  if (legacy && (!target || !target.contains(legacy))) {
    legacy.remove();
  }
  if (!target) {
    target = document.createElement('div');
    target.id = 'toastRoot';
    document.body.append(target);
  }
  target.classList.add('contents');
  mountedRoot = target;
  mountedHomeParent = target.parentElement ?? document.body;
  const dispose = mountIsland(target, <ToastHost />);
  unmountHost = () => {
    dispose();
    if (mountedHomeParent?.isConnected && target.parentElement !== mountedHomeParent) {
      mountedHomeParent.append(target);
    }
    if (mountedRoot === target) {
      mountedRoot = null;
      mountedHomeParent = null;
      unmountHost = undefined;
    }
  };
  return unmountHost;
}

function normalizeActions(action?: ToastAction | readonly ToastAction[]): readonly ToastAction[] {
  if (!action) {
    return [];
  }
  return 'label' in action ? [action] : action;
}

export function showToast(text: string, action?: ToastAction | readonly ToastAction[]): void {
  mountToastHost();
  clearTimeout(timer);
  const actions = normalizeActions(action);
  toastState.value = { id: ++nextId, text, actions };
  timer = setTimeout(
    () => {
      hideToast();
    },
    actions.length ? 10000 : 5500
  );
}
