import type { CaptureReceipt } from '../shared/types.js';
import {
  artifactKindLabel,
  askWorker,
  errorText,
  extChinese,
  extLabel as label,
  getOrigin,
  localOrigin,
  receiptActionLabel,
  receiptStatusLabel,
  type TabCommand,
  type TabReply
} from './protocol.js';

const toggle = document.querySelector<HTMLButtonElement>('#toggle')!;
const read = document.querySelector<HTMLButtonElement>('#read')!;
const save = document.querySelector<HTMLButtonElement>('#save')!;
const message = document.querySelector<HTMLParagraphElement>('#message')!;
const originInput = document.querySelector<HTMLInputElement>('#origin')!;
const receiptBox = document.querySelector<HTMLElement>('#receipt')!;
const receiptAction = document.querySelector<HTMLButtonElement>('#receipt-action')!;
let enabled = false;
let busy = false;
let lastReceipt: CaptureReceipt | undefined;
if (extChinese()) {
  document.documentElement.lang = 'zh-CN';
  read.textContent = '在阅读器中打开';
  save.textContent = '静默保存到文库';
  toggle.textContent = '启用划词';
  message.textContent = '选中原文中的词句，可以翻译、提问或记笔记。';
  const launch = document.querySelector<HTMLButtonElement>('#launch')!;
  launch.textContent = '打开 DSH ↗';
  launch.title = '打开本机 DSH';
  document.querySelector('summary')!.textContent = '连接设置';
  document.querySelector('label[for="origin"]')!.textContent = '本机 DSH 地址';
  document.querySelector('button[type="submit"]')!.textContent = '保存地址';
}

const tell = (text: string, failed = false, hidden = false): void => {
  message.textContent = text;
  message.classList.toggle('error', failed);
  message.hidden = hidden;
};
function setBusy(next: boolean, mode?: 'saving' | 'opening'): void {
  busy = next;
  toggle.disabled = read.disabled = save.disabled = next;
  receiptAction.disabled =
    next || !lastReceipt || (lastReceipt.status !== 'retryable_error' && !lastReceipt.docId);
  if (lastReceipt) {
    receiptAction.textContent = receiptActionLabel(lastReceipt, label, next ? mode : false);
  }
}
function renderReceipt(receipt?: CaptureReceipt): void {
  lastReceipt = receipt;
  receiptBox.hidden = !receipt;
  if (!receipt) {
    return;
  }
  const failed = receipt.status === 'retryable_error';
  const errEl = document.querySelector<HTMLElement>('#receipt-error')!;
  receiptBox.dataset.status = receipt.status;
  receiptBox.setAttribute('role', failed ? 'alert' : 'status');
  document.querySelector('#receipt-status')!.textContent = receiptStatusLabel(receipt, label);
  document.querySelector('#receipt-kind')!.textContent = artifactKindLabel(
    receipt.artifactKind,
    label
  );
  document.querySelector('#receipt-title')!.textContent = receipt.title;
  errEl.hidden = !failed || !receipt.error;
  errEl.textContent = failed ? (receipt.error ?? '') : '';
  receiptAction.textContent = receiptActionLabel(receipt, label);
  receiptAction.disabled = busy || (!failed && !receipt.docId);
  message.hidden = true;
}
async function activeTab(): Promise<{ id: number; url?: string }> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) {
    throw new Error(label('Could not find the active tab.', '找不到当前活动标签页。'));
  }
  return { id: tab.id, url: tab.url };
}
async function command(command: TabCommand): Promise<void> {
  if (busy) {
    return;
  }
  setBusy(true, command === 'save' ? 'saving' : undefined);
  try {
    const { id: tabId, url: tabUrl } = await activeTab();
    if (command === 'capture') {
      tell(label('Capturing the article…', '正在读取文章…'));
    } else if (command === 'save') {
      tell(label('Saving to library…', '正在保存到文库…'));
    }
    const reply = await askWorker<TabReply>({ type: 'tab', tabId, command, tabUrl });
    enabled = reply.enabled;
    toggle.textContent = enabled
      ? label('Disable selection cards', '关闭划词')
      : label('Enable selection cards', '启用划词');
    toggle.setAttribute('aria-pressed', String(enabled));
    if (command === 'enable') {
      window.close();
    } else if (command === 'capture') {
      tell(label('Opened the article in Paper Reader.', '文章已在阅读器中打开。'));
      window.close();
    } else if (command === 'save') {
      const r = reply.receipt;
      if (r?.status === 'retryable_error') {
        tell(r.error || receiptStatusLabel(r, label), true, true);
      } else {
        tell(
          r?.status === 'duplicate'
            ? label('Already in library.', '文库中已有此文。')
            : label('Saved to library.', '已保存到文库。'),
          false,
          Boolean(r)
        );
      }
    } else if (command === 'disable') {
      tell(label('Selection cards are off for this page.', '此页划词已关闭。'));
    } else if (!reply.receipt) {
      const badge = await chrome.action.getBadgeText({ tabId });
      if (badge === '!') {
        tell(await chrome.action.getTitle({ tabId }), true);
      } else if (badge === '✓') {
        tell(label('Saved to library.', '已保存到文库。'));
      } else if (enabled) {
        tell(
          label(
            'Selection cards are on. Select a word or sentence on this page.',
            '划词已开启。可在原文中选中词句。'
          )
        );
      }
    }
    if (reply.receipt) {
      renderReceipt(reply.receipt);
    }
  } catch (error) {
    tell(errorText(error), true);
  } finally {
    setBusy(false);
  }
}

toggle.onclick = () => void command(enabled ? 'disable' : 'enable');
read.onclick = () => void command('capture');
save.onclick = () => void command('save');
receiptAction.onclick = async () => {
  if (busy || !lastReceipt) {
    return;
  }
  if (lastReceipt.status === 'retryable_error') {
    void command('save');
    return;
  }
  if (!lastReceipt.docId) {
    return;
  }
  setBusy(true, 'opening');
  try {
    await askWorker({
      type: 'reader',
      doc: lastReceipt.docId,
      anchor: lastReceipt.anchor ?? '',
      page: lastReceipt.page ?? null
    });
    window.close();
  } catch (error) {
    tell(errorText(error), true);
  } finally {
    setBusy(false);
  }
};
document.querySelector<HTMLButtonElement>('#launch')!.onclick = async () => {
  try {
    await chrome.tabs.create({ url: await getOrigin() });
  } catch (error) {
    tell(errorText(error), true);
  }
};
document.querySelector('form')!.onsubmit = async event => {
  event.preventDefault();
  try {
    const origin = localOrigin(originInput.value);
    await chrome.storage.local.set({ serviceOrigin: origin });
    originInput.value = origin;
    tell(label('Your local DSH address was saved.', '本机 DSH 地址已保存。'));
  } catch (error) {
    tell(errorText(error), true);
  }
};
void getOrigin().then(
  origin => {
    originInput.value = origin;
  },
  error => tell(errorText(error), true)
);
void command('status');
