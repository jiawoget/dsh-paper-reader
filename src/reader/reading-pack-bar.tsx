import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { currentNotebookMarkdown, flushNotebook } from './notebook-loader.js';
import { infoTip } from './research/icons.js';
import {
  api,
  copyText,
  downloadFile,
  message,
  readerLabel as label,
  sourceUrl,
  toast,
  type ReaderPort
} from './ui.js';

type PackAction = 'copy' | 'download' | 'obsidian';

async function fetchLinkedZotero(app: ReaderPort, docId: string) {
  if (app.state.settings.zoteroMode !== 'desktop' && !app.state.settings.zoteroLibraryId) {
    return null;
  }
  const lookup = async () => {
    const st = await api('zotero.status', {});
    const item = st.connected ? (await api('zotero.get', { docId })).item : null;
    if (!item) {
      return null;
    }
    const link =
      st.mode === 'desktop'
        ? 'zotero://select/library/items/' + encodeURIComponent(item.key)
        : item.webUrl;
    return link ? { ...item, link } : item;
  };
  return Promise.race([
    lookup().catch(() => null),
    new Promise<null>(r => window.setTimeout(() => r(null), 800))
  ]);
}

async function runPackAction(app: ReaderPort, kind: PackAction): Promise<void> {
  if (kind === 'obsidian') {
    await flushNotebook(app, async (draft, ch) => {
      if (app.notebookError) {
        throw Error(app.notebookError);
      }
      const cur =
        app.notebook?.docId === app.doc.id && app.notebook.chapterId === ch
          ? app.notebook
          : undefined;
      if (cur?.markdown !== draft.text) {
        app.notebook = await api('notebook.write', {
          docId: app.doc.id,
          title: app.doc.title,
          page: app.page,
          sourceUrl: sourceUrl(app.doc.id, app.page),
          markdown: draft.text,
          expectedRevision: cur?.markdown === draft.original ? cur.revision : draft.revision
        });
      }
    });
    await api('obsidian.export', {
      docId: app.doc.id,
      title: app.doc.title,
      page: app.page,
      sourceUrl: sourceUrl(app.doc.id, app.page)
    });
    await app.refresh();
    toast(label('Exported to Obsidian.', '已导出到 Obsidian。'));
    return;
  }
  const doc = app.doc;
  const notes = currentNotebookMarkdown(app) ?? app.state.notes.filter(n => n.docId === doc.id);
  const [zotero, { formatReadingPackMarkdown, readingPackFilename }] = await Promise.all([
    fetchLinkedZotero(app, doc.id),
    import('../shared/reading-pack.js')
  ]);
  if (app.doc.id !== doc.id) {
    return;
  }
  const vocab = app.state.vocabulary.filter(w => w.docId === doc.id);
  const content = formatReadingPackMarkdown(doc, notes, app.documentMarks(), vocab, zotero);
  const filename = readingPackFilename(doc, zotero);
  if (kind === 'download') {
    downloadFile(filename, content, 'text/markdown;charset=utf-8');
    toast(label(`Downloaded ${filename}.`, `已下载 ${filename}。`));
    return;
  }
  const ok = await copyText(content);
  toast(
    ok
      ? label('Markdown copied to clipboard.', 'Markdown 已复制到剪贴板。')
      : label(
          'Clipboard access was blocked. Use Download instead.',
          '剪贴板权限受限，请改用下载按钮。'
        )
  );
}

function PackInfoTip() {
  const host = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) {
      return;
    }
    const btn = infoTip(
      label(
        'Standalone Markdown (Copy / Download .md): portable file with plain page and quote locations. Obsidian vault: keeps local URL links to jump back to the exact reader page or section.',
        '独立 Markdown（复制 / 下载 .md）：便携单文件，含纯文本页码与引文位置。Obsidian 笔记库：保留本地 URL 链接，支持双向跳回阅读器精确页码或段落。'
      ),
      label('Export location modes', '导出定位方式')
    );
    btn.classList.add('reading-pack-info');
    node.replaceChildren(btn);
    return () => node.replaceChildren();
  }, []);
  return <span ref={host} class="contents" />;
}

const BTN =
  'btn reading-pack-btn flex-auto justify-center min-h-7 px-2 py-1 text-xs whitespace-nowrap max-[1380px]:px-[5px] mobile:min-w-11 mobile:min-h-11';
const BASE_BAR =
  'reading-pack-bar flex flex-wrap items-center gap-[6px] max-[1380px]:gap-[5px] flex-none bg-paper';

export function ReadingPackBar({
  app,
  connected = Boolean(app.state.settings.vaultPath),
  sticky = false
}: {
  app: ReaderPort;
  connected?: boolean;
  sticky?: boolean;
}) {
  const [busy, setBusy] = useState<PackAction | null>(null);
  const trigger = (kind: PackAction) => {
    setBusy(kind);
    void runPackAction(app, kind)
      .catch(e => toast(message(e)))
      .finally(() => setBusy(null));
  };
  const cls = sticky
    ? `${BASE_BAR} sticky bottom-0 z-[1] mt-auto pt-2 pb-[10px] px-0 mobile:relative mobile:pb-[calc(10px+env(safe-area-inset-bottom))]`
    : `${BASE_BAR} relative py-[6px] px-3 max-[1380px]:px-2 mobile:px-3`;
  const btn = (kind: PackAction, text: string, title: string, extra = '', hidden = false) => (
    <button
      type="button"
      class={extra ? `${BTN} ${extra}` : BTN}
      hidden={hidden}
      disabled={busy === kind}
      title={title}
      onClick={() => trigger(kind)}
    >
      {text}
    </button>
  );
  return (
    <div
      class={cls}
      role="group"
      aria-label={label('Export Markdown', '导出 Markdown')}
      data-vault={connected ? 'connected' : 'standalone'}
    >
      {btn(
        'copy',
        label('Copy Markdown', '复制 Markdown'),
        label(
          'Standalone Markdown: portable copy with plain page and quote locations',
          '独立 Markdown：便携副本，含纯文本页码与引文位置'
        )
      )}
      {btn(
        'download',
        label('Download .md', '下载 .md'),
        label(
          'Standalone Markdown: portable .md file with plain page and quote locations',
          '独立 Markdown：便携 .md 文件，含纯文本页码与引文位置'
        )
      )}
      <PackInfoTip />
      {btn(
        'obsidian',
        label('Export to Obsidian', '导出到 Obsidian'),
        label(
          'Obsidian vault: keeps local URL links to jump back to the exact reader page or section',
          'Obsidian 笔记库：保留本地 URL 链接，支持双向跳回阅读器精确页码或段落'
        ),
        'reading-pack-obsidian basis-full',
        !connected
      )}
    </div>
  );
}
