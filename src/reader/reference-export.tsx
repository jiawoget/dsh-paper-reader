import type { Signal } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import * as ce from '../shared/citation-export.js';
import type { DocumentInfo, ZoteroItem } from '../shared/types.js';
import * as ui from './ui.js';
import { Tabs } from './ui-kit/tabs.js';

export type MetaDraft = Partial<
  Pick<DocumentInfo, 'paperTitle' | 'authors' | 'authorList' | 'venue' | 'year' | 'doi'>
>;
export type ZoteroWait = { settled: boolean; pending?: Promise<void> };
export type RefZotProps = {
  app: ui.ReaderPort;
  doc: DocumentInfo;
  zotero: Signal<ZoteroItem | null>;
  zotWait: { current: ZoteroWait };
};
type Fmt = 'bibtex' | 'ris';

const L = ui.readerLabel;
const TABS = [
  { key: 'bibtex', label: 'BibTeX' },
  { key: 'ris', label: 'RIS' }
] as const;
const C = {
  btn: 'btn min-w-0 min-h-8 px-2 py-1 text-xs whitespace-normal text-center mobile:min-h-11',
  warn: 'citation-export-warning mt-2 mb-0 text-warn text-xs leading-[1.45]',
  stat: 'citation-export-status mt-2 mb-0 text-xs text-muted leading-[1.45] empty:hidden',
  tog: 'citation-preview-toggle cursor-pointer text-xs font-semibold text-purple list-inside select-none box-border min-h-7 py-1 focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:rounded-sm mobile:min-h-11 mobile:py-3 mobile:px-2',
  tab: 'citation-preview-tab min-h-7 px-3 py-1 border border-line rounded-sm bg-paper text-muted text-xs font-semibold leading-[1.2] cursor-pointer aria-selected:border-purple aria-selected:bg-lavender aria-selected:text-purple mobile:min-w-11 mobile:min-h-11 motion-safe:transition-colors motion-safe:duration-150',
  code: 'citation-preview-code m-0 px-3 py-2 border border-line rounded-sm bg-[var(--code-bg)] text-desk-ink font-mono text-xs leading-[1.45] whitespace-pre-wrap wrap-anywhere max-h-[220px] overflow-auto'
};

function payloadFor(doc: DocumentInfo, draft: MetaDraft | null, zot: ZoteroItem | null, fmt: Fmt) {
  const meta = ce.buildCitationMetadata(draft ? { ...doc, ...draft } : doc, zot);
  const raw = ce.buildCiteKey(meta).toLowerCase();
  const stem = raw.replace(/[^a-z0-9]+/g, '') || 'reference';
  const bib = fmt === 'bibtex';
  return {
    content: bib ? ce.formatBibTeX(meta) : ce.formatRIS(meta),
    filename: `${stem}.${bib ? 'bib' : 'ris'}`,
    incomplete: Boolean(meta.incompleteAuthors)
  };
}

async function deliver(kind: 'c' | 'd', bib: boolean, content: string, filename: string) {
  if (kind === 'd') {
    const mime = `application/${bib ? 'x-bibtex' : 'x-research-info-systems'};charset=utf-8`;
    ui.downloadFile(filename, content, mime);
    return L(`Downloaded ${filename}.`, `已下载 ${filename}。`);
  }
  if (await ui.copyText(content)) {
    return bib
      ? L('BibTeX copied to clipboard.', 'BibTeX 已复制到剪贴板。')
      : L('RIS copied to clipboard.', 'RIS 已复制到剪贴板。');
  }
  return L(
    'Clipboard access was blocked. Use Download instead.',
    '剪贴板权限受限，请改用下载按钮。'
  );
}

export function CitationExportBox(p: RefZotProps & { draft: Signal<MetaDraft | null> }) {
  const { app, doc, draft, zotero, zotWait } = p;
  const [open, setOpen] = useState(false);
  const [fmt, setFmt] = useState<Fmt>('bibtex');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => () => void (alive.current = false), []);
  const payload = payloadFor(doc, draft.value, zotero.value, fmt);
  const onDoc = () => alive.current && app.doc.id === doc.id;

  const act = async (kind: 'c' | 'd', f: Fmt) => {
    const key = `${kind}:${f}`;
    setBusy(key);
    try {
      const { settled, pending } = zotWait.current;
      if (!settled && pending) {
        await Promise.race([pending.catch(() => undefined), new Promise(r => setTimeout(r, 1500))]);
      }
      if (!onDoc()) {
        return;
      }
      const { content, filename } = payloadFor(doc, draft.peek(), zotero.peek(), f);
      const fb = await deliver(kind, f === 'bibtex', content, filename);
      if (onDoc()) {
        setStatus(fb);
        ui.toast(fb);
      }
    } catch (e) {
      ui.toast(ui.message(e));
    } finally {
      setBusy(c => (c === key ? null : c));
    }
  };
  const ab = (k: 'c' | 'd', f: Fmt, txt: string) => {
    const go = () => void act(k, f);
    return (
      <button type="button" class={C.btn} disabled={busy === `${k}:${f}`} onClick={go}>
        {txt}
      </button>
    );
  };
  const heading = L('Export citation', '导出引文');
  const onTog = (e: Event) => setOpen((e.currentTarget as HTMLDetailsElement).open);
  const warn = L(
    'Author list is incomplete (shorthand). Edit metadata to export all authors.',
    '作者列表不完整（含缩写）。请编辑元数据以导出全部作者。'
  );

  return (
    <section class="citation-export p-3 my-3" aria-label={heading}>
      <h3 class="m-0 mb-2 text-desk-ink">{heading}</h3>
      <div class="citation-export-actions grid grid-cols-2 gap-2">
        {ab('c', 'bibtex', L('Copy BibTeX', '复制 BibTeX'))}
        {ab('d', 'bibtex', L('Download .bib', '下载 .bib'))}
        {ab('c', 'ris', L('Copy RIS', '复制 RIS'))}
        {ab('d', 'ris', L('Download .ris', '下载 .ris'))}
      </div>
      <p class={C.warn} role="note" hidden={!payload.incomplete}>
        {warn}
      </p>
      <p class={C.stat} role="status" aria-live="polite">
        {status}
      </p>
      <details class="citation-preview-box mt-2 pt-2 border-t border-line" onToggle={onTog}>
        <summary class={C.tog}>{L('Preview BibTeX / RIS', '预览 BibTeX / RIS')}</summary>
        <div class="citation-preview-body mt-2" hidden={!open}>
          <Tabs
            items={TABS}
            active={fmt}
            onChange={setFmt}
            ariaLabel={L('Citation preview format', '引文预览格式')}
            listClass="citation-preview-tabs flex gap-2 mb-2"
            tabClass={C.tab}
          />
          <pre class={C.code}>
            <code>{open ? payload.content : ''}</code>
          </pre>
        </div>
      </details>
    </section>
  );
}
