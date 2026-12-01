import { signal } from '@preact/signals';
import type { SourceRecord } from '../shared/types.js';
import { chapterPassageLabel } from '../shared/notebook-structure.js';
import { readSelectionRange, readTranslatedLocator } from '../shared/source-link.js';
import { loadedNotebook, loadNotebook } from './notebook-loader.js';
import { ReadingPackBar } from './reading-pack-bar.js';
import { settingsDialog } from './settings-dialog.js';
import { buildSourceLinkHref } from './shell-a11y.js';
import { el, icon, message, readerLabel as label, toast, type ReaderPort } from './ui.js';
import { mountIsland } from './ui-kit/mount.js';

export function sourceChip(
  app: ReaderPort,
  source: Pick<SourceRecord, 'docId' | 'page' | 'anchor' | 'label'> & {
    sourceUrl?: string;
    context?: string;
  },
  quote = ''
): HTMLAnchorElement {
  const url =
    source.sourceUrl && URL.canParse(source.sourceUrl) ? new URL(source.sourceUrl) : undefined;
  const savedTarget = url && readTranslatedLocator(url);
  const legacyTarget =
    source.context && source.context !== quote && /\p{Script=Han}/u.test(source.context)
      ? { text: source.context }
      : undefined;
  const target =
    savedTarget && source.context?.startsWith(savedTarget.text)
      ? { ...savedTarget, text: source.context }
      : (savedTarget ?? legacyTarget);
  const section = app.doc.id === source.docId && app.doc.book?.sections[source.page - 1];
  const basePlace =
    app.doc.kind === 'web'
      ? label('Article', '文章')
      : label('p. ' + source.page, '第 ' + source.page + ' 页');
  const location = section
    ? chapterPassageLabel(section.title, source.label)
    : basePlace + (source.label ? ' · ' + source.label : '');
  const chip = el('a', 'source-chip');
  chip.href = buildSourceLinkHref(window.location.href, source, quote, target);
  chip.append(location, icon('arrow', 10));
  chip.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button) {
      return;
    }
    event.preventDefault();
    void Promise.resolve()
      .then(() =>
        url?.searchParams.has('reply')
          ? app.openNotebookSource(url)
          : app.navigate(
              source.docId,
              source.page,
              source.anchor,
              quote,
              target,
              url && readSelectionRange(url)
            )
      )
      .catch(error => toast(message(error)));
  });
  chip.onmouseenter = () => {
    if (app.doc.id === source.docId && app.page === source.page) {
      app.view?.highlight(source.anchor, true, quote, target);
    }
  };
  chip.onmouseleave = () => {
    if (app.doc.id === source.docId && app.page === source.page) {
      app.view?.highlight(source.anchor, false);
    }
  };
  return chip;
}

export function paperNotebook(app: ReaderPort) {
  return loadedNotebook()?.notebookEditor(
    app,
    sourceChip,
    () => settingsDialog(app, true),
    connected => <ReadingPackBar app={app} connected={connected} />
  );
}

export function notesPanel(app: ReaderPort, parent: HTMLElement, loadEditor = true): void {
  delete parent.dataset.notesPending;
  const editor = paperNotebook(app);
  if (editor) {
    editor.attach(parent);
    return;
  }
  const hint = signal(app.notebookError || label('Opening notes…', '正在打开笔记…'));
  const host = el('div', 'contents');
  parent.replaceChildren(host);
  mountIsland(
    host,
    <>
      <p class="hint">{hint}</p>
      <button type="button" class="text-btn" onClick={() => settingsDialog(app, true)}>
        {label('Obsidian vault settings', 'Obsidian 笔记库设置')}
      </button>
      <ReadingPackBar app={app} />
    </>
  );
  if (loadEditor && !loadedNotebook() && !app.notebookError) {
    parent.dataset.notesPending = '1';
    void loadNotebook()
      .then(() => {
        if (
          parent.isConnected &&
          parent.dataset.notesPending === '1' &&
          !parent.hidden &&
          parent.getAttribute('aria-labelledby') === 'notesTab'
        ) {
          notesPanel(app, parent, true);
        }
      })
      .catch(err => {
        delete parent.dataset.notesPending;
        const text =
          err instanceof Error
            ? err.message
            : label('Could not load notes editor.', '无法加载笔记编辑器。');
        hint.value = text;
        toast(text);
      });
  }
}
