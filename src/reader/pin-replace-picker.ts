import { researchText } from './research/labels.js';
import { byId, el, icon, readerLabel as label } from './ui.js';

interface PinReplaceItem {
  key: string;
  caption: string;
  image: string;
}

export function openPinReplacePicker(
  items: readonly PinReplaceItem[],
  onPick: (key: string) => void
): () => void {
  const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = el('dialog', 'pin-replace-dialog');
  const head = el('header');
  const title = el('h2', '', label('Replace a pinned figure', '替换一张已钉选图表'));
  dialog.setAttribute('aria-labelledby', 'pinReplaceTitle');
  title.id = 'pinReplaceTitle';
  const closeBtn = el('button', 'icon-btn pin-replace-close');
  closeBtn.type = 'button';
  closeBtn.ariaLabel = closeBtn.title = label('Close replacement picker', '关闭替换窗口');
  closeBtn.append(icon('close', 16));
  head.append(title, closeBtn);
  const body = el('div', 'pin-replace-body');
  const list = el('div', 'pin-replace-list');
  const buttons: HTMLButtonElement[] = [];
  let picked = false;
  let closed = false;
  const cleanup = () => {
    if (closed) {
      return;
    }
    closed = true;
    if (dialog.open) {
      dialog.close();
    }
    dialog.remove();
    if (!picked) {
      const cap = document.getElementById('captureRegion');
      const fallback = cap && !cap.hidden && cap.offsetParent ? cap : byId('paperScroll');
      (prior && prior.isConnected && !prior.closest('[hidden]') && prior !== document.body
        ? prior
        : fallback
      ).focus({
        preventScroll: true
      });
    }
  };
  for (const item of items) {
    const option = el('button', 'pin-replace-option');
    const thumb = el('img', 'pin-replace-thumb');
    option.type = 'button';
    option.dataset.pinKey = item.key;
    option.ariaLabel = label('Replace ', '替换 ') + item.caption;
    thumb.src = item.image;
    thumb.alt = '';
    thumb.draggable = false;
    option.append(
      thumb,
      el('span', 'pin-replace-caption', item.caption),
      el('span', 'pin-replace-action', label('Replace', '替换'))
    );
    option.addEventListener('click', () => {
      picked = true;
      cleanup();
      onPick(item.key);
    });
    buttons.push(option);
    list.append(option);
  }
  const footer = el('div', 'dialog-footer');
  const cancelBtn = el('button', 'btn', researchText.resourceCancel());
  cancelBtn.type = 'button';
  cancelBtn.addEventListener('click', cleanup);
  footer.append(cancelBtn);
  body.append(list, footer);
  dialog.append(head, body);
  closeBtn.addEventListener('click', cleanup);
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    cleanup();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      cleanup();
    }
  });
  dialog.addEventListener('keydown', event => {
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (idx < 0) {
      return;
    }
    const next =
      event.key === 'ArrowDown'
        ? (idx + 1) % buttons.length
        : event.key === 'ArrowUp'
          ? (idx - 1 + buttons.length) % buttons.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? buttons.length - 1
              : -1;
    if (next >= 0) {
      event.preventDefault();
      buttons[next].focus({ preventScroll: true });
    }
  });
  document.body.append(dialog);
  dialog.showModal();
  (buttons[0] ?? closeBtn).focus({ preventScroll: true });
  return cleanup;
}
