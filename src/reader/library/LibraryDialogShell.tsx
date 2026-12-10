import { useEffect, useRef, useState } from 'preact/hooks';
import type { OpenDocument } from '../../shared/types.js';
import { retryDedup, retryImportItem, type BulkImportReceiptItem } from '../bulk-import-receipt.js';
import {
  bindPdfDropTarget,
  IMPORT_FILE_ACCEPT,
  importPdfFiles,
  importSingleFile
} from '../pdf-import.js';
import { RESEARCH_ICON_PATHS } from '../research/icons.js';
import { researchText } from '../research/labels.js';
import { settingsDialog } from '../settings-dialog.js';
import { api, GLYPH_PATHS, message, readerLabel as t, toast, type ReaderPort } from '../ui.js';
import { closeDialog } from '../ui-kit/dialog.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { Tabs, type TabItem } from '../ui-kit/tabs.js';
import { BulkRefDisclosure, ImportReceipt } from './BulkRefSection.js';
import { mountDeviceLibrary } from './DeviceLibraryPanel.js';
import { LIB_STATUS } from './library-format.js';
import { UrlIntakeForm } from './UrlIntakeForm.js';
import { ZoteroBrowser } from './ZoteroBrowser.js';
import type { ZoteroBrowsePosition } from './zotero-controller.js';

export type LibrarySource = 'zotero' | 'device';
const C = {
  root: 'reader-library flex-1 min-h-0 flex flex-col overflow-hidden text-sm [&>:not(.library-holder)]:flex-none',
  bar: 'library-toolbar flex items-center justify-between flex-wrap gap-x-[18px] gap-y-1.5 max-[520px]:flex-col max-[520px]:items-stretch max-[520px]:gap-1',
  tabs: 'library-tabs flex items-center gap-4 self-stretch max-[520px]:border-0 max-[520px]:border-b max-[520px]:border-line',
  imp: 'library-imports flex items-center flex-wrap gap-2 mt-0.5 mb-2 max-[520px]:my-1 max-[520px]:gap-1 [.reader-library:has(.library-bulk-actions:not([hidden]))_&]:max-[520px]:hidden',
  tab: "library-tab relative min-h-10 mobile:min-h-11 px-0 pt-1.5 pb-2.5 text-sm font-[550] aria-selected:font-[650] motion-safe:transition-colors motion-safe:duration-150 aria-selected:after:content-[''] aria-selected:after:absolute aria-selected:after:inset-x-0 aria-selected:after:-bottom-px aria-selected:after:h-0.5 aria-selected:after:bg-current",
  hold: 'library-holder flex-1 min-h-0 flex flex-col overflow-hidden',
  src: 'library-source flex-1 min-h-0 flex flex-col overflow-hidden pt-4 max-[520px]:pt-2 min-w-0 has-[>.library-results:empty]:min-h-[180px] [&>:not(.library-results,.library-scroll,.library-trash-view)]:flex-none'
};

async function importLocalFiles(
  files: readonly File[],
  app: ReaderPort,
  onProg: (s: string) => void
) {
  try {
    if (files.length === 1) {
      return { close: await app.importFiles(files, onProg) };
    }
    const existing = new Set(
      (await api('library.list', {}).catch(() => ({ docs: [] }))).docs.map(d => d.id)
    );
    const res = await importPdfFiles(files, onProg, existing);
    const seen = new Set([...existing, ...res.imported.map(d => d.id)]);
    const items: BulkImportReceiptItem[] = res.items.map((it, idx) => ({
      id: `file-${idx}`,
      label: it.file.name,
      status: it.status,
      reason: it.reason,
      ...(it.status === 'failed'
        ? { retry: retryDedup(seen, () => importSingleFile(it.file)) }
        : {})
    }));
    return { summary: res.summary, items, refresh: res.imported.length > 0 };
  } catch (error) {
    const reason = message(error);
    const retry = async () => ({
      status: 'imported' as const,
      doc: await importSingleFile(files[0])
    });
    const items =
      files.length === 1
        ? [{ id: 'file-0', label: files[0].name, status: 'failed' as const, reason, retry }]
        : undefined;
    return { summary: reason, items };
  }
}

export function LibraryDialogShell(p: {
  app: ReaderPort;
  initialSource: LibrarySource;
  position: ZoteroBrowsePosition;
  onSourceChange: (source: LibrarySource) => void;
  onReopenZotero: () => void;
}) {
  const rootRef = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const mounted = useRef(true);
  const rcptRef = useRef<BulkImportReceiptItem[] | null>(null);
  const filesRef = useRef<(files: readonly File[]) => Promise<void>>(async () => undefined);

  const [source, setSource] = useState<LibrarySource>(p.initialSource);
  const [epoch, setEpoch] = useState(0);
  const [urlOpen, setUrlOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState('');
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [rcpt, setRcpt] = useState<{ items: BulkImportReceiptItem[]; rev: number } | null>(null);

  const isActive = () => mounted.current && Boolean(rootRef.current?.closest('dialog[open]'));
  const close = () => {
    if (isActive()) {
      closeDialog();
    }
  };
  const changeSource = (next: LibrarySource) => {
    if (next === source) {
      return;
    }
    p.onSourceChange(next);
    setSource(next);
    setSelectedDocIds([]);
  };
  const refreshDevice = () => {
    p.onSourceChange('device');
    setSource('device');
    setSelectedDocIds([]);
    setEpoch(n => n + 1);
  };
  const showBatch = (items: BulkImportReceiptItem[], refresh = false) => {
    rcptRef.current = items.length ? items : null;
    setRcpt(items.length ? { items, rev: 0 } : null);
    if (refresh && isActive()) {
      refreshDevice();
    }
  };
  const read = async (opened: OpenDocument) => {
    if (isActive()) {
      await p.app.openDocument(opened);
      close();
    }
  };
  const onRetry = async (id: string) => {
    const items = rcptRef.current;
    if (!items) {
      return;
    }
    const isCur = () => rcptRef.current === items && isActive();
    const res = await retryImportItem(items, id, () => {
      if (isCur()) {
        setRcpt(prev => (prev ? { items: prev.items, rev: prev.rev + 1 } : null));
      }
    });
    if (res.ok && !res.handled && isCur()) {
      refreshDevice();
    }
  };

  filesRef.current = async (files: readonly File[]) => {
    if (!files.length) {
      return;
    }
    setImporting(true);
    try {
      const res = await importLocalFiles(files, p.app, s => {
        if (isActive()) {
          setImportStatus(s);
        }
      });
      if (!isActive()) {
        return;
      }
      if (res.close) {
        close();
      }
      if (res.summary) {
        toast(res.summary);
      }
      if (res.items) {
        showBatch(res.items, res.refresh);
      }
    } finally {
      if (mounted.current) {
        setImporting(false);
        setImportStatus('');
      }
      if (fileRef.current) {
        fileRef.current.value = '';
      }
    }
  };

  useEffect(() => {
    mounted.current = true;
    const ac = new AbortController();
    if (rootRef.current) {
      bindPdfDropTarget(rootRef.current, f => void filesRef.current(f), { signal: ac.signal });
    }
    return () => {
      mounted.current = false;
      ac.abort();
    };
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    if (source !== 'device' || !panel) {
      return;
    }
    panel.replaceChildren();
    const cleanup = mountDeviceLibrary(
      p.app,
      panel,
      doc => read({ doc }),
      close,
      setSelectedDocIds
    );
    return () => {
      cleanup();
      panel.replaceChildren();
    };
  }, [source, epoch]);

  const tabItems: readonly TabItem<LibrarySource>[] = [
    { key: 'zotero', id: 'library-tab-zotero', label: 'Zotero', controls: 'library-source' },
    {
      key: 'device',
      id: 'library-tab-device',
      label: t('On this device', '本机文档'),
      controls: 'library-source'
    }
  ];
  const onWs = () => {
    close();
    p.app.openResearchWorkspace?.();
  };

  return (
    <section ref={rootRef} class={C.root}>
      <div class={C.bar}>
        <Tabs
          items={tabItems}
          active={source}
          onChange={changeSource}
          ariaLabel={t('Library source', '资料库来源')}
          listClass={C.tabs}
          tabClass={C.tab}
          autoFocusActive
        />
        <div class={C.imp}>
          <button type="button" class="btn library-workspace-btn" onClick={onWs}>
            <SvgIcon d={RESEARCH_ICON_PATHS.research} size={18} />
            {researchText.workspace()}
          </button>
          <button
            type="button"
            class="btn"
            aria-controls="library-url-form"
            aria-expanded={urlOpen ? 'true' : 'false'}
            onClick={() => setUrlOpen(v => !v)}
          >
            <SvgIcon d={GLYPH_PATHS.globe} size={14} />
            {t('Open web page', '打开网页')}
          </button>
          <button
            type="button"
            class="btn"
            title={researchText.openFileHint()}
            disabled={importing}
            onClick={() => fileRef.current?.click()}
          >
            <SvgIcon d={GLYPH_PATHS.note} size={14} />
            {researchText.openFile()}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={IMPORT_FILE_ACCEPT}
            multiple
            hidden
            onChange={() => void filesRef.current(Array.from(fileRef.current?.files ?? []))}
          />
        </div>
      </div>
      <p class={LIB_STATUS} role="status">
        {importStatus}
      </p>
      <ImportReceipt
        items={rcpt?.items ?? null}
        rev={rcpt?.rev ?? 0}
        onRetry={id => void onRetry(id)}
        onDismiss={() => showBatch([])}
      />
      <UrlIntakeForm
        open={urlOpen}
        defaultArxivFormat={p.app.state.settings.arxivFormat ?? 'html'}
        isActive={isActive}
        onOpenDoc={read}
      />
      <div class={C.hold}>
        <section
          key={`${source}-${epoch}`}
          ref={source === 'device' ? panelRef : undefined}
          id="library-source"
          class={C.src}
          role="tabpanel"
          aria-labelledby={`library-tab-${source}`}
        >
          {source === 'zotero' && (
            <ZoteroBrowser
              position={p.position}
              onRead={read}
              onSettings={() => settingsDialog(p.app, 'zotero', p.onReopenZotero)}
              onConnected={() => localStorage.setItem('reader.zotero-connected', '1')}
              onOpenLocal={() => changeSource('device')}
            />
          )}
        </section>
      </div>
      <BulkRefDisclosure
        onCopy={doc => read({ doc })}
        scopedIds={source === 'device' ? selectedDocIds : []}
        isActive={isActive}
        onBatch={showBatch}
      />
    </section>
  );
}
