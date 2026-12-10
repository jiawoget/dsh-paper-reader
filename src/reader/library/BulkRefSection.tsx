import { useRef, useState } from 'preact/hooks';
import type { BulkRefFormat } from '../../shared/citation-bulk.js';
import * as rcpt from '../bulk-import-receipt.js';
import { api, downloadFile, GLYPH_PATHS, message, readerLabel as t, toast } from '../ui.js';
import { importRefreshedHtml } from '../pdf-import.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { Btn } from './DocumentRow.js';
import { MOB_BTN as M, useBusyAction } from './library-format.js';

const EXT: Record<string, BulkRefFormat> = { bib: 'bibtex', ris: 'ris', csv: 'csv' };
const FMTS = [
  ['bibtex', 'BibTeX', 'application/x-bibtex;charset=utf-8'],
  ['ris', 'RIS', 'application/x-research-info-systems;charset=utf-8'],
  ['csv', 'CSV', 'text/csv;charset=utf-8']
] as const;
const TONE: Record<rcpt.ImportItemOutcome, string> = {
  imported: 'text-success',
  duplicate: 'text-muted',
  failed: 'text-danger'
};
const ACCEPT = '.bib,.ris,.csv,text/csv,application/x-bibtex,application/x-research-info-systems';
const C = {
  rcpt: 'library-import-receipt grid gap-2 py-3 border-0 border-b border-line',
  close: `icon-btn library-import-close min-w-7 min-h-7 ${M} text-muted`,
  list: 'm-0 p-0 list-none max-h-[min(192px,32dvh)] overflow-y-auto overscroll-contain [scrollbar-width:thin]',
  row: 'library-import-row flex items-center justify-between gap-3 max-[520px]:flex-wrap max-[520px]:gap-2 py-2 border-0 border-t first:border-t-0 border-line',
  retry: `btn library-import-retry min-h-7 ${M} py-1 px-3 text-xs`,
  disc: 'group library-bulk-disclosure mt-2 pt-2 border-0 border-t border-line',
  sum: `library-bulk-summary inline-flex items-center gap-2 min-h-8 ${M} py-1 px-2 max-[520px]:py-2 max-[520px]:px-3 rounded-sm text-muted text-[13px] font-medium cursor-pointer list-none select-none hover:text-desk-ink hover:bg-surface-sunken focus-visible:text-desk-ink focus-visible:bg-surface-sunken group-open:text-desk-ink motion-safe:transition-colors motion-safe:duration-150 [&::-webkit-details-marker]:hidden`,
  chev: 'group-open:rotate-180 motion-safe:transition-transform motion-safe:duration-150',
  bar: 'library-bulk-bar flex items-center justify-between flex-wrap gap-2 pt-2 max-[520px]:flex-col max-[520px]:items-stretch',
  exp: 'library-bulk-export flex items-center flex-wrap gap-2',
  btn: `btn ${M}`
};

async function exportRefs(fmt: BulkRefFormat, lbl: string, mime: string, docIds?: string[]) {
  const res = await api('library.exportRefs', docIds ? { format: fmt, docIds } : { format: fmt });
  if (!res.count) {
    toast(
      docIds
        ? t('No matching selected items to export.', '所选文献已不存在，无可导出条目。')
        : t('No items to export.', '暂无可导出的文献。')
    );
    return;
  }
  downloadFile(res.filename, res.content, mime);
  const w = res.incompleteAuthorIds?.length;
  const suf = w ? t(` (${w} with incomplete authors)`, `（其中 ${w} 篇作者不完整）`) : '';
  const unit = res.count === 1 ? 'item' : 'items';
  toast(
    t(
      `Exported ${res.count} ${docIds ? 'selected ' : ''}${unit} as ${lbl}${suf}.`,
      `已导出${docIds ? '所选 ' : ''}${res.count} 篇文献为 ${lbl}${suf}。`
    )
  );
}

async function importRefs(text: string, format: BulkRefFormat | 'auto') {
  const r = await api('library.importRefs', { text, format });
  const parts = [
    r.created || (!r.existing && r.skipped)
      ? t(`Imported ${r.created} paper${r.created === 1 ? '' : 's'}`, `已导入 ${r.created} 篇文献`)
      : '',
    r.existing ? t(`${r.existing} already in library`, `${r.existing} 篇已在资料库中`) : '',
    r.skipped ? t(`${r.skipped} failed`, `${r.skipped} 篇失败`) : ''
  ].filter(Boolean);
  const notice = parts.length
    ? parts.join(t(', ', '，')) + t('.', '。')
    : t('No valid references found in this file.', '该文件中未找到有效引文条目。');
  const seen = new Set(r.docs.map(d => d.id));
  const items: rcpt.BulkImportReceiptItem[] = r.items.map((it, idx) => ({
    id: `ref-${idx}`,
    label: it.label,
    status: it.status,
    reason: it.reason,
    ...(it.status === 'failed' && it.entry
      ? {
          retry: rcpt.retryDedup(seen, async () => {
            const { doc } = await api('library.createAbstract', it.entry!);
            if (it.entry!.tags?.length) {
              await api('library.triage', { docId: doc.id, addTags: it.entry!.tags }).catch(
                () => {}
              );
            }
            return doc;
          })
        }
      : {})
  }));
  return { notice, items };
}

export function ImportReceipt(p: {
  items: readonly rcpt.BulkImportReceiptItem[] | null;
  rev: number;
  onRetry: (id: string) => void;
  onDismiss: () => void;
}) {
  void p.rev;
  if (!p.items?.length) {
    return null;
  }
  return (
    <section class={C.rcpt} role="region" aria-label={t('Import summary', '导入结果')}>
      <div class="flex items-center justify-between gap-2">
        <span
          class="text-[13px] font-semibold text-desk-ink tabular-nums"
          role="status"
          aria-live="polite"
        >
          {rcpt.formatImportReceiptSummary(p.items)}
        </span>
        <Btn
          cls={C.close}
          icon={GLYPH_PATHS.close}
          lbl={t('Dismiss import summary', '关闭导入结果')}
          on={p.onDismiss}
        />
      </div>
      <ul class={C.list}>
        {p.items.map(it => (
          <li key={it.id} class={C.row} data-import-status={it.status} data-import-id={it.id}>
            <div class="grid gap-1 min-w-0 flex-1">
              <span class="text-[13px] font-medium text-desk-ink break-words" dir="auto">
                {it.label}
              </span>
              {it.reason && (
                <span class="text-xs leading-[1.45] text-danger break-words">{it.reason}</span>
              )}
            </div>
            <div class="flex items-center gap-2 flex-none">
              <span class={`text-xs font-semibold whitespace-nowrap ${TONE[it.status]}`}>
                {rcpt.importStatusBadge(it.status)}
              </span>
              {it.status === 'failed' && it.retry && (
                <Btn cls={C.retry} off={Boolean(it.retrying)} on={() => p.onRetry(it.id)}>
                  {it.retrying ? t('Retrying…', '重试中…') : t('Retry', '重试')}
                </Btn>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function BulkRefDisclosure(p: {
  onCopy: (doc: Awaited<ReturnType<typeof importRefreshedHtml>>) => Promise<void>;
  scopedIds: readonly string[];
  isActive: () => boolean;
  onBatch: (items: rcpt.BulkImportReceiptItem[], refresh: boolean) => void;
}) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const copyPicker = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const { busyKey, run } = useBusyAction();
  const n = p.scopedIds.length;
  const scoped = n > 0 ? [...p.scopedIds] : undefined;

  const apply = async (text: string, fmt: BulkRefFormat | 'auto') => {
    const out = await importRefs(text, fmt);
    if (p.isActive()) {
      toast(out.notice);
      p.onBatch(out.items, true);
    }
  };
  const onPick = async () => {
    const picked = fileRef.current?.files?.[0];
    if (!picked) {
      return;
    }
    setImporting(true);
    let text = '';
    const ext = picked.name.includes('.')
      ? (picked.name.split('.').pop()?.toLowerCase() ?? '')
      : '';
    const fmt = EXT[ext] ?? 'auto';
    try {
      text = await picked.text();
      await apply(text, fmt);
    } catch (error) {
      if (p.isActive()) {
        const reason = message(error);
        toast(reason);
        const retry = async () => {
          text = text || (await picked.text());
          await apply(text, fmt);
          return { status: 'imported' as const, handled: true };
        };
        p.onBatch([{ id: 'ref-file', label: picked.name, status: 'failed', reason, retry }], false);
      }
    } finally {
      if (p.isActive()) {
        setImporting(false);
      }
      if (fileRef.current) {
        fileRef.current.value = '';
      }
    }
  };

  const sumLbl = n
    ? t(`Import & Export · Selected (${n})`, `导入与导出 · 已选 (${n})`)
    : t('Import & Export', '导入与导出');
  const expLbl = n ? t(`Export selected (${n})`, `导出所选 (${n})`) : t('Export all', '导出全库');
  return (
    <details class={C.disc}>
      <summary class={C.sum}>
        <SvgIcon d={GLYPH_PATHS.down} size={14} cls={C.chev} />
        <span>{sumLbl}</span>
      </summary>
      <div class={C.bar}>
        <Btn
          cls={C.btn}
          icon={GLYPH_PATHS.import}
          off={importing}
          on={() => copyPicker.current?.click()}
        >
          {t('Open refreshed HTML copy', '打开重新解析的 HTML 副本')}
        </Btn>
        <input
          type="file"
          accept=".html,.htm"
          hidden
          ref={copyPicker}
          onChange={async event => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            input.value = '';
            if (!file) {
              return;
            }
            setImporting(true);
            try {
              const doc = await importRefreshedHtml(file);
              if (p.isActive()) {
                await p.onCopy(doc);
              }
            } catch (error) {
              if (p.isActive()) {
                toast(message(error));
              }
            } finally {
              if (p.isActive()) {
                setImporting(false);
              }
            }
          }}
        />

        <Btn
          cls={C.btn}
          icon={GLYPH_PATHS.import}
          off={importing}
          on={() => fileRef.current?.click()}
        >
          {t('Import .bib / .ris / .csv', '导入 .bib / .ris / .csv')}
        </Btn>
        <input ref={fileRef} type="file" accept={ACCEPT} hidden onChange={() => void onPick()} />
        <div class={C.exp} data-scope={n ? 'selected' : 'all'}>
          <span
            class={`library-bulk-label text-xs font-semibold ${n ? 'text-purple' : 'text-muted'}`}
          >
            {expLbl}
          </span>
          {FMTS.map(([fmt, lbl, mime]) => {
            const tip = n
              ? t(
                  `Export ${n} selected ${n === 1 ? 'item' : 'items'} as ${lbl}`,
                  `导出所选 ${n} 篇文献为 ${lbl}`
                )
              : t(`Export all as ${lbl}`, `导出全库为 ${lbl}`);
            return (
              <button
                key={fmt}
                type="button"
                class={C.btn}
                data-format={fmt}
                aria-label={tip}
                title={tip}
                disabled={busyKey === fmt}
                onClick={() => run(fmt, () => exportRefs(fmt, lbl, mime, scoped))}
              >
                {lbl}
              </button>
            );
          })}
        </div>
      </div>
    </details>
  );
}
