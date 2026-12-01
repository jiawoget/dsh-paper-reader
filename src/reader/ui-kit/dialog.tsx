import type { ComponentChild, ComponentChildren } from 'preact';
import { mountIsland } from './mount.js';

let unmountActive: (() => void) | null = null;
const boundDialogs = new WeakSet<HTMLDialogElement>();
const dialogEl = () => document.getElementById('dialog') as HTMLDialogElement | null;

export function unmountDialog(): void {
  const fn = unmountActive;
  unmountActive = null;
  fn?.();
}

export function closeDialog(): void {
  const dlg = dialogEl();
  if (dlg?.open) {
    dlg.close();
  }
}

export function openDialog(title: string, renderBody: () => ComponentChild): void {
  const dlg = dialogEl();
  const heading = document.getElementById('dialogTitle');
  const body = document.getElementById('dialogBody');
  if (!dlg || !heading || !body) {
    throw new Error('Missing dialog container');
  }
  if (!boundDialogs.has(dlg)) {
    boundDialogs.add(dlg);
    dlg.addEventListener('close', unmountDialog);
  }
  unmountDialog();
  heading.textContent = title;
  body.replaceChildren();
  dlg.scrollTop = 0;
  if (!dlg.open) {
    dlg.showModal();
  }
  unmountActive = mountIsland(body, renderBody());
}

export function DialogFooter(p: { children: ComponentChildren; className?: string }) {
  return (
    <div class={p.className ? `dialog-footer ${p.className}` : 'dialog-footer'}>{p.children}</div>
  );
}
