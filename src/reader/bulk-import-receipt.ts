import type { DocumentInfo } from '../shared/types.js';
import { button, el, icon, message, readerLabel as label } from './ui.js';

type ImportItemOutcome = 'imported' | 'duplicate' | 'failed';
export interface BulkImportReceiptItem {
  id: string;
  label: string;
  status: ImportItemOutcome;
  reason?: string;
  retrying?: boolean;
  retry?: () => Promise<{
    status: ImportItemOutcome;
    reason?: string;
    doc?: DocumentInfo;
    handled?: boolean;
  }>;
}

const activeReceipts = new WeakMap<HTMLElement, readonly BulkImportReceiptItem[]>();

export function summarizeImportReceipt(items: readonly BulkImportReceiptItem[]) {
  let imported = 0;
  let duplicate = 0;
  let failed = 0;
  for (const item of items) {
    if (item.status === 'imported') {
      imported++;
    } else if (item.status === 'duplicate') {
      duplicate++;
    } else {
      failed++;
    }
  }
  return { imported, duplicate, failed, total: items.length };
}

export async function retryImportItem(
  items: readonly BulkImportReceiptItem[],
  id: string,
  onUpdate?: () => void
): Promise<{ ok: boolean; doc?: DocumentInfo; handled?: boolean }> {
  const item = items.find(entry => entry.id === id);
  if (!item || item.status !== 'failed' || item.retrying || !item.retry) {
    return { ok: false };
  }
  item.retrying = true;
  onUpdate?.();
  try {
    const res = await item.retry();
    if (res.handled) {
      item.retrying = false;
      return { ok: true, doc: res.doc, handled: true };
    }
    item.status = res.status;
    item.reason = res.reason;
    item.retrying = false;
    if (res.status !== 'failed') {
      item.retry = undefined;
    }
    onUpdate?.();
    return { ok: res.status !== 'failed', doc: res.doc };
  } catch (error) {
    item.status = 'failed';
    item.reason = message(error);
    item.retrying = false;
    onUpdate?.();
    return { ok: false };
  }
}

const badgeText = (s: ImportItemOutcome) =>
  s === 'imported'
    ? label('Imported', '已导入')
    : s === 'duplicate'
      ? label('Skipped (duplicate)', '已跳过（重复）')
      : label('Failed', '失败');

function summaryText(items: readonly BulkImportReceiptItem[]): string {
  const { imported, duplicate, failed } = summarizeImportReceipt(items);
  const parts: string[] = [];
  if (imported) {
    parts.push(label(`${imported} imported`, `已导入 ${imported}`));
  }
  if (duplicate) {
    parts.push(label(`${duplicate} skipped (duplicate)`, `已跳过（重复） ${duplicate}`));
  }
  if (failed) {
    parts.push(label(`${failed} failed`, `失败 ${failed}`));
  }
  return parts.length ? parts.join(' · ') : label('0 imported', '已导入 0');
}

export function renderImportReceipt(
  container: HTMLElement,
  items: readonly BulkImportReceiptItem[],
  opts?: {
    onDismiss?: () => void;
    onRetrySuccess?: (doc?: DocumentInfo) => void;
    isActive?: () => boolean;
  }
): void {
  if (!items.length) {
    activeReceipts.delete(container);
    container.replaceChildren();
    container.hidden = true;
    return;
  }
  activeReceipts.set(container, items);
  const isCurrent = () =>
    activeReceipts.get(container) === items &&
    container.isConnected &&
    !container.hidden &&
    opts?.isActive?.() !== false;
  container.hidden = false;
  container.setAttribute('role', 'region');
  container.ariaLabel = label('Import summary', '导入结果');
  const head = el('div', 'library-import-head');
  const summary = el('span', 'library-import-summary', summaryText(items));
  summary.setAttribute('role', 'status');
  summary.setAttribute('aria-live', 'polite');
  const close = button(
    '',
    () => {
      activeReceipts.delete(container);
      container.replaceChildren();
      container.hidden = true;
      opts?.onDismiss?.();
    },
    'icon-btn library-import-close'
  );
  close.ariaLabel = close.title = label('Dismiss import summary', '关闭导入结果');
  close.append(icon('close', 14));
  head.append(summary, close);
  const list = el('ul', 'library-import-list');
  for (const item of items) {
    const row = el('li', 'library-import-row');
    const meta = el('div', 'library-import-meta');
    const name = el('span', 'library-import-name', item.label);
    row.dataset.importStatus = item.status;
    row.dataset.importId = item.id;
    name.dir = 'auto';
    meta.append(name);
    if (item.reason) {
      meta.append(el('span', 'library-import-reason', item.reason));
    }
    const right = el('div', 'library-import-right');
    right.append(el('span', 'library-import-badge', badgeText(item.status)));
    if (item.status === 'failed' && item.retry) {
      const retryBtn = button(
        item.retrying ? label('Retrying…', '重试中…') : label('Retry', '重试'),
        async () => {
          const res = await retryImportItem(items, item.id, () => {
            if (isCurrent()) {
              renderImportReceipt(container, items, opts);
            }
          });
          if (res.ok && !res.handled && isCurrent()) {
            opts?.onRetrySuccess?.(res.doc);
          }
        },
        'btn library-import-retry'
      );
      retryBtn.disabled = Boolean(item.retrying);
      right.append(retryBtn);
    }
    row.append(meta, right);
    list.append(row);
  }
  container.replaceChildren(head, list);
}
