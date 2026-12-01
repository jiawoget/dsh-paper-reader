import type { DocumentInfo } from '../shared/types.js';
import { message, readerLabel as label } from './ui.js';

export type ImportItemOutcome = 'imported' | 'duplicate' | 'failed';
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

const BADGE: Record<ImportItemOutcome, readonly [string, string]> = {
  imported: ['Imported', '已导入'],
  duplicate: ['Skipped (duplicate)', '已跳过（重复）'],
  failed: ['Failed', '失败']
};
export const importStatusBadge = (s: ImportItemOutcome): string => label(BADGE[s][0], BADGE[s][1]);

export const retryDedup = (seen: Set<string>, load: () => Promise<DocumentInfo>) => async () => {
  const doc = await load();
  const dup = seen.has(doc.id);
  seen.add(doc.id);
  return { status: dup ? ('duplicate' as const) : ('imported' as const), doc };
};

export function summarizeImportReceipt(items: readonly BulkImportReceiptItem[]) {
  const out = { imported: 0, duplicate: 0, failed: 0, total: items.length };
  for (const it of items) {
    out[it.status]++;
  }
  return out;
}

export function formatImportReceiptSummary(items: readonly BulkImportReceiptItem[]): string {
  const c = summarizeImportReceipt(items);
  const parts = [
    c.imported ? label(`${c.imported} imported`, `已导入 ${c.imported}`) : '',
    c.duplicate ? label(`${c.duplicate} skipped (duplicate)`, `已跳过（重复） ${c.duplicate}`) : '',
    c.failed ? label(`${c.failed} failed`, `失败 ${c.failed}`) : ''
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : label('0 imported', '已导入 0');
}

export async function retryImportItem(
  items: readonly BulkImportReceiptItem[],
  id: string,
  onUpdate?: () => void
): Promise<{ ok: boolean; doc?: DocumentInfo; handled?: boolean }> {
  const it = items.find(e => e.id === id);
  if (!it || it.status !== 'failed' || it.retrying || !it.retry) {
    return { ok: false };
  }
  it.retrying = true;
  onUpdate?.();
  try {
    const res = await it.retry();
    it.retrying = false;
    if (res.handled) {
      return { ok: true, doc: res.doc, handled: true };
    }
    it.status = res.status;
    it.reason = res.reason;
    if (res.status !== 'failed') {
      it.retry = undefined;
    }
    onUpdate?.();
    return { ok: res.status !== 'failed', doc: res.doc };
  } catch (error) {
    it.status = 'failed';
    it.reason = message(error);
    it.retrying = false;
    onUpdate?.();
    return { ok: false };
  }
}
