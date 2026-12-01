import type { ComponentChild } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { wrapSelection } from './notebook-cm.js';
import type { NotebookSession, NotebookUiState } from './notebook-state.js';
import { message, readerLabel as label, toast } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';

const IC = {
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6L20 9m0-5v5h-5',
  folder: 'M3 6h7l2 2h9v12H3z',
  popout: 'M13 3h8v8M21 3 10 14M9 6H4v14h15v-5'
} as const;
const C = {
  bar: 'notebook-toolbar flex items-center flex-none gap-1 min-h-[41px] py-[5px] px-3 max-[1380px]:px-2 max-[1380px]:gap-[3px] mobile:flex-wrap mobile:py-1 mobile:px-3',
  fmt: 'notebook-format h-[27px] py-[2px] px-[7px] rounded-sm whitespace-nowrap shrink-0 max-[1380px]:px-[6px] mobile:min-w-11 mobile:w-auto mobile:min-h-11 mobile:h-auto',
  save: 'notebook-save ms-auto h-[27px] py-[2px] px-[7px] rounded-sm text-xs whitespace-nowrap shrink-0 font-semibold disabled:opacity-54 max-[1380px]:px-[6px] mobile:min-w-11 mobile:w-auto mobile:min-h-11 mobile:h-auto',
  latest:
    'notebook-latest whitespace-pre-wrap break-words max-h-[95px] overflow-auto text-desk-ink font-mono text-xs leading-[1.45] bg-warn-surface p-[6px]',
  foot: 'notebook-footer flex items-center justify-between flex-none mt-auto min-h-[35px] py-[5px] px-3 gap-[6px] text-muted text-xs flex-nowrap whitespace-nowrap min-w-0 overflow-hidden mobile:py-1',
  loc: 'notebook-location inline-flex items-center gap-[5px] min-w-0 max-w-full min-h-6 text-xs py-[3px] px-0 overflow-hidden hover:text-purple mobile:min-w-11 mobile:min-h-11',
  open: 'notebook-open inline-grid place-items-center flex-none min-w-[25px] min-h-[25px] text-purple mobile:min-w-11 mobile:min-h-11'
};

function statusText(ui: NotebookUiState): string {
  const states: readonly [unknown, string, string][] = [
    [ui.notebookError, 'File unavailable', '无法读取文件'],
    [ui.saving, 'Saving…', '保存中…'],
    [ui.conflict, 'Review changes', '核对修改'],
    [ui.failure, 'Save failed', '保存失败'],
    [ui.dirty, 'Unsaved changes', '尚未保存'],
    [ui.book.path, 'Saved to vault', '已存入笔记库'],
    [ui.book.vaultPending, 'First edit saves to vault', '写下笔记时存入笔记库']
  ];
  const hit = states.find(([cond]) => cond);
  return hit ? label(hit[1], hit[2]) : label('Saved locally', '已保存到本机');
}

const DiffBlock = (p: { title: string; body: string; open?: boolean }) => (
  <details class="notebook-comparison my-[5px]" open={p.open}>
    <summary class="mobile:min-h-11 mobile:py-[13px]">{p.title}</summary>
    <pre class={C.latest}>{p.body}</pre>
  </details>
);

const IssueBtn = (p: { text: string; onClick: () => void }) => (
  <button type="button" class="text-btn inline-block mt-[3px]" onClick={p.onClick}>
    {p.text}
  </button>
);

function NotebookIssue({ session, ui }: { session: NotebookSession; ui: NotebookUiState }) {
  const showError = Boolean(ui.notebookError || (ui.failure && !ui.conflict));
  if (!ui.conflict && !showError) {
    return <div class="notebook-issue" hidden />;
  }
  const hasLocal = ui.book.localConflict !== undefined;
  const reviewed = ui.reviewed === ui.book.revision;
  return (
    <div class="notebook-issue py-2 px-3 text-warn bg-warn-bg border-0 border-b border-solid border-warn-border text-xs max-h-[40%] overflow-auto">
      {ui.conflict && (
        <>
          <p>
            {hasLocal
              ? label(
                  'The vault and reader have different copies. Compare both before saving.',
                  'Obsidian 笔记库与阅读器中的副本不一致，请先对比再保存。'
                )
              : label(
                  'The file changed while you were writing. Your draft is here.',
                  '编辑期间文件已发生变化，当前草稿仍保留在此。'
                )}
          </p>
          {!reviewed ? (
            <IssueBtn
              text={label('Compare latest', '对比最新版本')}
              onClick={session.compareLatest}
            />
          ) : (
            <>
              <DiffBlock
                title={label('Latest saved Markdown', '最新保存的 Markdown')}
                body={ui.book.markdown}
                open
              />
              {hasLocal && (
                <DiffBlock
                  title={label('Last reader copy', '阅读器上次副本')}
                  body={ui.book.localConflict!}
                />
              )}
              <p>
                {label(
                  'Combine the text you want to keep in the editor, then save the merged draft.',
                  '请在编辑器中合并要保留的内容，然后保存合并草稿。'
                )}
              </p>
              {!hasLocal && (
                <IssueBtn
                  text={label('Use saved file', '改用已保存文件')}
                  onClick={() => session.useSavedFile()}
                />
              )}
            </>
          )}
        </>
      )}
      {showError && <p>{ui.notebookError || ui.failure}</p>}
    </div>
  );
}

export function NotebookPanel(p: {
  session: NotebookSession;
  onConnect: () => void;
  renderPack: (connected: boolean) => ComponentChild;
}) {
  const { session, onConnect, renderPack } = p;
  const ui = session.ui.value;
  const hostRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host && session.view.dom.parentElement !== host) {
      host.replaceChildren(session.view.dom);
      session.view.requestMeasure();
    }
  }, [session]);

  const locLabel =
    ui.book.path || ui.book.vaultPending
      ? label('Obsidian vault', 'Obsidian 笔记库')
      : label('Connect Obsidian', '连接 Obsidian');
  const locTitle =
    ui.book.path ||
    (ui.book.vaultPending
      ? label('Obsidian vault settings', 'Obsidian 笔记库设置')
      : label('Connect these notes to an Obsidian vault', '将笔记连接到 Obsidian 笔记库'));
  const hideOpen = !session.chapterId || !ui.book.uri || Boolean(ui.notebookError);
  const saveDisabled =
    ui.saving ||
    Boolean(ui.notebookError) ||
    (!ui.dirty && ui.book.localConflict === undefined) ||
    (ui.conflict && ui.reviewed !== ui.book.revision);
  const saved = !ui.notebookError && !ui.saving && !ui.conflict && !ui.failure && !ui.dirty;
  const openLbl = label('Open in Obsidian', '在 Obsidian 中打开');
  const refreshLbl = label('Refresh notes', '刷新笔记');
  const marks = [
    ['notebook-bold', 'B', '**', label('Bold', '加粗'), label('Bold (Ctrl+B)', '加粗 (Ctrl+B)')],
    [
      'notebook-italic',
      'I',
      '*',
      label('Italic', '斜体'),
      label('Italic (Ctrl+I)', '斜体 (Ctrl+I)')
    ]
  ] as const;

  return (
    <>
      {ui.book.chapterTitle && (
        <header class="notebook-chapter flex-none grid gap-[2px] pt-[10px] px-[14px] pb-[6px] text-desk-ink leading-[1.35]">
          <span class="text-xs text-muted">{label('Chapter notes', '章节笔记')}</span>
          <strong>{ui.book.chapterTitle}</strong>
        </header>
      )}
      <div class={C.bar}>
        {marks.map(([cls, text, mark, aria, title]) => (
          <button
            key={cls}
            type="button"
            class={`${C.fmt} ${cls}`}
            aria-label={aria}
            title={title}
            onClick={() => wrapSelection(session.view, mark)}
          >
            {text}
          </button>
        ))}
        <button
          type="button"
          class={`${C.fmt} notebook-source-mode text-xs ms-1 max-[1380px]:ms-[2px] mobile:ms-0`}
          title={label('Show Markdown source', '显示 Markdown 源码')}
          aria-pressed={ui.sourceMode ? 'true' : 'false'}
          onClick={() => session.toggleSourceMode()}
        >
          Markdown
        </button>
        <button
          type="button"
          class={`${C.fmt} text-xs`}
          aria-label={refreshLbl}
          title={refreshLbl}
          onClick={() => void session.app.refresh().catch(e => toast(message(e)))}
        >
          <SvgIcon d={IC.refresh} size={14} />
        </button>
        <button
          type="button"
          class={C.save}
          disabled={saveDisabled}
          title={label('Save notes (Ctrl+S)', '保存笔记 (Ctrl+S)')}
          onClick={() => void session.save()}
        >
          {ui.conflict && ui.reviewed
            ? label('Save merged draft', '保存合并的草稿')
            : label('Save', '保存')}
        </button>
      </div>
      <NotebookIssue session={session} ui={ui} />
      <div ref={hostRef} class="notebook-writing-area flex-1 basis-0 bg-paper" />
      {renderPack(ui.vaultConnected)}
      <footer class={C.foot}>
        <div class="notebook-file flex items-center gap-[5px] min-w-0 flex-auto">
          <button
            type="button"
            class={C.loc}
            title={locTitle}
            aria-label={locLabel}
            onClick={onConnect}
          >
            <SvgIcon d={IC.folder} size={13} />
            <span class="overflow-hidden text-ellipsis whitespace-nowrap">{locLabel}</span>
          </button>
          <a
            class={C.open}
            hidden={hideOpen}
            href={hideOpen ? undefined : (ui.book.uri ?? undefined)}
            aria-label={openLbl}
            title={openLbl}
            onClick={e => session.openInObsidian(e)}
          >
            <SvgIcon d={IC.popout} size={13} />
          </a>
        </div>
        <span
          class="notebook-status inline-flex items-center gap-[5px] flex-none whitespace-nowrap"
          role="status"
          data-saved={String(saved)}
        >
          {statusText(ui)}
        </span>
      </footer>
    </>
  );
}
