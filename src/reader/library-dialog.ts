import { classifyAcademicInput, parseAcademicInput } from '../shared/academic-intake.js';
import type { BulkRefFormat } from '../shared/citation-bulk.js';
import type { OpenDocument } from '../shared/types.js';
import { openStaxLocation } from '../shared/openstax.js';
import { renderImportReceipt, type BulkImportReceiptItem } from './bulk-import-receipt.js';
import { formatIntakeToast, intakeKindLabel, intakePreviewText } from './first-run.js';
import { renderDeviceLibrary } from './library-triage.js';
import {
  bindPdfDropTarget,
  IMPORT_FILE_ACCEPT,
  importPdfFiles,
  importSingleFile
} from './pdf-import.js';
import { researchIcon } from './research/icons.js';
import { researchText } from './research/labels.js';
import { createArxivFormatToggle } from './research/paper-intake.js';
import { settingsDialog } from './settings-dialog.js';
import {
  api,
  bindTablist,
  button,
  byId,
  downloadFile,
  el,
  icon,
  message,
  modal,
  readerLabel as t,
  safeWeb,
  toast,
  webPageError,
  type ReaderPort
} from './ui.js';
import { browseZotero, type ZoteroBrowsePosition } from './zotero-browser.js';

let lastSource: 'zotero' | 'device' | undefined;
let connection = '';
let position: ZoteroBrowsePosition = { query: '', collection: '' };

function webLink(url: string, name: string): HTMLAnchorElement {
  const link = el('a', 'external', name);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

export async function libraryDialog(
  app: ReaderPort,
  initialSource?: 'zotero' | 'device'
): Promise<void> {
  const settings = app.state.settings;
  const current = [settings.zoteroMode, settings.zoteroLibraryType, settings.zoteroLibraryId].join(
    '/'
  );
  if (current !== connection) {
    position = { query: '', collection: '' };
    lastSource = undefined;
    connection = current;
  }
  const zoteroReady =
    Boolean(settings.zoteroLibraryId) || localStorage.getItem('reader.zotero-connected') === '1';
  const startSource: 'zotero' | 'device' =
    initialSource ?? lastSource ?? (zoteroReady ? 'zotero' : 'device');
  const dialog = byId<HTMLDialogElement>('dialog');
  const body = modal(t('Library', '资料库'));
  const root = el('section', 'reader-library');
  body.append(root);
  const active = () => Boolean(root.closest('dialog[open]'));
  async function read(opened: OpenDocument) {
    if (!active()) {
      return;
    }
    await app.openDocument(opened);
    if (active()) {
      dialog.close();
    }
  }
  const file = el('input');
  file.type = 'file';
  file.accept = IMPORT_FILE_ACCEPT;
  file.multiple = true;
  file.hidden = true;
  const pdf = button(researchText.openFile(), () => file.click(), 'btn', 'note');
  const importStatus = el('p', 'library-status');
  pdf.title = researchText.openFileHint();
  importStatus.setAttribute('role', 'status');
  const importReceipt = el('section', 'library-import-receipt');
  importReceipt.hidden = true;
  const refreshDevice = () => {
    if (!active()) {
      return;
    }
    shownSource = undefined;
    selectSource('device');
  };
  const showReceipt = (items: BulkImportReceiptItem[]) =>
    renderImportReceipt(importReceipt, items, { onRetrySuccess: refreshDevice, isActive: active });
  async function handlePdfFiles(files: readonly File[]) {
    if (!files.length) {
      return;
    }
    pdf.disabled = true;
    try {
      if (files.length === 1) {
        if (
          (await app.importFiles(files, text => {
            if (active()) {
              importStatus.textContent = text;
            }
          })) &&
          active()
        ) {
          dialog.close();
        }
        return;
      }
      const existing = new Set(
        (await api('library.list', {}).catch(() => ({ docs: [] }))).docs.map(d => d.id)
      );
      const res = await importPdfFiles(
        files,
        text => {
          if (active()) {
            importStatus.textContent = text;
          }
        },
        existing
      );
      if (!active()) {
        return;
      }
      if (res.summary) {
        toast(res.summary);
      }
      const seen = new Set([...existing, ...res.imported.map(d => d.id)]);
      showReceipt(
        res.items.map((item, idx) => ({
          id: `file-${idx}`,
          label: item.file.name,
          status: item.status,
          reason: item.reason,
          ...(item.status === 'failed'
            ? {
                retry: async () => {
                  const doc = await importSingleFile(item.file);
                  const dup = seen.has(doc.id);
                  seen.add(doc.id);
                  return { status: dup ? 'duplicate' : 'imported', doc };
                }
              }
            : {})
        }))
      );
      if (res.imported.length) {
        refreshDevice();
      }
    } catch (error) {
      if (!active()) {
        return;
      }
      const reason = message(error);
      toast(reason);
      if (files.length === 1) {
        showReceipt([
          {
            id: 'file-0',
            label: files[0].name,
            status: 'failed',
            reason,
            retry: async () => ({ status: 'imported', doc: await importSingleFile(files[0]) })
          }
        ]);
      }
    } finally {
      pdf.disabled = false;
      importStatus.textContent = '';
      file.value = '';
    }
  }
  file.addEventListener('change', () => {
    void handlePdfFiles(Array.from(file.files ?? []));
  });
  const dropController = new AbortController();
  let cleanupPanel: (() => void) | undefined;
  dialog.addEventListener(
    'close',
    () => {
      dropController.abort();
      cleanupPanel?.();
      cleanupPanel = undefined;
    },
    { once: true }
  );
  bindPdfDropTarget(
    root,
    files => {
      void handlePdfFiles(files);
    },
    { signal: dropController.signal }
  );
  const imports = el('div', 'library-imports');
  const form = el('form', 'library-url');
  form.id = 'library-url-form';
  form.hidden = true;
  form.noValidate = true;
  const address = el('input', 'search');
  const field = el('label');
  address.id = 'library-url';
  address.type = 'text';
  address.inputMode = 'url';
  address.spellcheck = false;
  address.autocomplete = 'off';
  address.required = true;
  address.placeholder = t(
    'https://…, 2309.06180, or 10.1145/…',
    'https://…、arXiv 编号（2309.06180）或 DOI（10.1145/…）'
  );
  field.htmlFor = address.id;
  field.textContent = t('Web address', '网页地址');
  const submit = el('button', 'btn primary', t('Read article', '阅读文章'));
  submit.type = 'submit';
  const urlRow = el('div', 'library-url-row');
  urlRow.append(address, submit);
  let arxivManual = false;
  const intakeRow = el('div', 'library-intake-preview');
  intakeRow.hidden = true;
  const intakeKindChip = el('span', 'intake-kind-chip');
  const intakeCarrierHint = el('span', 'intake-carrier-hint');
  intakeRow.append(intakeKindChip, intakeCarrierHint);
  const arxivFmtRow = el('div', 'library-arxiv-fmt');
  arxivFmtRow.hidden = true;
  const arxivFmtToggle = createArxivFormatToggle(app.state.settings.arxivFormat ?? 'html', () => {
    arxivManual = true;
    syncArxivRow();
  });
  arxivFmtRow.append(
    el('span', 'library-arxiv-lbl', researchText.arxivFormat()),
    arxivFmtToggle.root
  );
  const urlStatus = el('div', 'library-status');
  urlStatus.id = 'library-url-status';
  urlStatus.setAttribute('role', 'status');
  urlStatus.setAttribute('aria-live', 'polite');
  form.append(field, urlRow, intakeRow, arxivFmtRow, urlStatus);
  const clearUrlError = () => {
    address.removeAttribute('aria-invalid');
    address.removeAttribute('aria-describedby');
  };
  const setUrlError = (nodes: readonly (Node | string)[]) => {
    urlStatus.replaceChildren(...nodes);
    address.setAttribute('aria-invalid', 'true');
    address.setAttribute('aria-describedby', urlStatus.id);
    address.focus();
  };
  const openWeb = button(
    t('Open web page', '打开网页'),
    () => {
      form.hidden = !form.hidden;
      openWeb.setAttribute('aria-expanded', String(!form.hidden));
      if (!form.hidden) {
        address.focus();
      }
    },
    'btn',
    'globe'
  );
  openWeb.setAttribute('aria-controls', form.id);
  openWeb.setAttribute('aria-expanded', 'false');
  let openRequest = 0;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const raw = address.value.trim();
    const parsed = parseAcademicInput(raw);
    if (!parsed) {
      setUrlError([
        /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
          ? t('Enter an http or https web address.', '请输入以 http 或 https 开头的网页地址。')
          : t(
              'Enter an http/https URL, arXiv ID, or DOI.',
              '请输入 http/https 网址、arXiv 编号或 DOI。'
            )
      ]);
      return;
    }
    const version = ++openRequest;
    clearUrlError();
    submit.disabled = true;
    const inputKind = openStaxLocation(raw) ? null : classifyAcademicInput(raw);
    const pref = parsed.kind === 'arxiv' ? arxivFmtToggle.value() : undefined;
    urlStatus.textContent = openStaxLocation(raw)
      ? t('Opening book…', '正在打开书籍…')
      : inputKind && inputKind !== 'web-url'
        ? t(
            `Importing ${intakeKindLabel(inputKind)} (${intakePreviewText(inputKind, pref)})…`,
            `正在导入 ${intakeKindLabel(inputKind)}（${intakePreviewText(inputKind, pref)}）…`
          )
        : t('Opening web page…', '正在打开网页…');
    try {
      const opened = await api('web.open', {
        url: raw,
        ...(parsed.kind === 'arxiv' ? { arxivFormat: arxivFmtToggle.value() } : {})
      });
      if (version === openRequest && !form.hidden) {
        const notice = formatIntakeToast(opened.intake);
        if (notice) {
          urlStatus.textContent = notice;
        }
        await read(opened);
      }
    } catch (error) {
      if (version !== openRequest || !active()) {
        return;
      }
      submit.disabled = false;
      const fallback = safeWeb(parsed.kind === 'arxiv' ? parsed.absUrl : parsed.url);
      setUrlError([
        document.createTextNode(webPageError(error) + (fallback ? ' ' : '')),
        ...(fallback ? [webLink(fallback, t('Open original page', '打开原网页'))] : [])
      ]);
    } finally {
      if (version === openRequest) {
        submit.disabled = false;
      }
    }
  });
  function syncArxivRow() {
    const raw = address.value.trim();
    const parsed = parseAcademicInput(raw);
    const kind = openStaxLocation(raw) ? null : classifyAcademicInput(raw);
    submit.textContent = openStaxLocation(raw)
      ? t('Open book', '打开书籍')
      : parsed && parsed.kind !== 'url'
        ? t('Import paper', '导入论文')
        : t('Read article', '阅读文章');
    const isArxiv = parsed?.kind === 'arxiv';
    arxivFmtRow.hidden = !isArxiv;
    if (!isArxiv) {
      arxivManual = false;
    } else if (!arxivManual) {
      arxivFmtToggle.set(parsed.explicitFormat ?? app.state.settings.arxivFormat ?? 'html');
    }
    const showIntake = Boolean(kind && kind !== 'web-url');
    intakeRow.hidden = !showIntake;
    if (showIntake && kind) {
      intakeRow.dataset.intakeKind = kind;
      intakeKindChip.textContent = intakeKindLabel(kind);
      intakeCarrierHint.textContent = intakePreviewText(
        kind,
        isArxiv ? arxivFmtToggle.value() : undefined
      );
    } else {
      delete intakeRow.dataset.intakeKind;
    }
  }
  function clearRequest() {
    ++openRequest;
    submit.disabled = false;
    clearUrlError();
    urlStatus.replaceChildren();
  }
  address.addEventListener('input', () => {
    clearRequest();
    syncArxivRow();
  });
  openWeb.addEventListener('click', () => {
    clearRequest();
    arxivManual = false;
    syncArxivRow();
  });
  const openWorkspace = el('button', 'btn library-workspace-btn');
  openWorkspace.type = 'button';
  openWorkspace.append(researchIcon('research', 18), researchText.workspace());
  openWorkspace.addEventListener('click', () => {
    if (active()) {
      dialog.close();
    }
    app.openResearchWorkspace?.();
  });
  imports.append(openWorkspace, openWeb, pdf, file);
  const tabs = el('div', 'library-tabs');
  tabs.ariaLabel = t('Library source', '资料库来源');
  const toolbar = el('div', 'library-toolbar');
  toolbar.append(tabs, imports);
  const refsFile = el('input');
  refsFile.type = 'file';
  refsFile.accept =
    '.bib,.ris,.csv,text/csv,application/x-bibtex,application/x-research-info-systems';
  refsFile.hidden = true;
  const importRefsBtn = button(
    t('Import .bib / .ris / .csv', '导入 .bib / .ris / .csv'),
    () => refsFile.click(),
    'btn',
    'import'
  );
  const exportWrap = el('div', 'library-bulk-export');
  const exportLabel = el('span', 'library-bulk-label');
  exportWrap.append(exportLabel);
  const exportMime: Record<BulkRefFormat, string> = {
    bibtex: 'application/x-bibtex;charset=utf-8',
    ris: 'application/x-research-info-systems;charset=utf-8',
    csv: 'text/csv;charset=utf-8'
  };
  let shownSource: 'zotero' | 'device' | undefined;
  let selectedDocIds: string[] = [];
  const exportBtns: { labelText: string; btn: HTMLButtonElement }[] = [];
  const bulkDisclosure = el('details', 'library-bulk-disclosure');
  const bulkSummary = el('summary', 'library-bulk-summary');
  const bulkSummaryText = el(
    'span',
    'library-bulk-summary-label',
    t('Import & Export', '导入与导出')
  );
  bulkSummary.append(icon('down', 14), bulkSummaryText);
  function syncExportScope(ids: readonly string[] = selectedDocIds): void {
    selectedDocIds = shownSource === 'device' ? [...ids] : [];
    const n = selectedDocIds.length;
    exportWrap.dataset.scope = n ? 'selected' : 'all';
    exportLabel.textContent = n
      ? t(`Export selected (${n})`, `导出所选 (${n})`)
      : t('Export all', '导出全库');
    bulkSummaryText.textContent = n
      ? t(`Import & Export · Selected (${n})`, `导入与导出 · 已选 (${n})`)
      : t('Import & Export', '导入与导出');
    for (const { labelText, btn } of exportBtns) {
      btn.ariaLabel = btn.title = n
        ? t(
            `Export ${n} selected ${n === 1 ? 'item' : 'items'} as ${labelText}`,
            `导出所选 ${n} 篇文献为 ${labelText}`
          )
        : t(`Export all as ${labelText}`, `导出全库为 ${labelText}`);
    }
  }
  for (const [fmt, labelText] of [
    ['bibtex', 'BibTeX'],
    ['ris', 'RIS'],
    ['csv', 'CSV']
  ] as const) {
    const expBtn = button(
      labelText,
      async () => {
        const scoped =
          shownSource === 'device' && selectedDocIds.length > 0 ? [...selectedDocIds] : undefined;
        const res = await api(
          'library.exportRefs',
          scoped ? { format: fmt, docIds: scoped } : { format: fmt }
        );
        if (!res.count) {
          toast(
            scoped
              ? t('No matching selected items to export.', '所选文献已不存在，无可导出条目。')
              : t('No items to export.', '暂无可导出的文献。')
          );
          return;
        }
        downloadFile(res.filename, res.content, exportMime[fmt]);
        const warn = res.incompleteAuthorIds?.length;
        const suffix = warn
          ? t(` (${warn} with incomplete authors)`, `（其中 ${warn} 篇作者不完整）`)
          : '';
        const unit = res.count === 1 ? 'item' : 'items';
        toast(
          scoped
            ? t(
                `Exported ${res.count} selected ${unit} as ${labelText}${suffix}.`,
                `已导出所选 ${res.count} 篇文献为 ${labelText}${suffix}。`
              )
            : t(
                `Exported ${res.count} ${unit} as ${labelText}${suffix}.`,
                `已导出 ${res.count} 篇文献为 ${labelText}${suffix}。`
              )
        );
      },
      'btn'
    );
    expBtn.dataset.format = fmt;
    exportBtns.push({ labelText, btn: expBtn });
    exportWrap.append(expBtn);
  }
  const bulkBar = el('div', 'library-bulk-bar');
  bulkBar.append(importRefsBtn, refsFile, exportWrap);
  bulkDisclosure.append(bulkSummary, bulkBar);
  const holder = el('div', 'library-holder');
  root.append(toolbar, importStatus, importReceipt, form, holder, bulkDisclosure);
  const zotero = el('button', 'library-tab', 'Zotero');
  zotero.id = 'library-tab-zotero';
  zotero.dataset.source = 'zotero';
  zotero.setAttribute('aria-controls', 'library-source');
  const device = el('button', 'library-tab', t('On this device', '本机文档'));
  device.id = 'library-tab-device';
  device.dataset.source = 'device';
  device.setAttribute('aria-controls', 'library-source');
  tabs.append(zotero, device);
  const selectSource = bindTablist(
    tabs,
    [
      { key: 'zotero', button: zotero },
      { key: 'device', button: device }
    ],
    startSource,
    source => {
      lastSource = source;
      if (shownSource === source) {
        return;
      }
      shownSource = source;
      syncExportScope([]);
      const panel = el('section', 'library-source');
      panel.id = 'library-source';
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', 'library-tab-' + source);
      cleanupPanel?.();
      cleanupPanel = undefined;
      holder.replaceChildren(panel);
      if (source === 'device') {
        cleanupPanel = renderDeviceLibrary(
          app,
          panel,
          doc => read({ doc }),
          () => {
            if (active()) {
              dialog.close();
            }
          },
          ids => syncExportScope(ids)
        );
      } else {
        cleanupPanel = browseZotero(
          panel,
          position,
          read,
          () =>
            settingsDialog(app, 'zotero', () => {
              void libraryDialog(app, 'zotero');
            }),
          () => localStorage.setItem('reader.zotero-connected', '1'),
          () => selectSource('device')
        );
      }
    }
  );
  async function importRefsBatch(text: string, format: BulkRefFormat | 'auto') {
    const res = await api('library.importRefs', { text, format });
    if (!active()) {
      return;
    }
    const parts: string[] = [];
    if (res.created || (!res.existing && res.skipped)) {
      parts.push(
        t(
          `Imported ${res.created} paper${res.created === 1 ? '' : 's'}`,
          `已导入 ${res.created} 篇文献`
        )
      );
    }
    if (res.existing) {
      parts.push(t(`${res.existing} already in library`, `${res.existing} 篇已在资料库中`));
    }
    if (res.skipped) {
      parts.push(t(`${res.skipped} failed`, `${res.skipped} 篇失败`));
    }
    toast(
      parts.length
        ? parts.join(t(', ', '，')) + t('.', '。')
        : t('No valid references found in this file.', '该文件中未找到有效引文条目。')
    );
    const seen = new Set(res.docs.map(d => d.id));
    showReceipt(
      res.items.map((item, idx) => ({
        id: `ref-${idx}`,
        label: item.label,
        status: item.status,
        reason: item.reason,
        ...(item.status === 'failed' && item.entry
          ? {
              retry: async () => {
                const { doc } = await api('library.createAbstract', item.entry!);
                if (item.entry!.tags?.length) {
                  await api('library.triage', { docId: doc.id, addTags: item.entry!.tags }).catch(
                    () => undefined
                  );
                }
                const dup = seen.has(doc.id);
                seen.add(doc.id);
                return { status: dup ? 'duplicate' : 'imported', doc };
              }
            }
          : {})
      }))
    );
    refreshDevice();
  }
  refsFile.addEventListener('change', async () => {
    const picked = refsFile.files?.[0];
    if (!picked) {
      return;
    }
    importRefsBtn.disabled = true;
    let text = '';
    let format: BulkRefFormat | 'auto' = 'auto';
    try {
      const ext = picked.name.toLowerCase();
      format = ext.endsWith('.bib')
        ? 'bibtex'
        : ext.endsWith('.ris')
          ? 'ris'
          : ext.endsWith('.csv')
            ? 'csv'
            : 'auto';
      text = await picked.text();
      await importRefsBatch(text, format);
    } catch (error) {
      if (!active()) {
        return;
      }
      const reason = message(error);
      toast(reason);
      showReceipt([
        {
          id: 'ref-file',
          label: picked.name,
          status: 'failed',
          reason,
          retry: async () => {
            text = text || (await picked.text());
            await importRefsBatch(text, format);
            return { status: 'imported', handled: true };
          }
        }
      ]);
    } finally {
      importRefsBtn.disabled = false;
      refsFile.value = '';
    }
  });
  dialog.scrollTop = 0;
  (startSource === 'zotero' ? zotero : device).focus({ preventScroll: true });
}
