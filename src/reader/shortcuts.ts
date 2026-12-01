import { createKeybindingsHandler } from 'tinykeys';
import { el, readerLabel as label } from './ui.js';

export interface ReaderShortcutActions {
  isCapturing: () => boolean;
  isPlacingPin: () => boolean;
  isSearchOpen: () => boolean;
  isMenuOpen: () => boolean;
  isCardOpen: () => boolean;
  isRailModal: () => boolean;
  openSearch: () => void;
  closeSearch: () => void;
  cancelCapture: () => void;
  closeMenu: () => void;
  dismissDrawer: () => boolean;
  dismissCard: () => void;
  openLibrary: () => void;
  openPageJump: () => boolean;
  beginCapture: () => boolean;
  stepPage: (delta: -1 | 1) => boolean;
  stepHistory: (dir: 'back' | 'forward') => void;
  toggleBilingual: () => void;
  toggleSidebar: (tab: 'contents' | 'notes' | 'marks' | 'reference') => void;
  stepZoom: (delta: -1 | 1) => void;
  isResearchWorkspaceOpen: () => boolean;
  toggleResearchWorkspace: () => void;
  handleWorkspaceEscape: () => boolean;
}
export interface ShortcutController {
  open: () => void;
  dispose: () => void;
}

const AUTO_POPOVER = ':popover-open:not([popover="manual"])';
const PDF_TEXT = '.pdf-native-text,.pdf-reading-text';
const HISTORY_IGNORE =
  'input,textarea,select,dialog,#menu,[contenteditable]:not([contenteditable="false"]),.cm-editor';
const READING_IGNORE =
  '#card,#selectionDock,.doc-search,.annotation-popover,.tp-popover,.desk-split,.paper-chat-grip,' +
  HISTORY_IGNORE;
const HINTS: readonly [string, string, string][] = [
  ['library', 'Open library (L)', '打开资料库 (L)'],
  ['pageCount', 'Go to page (G)', '跳转到页码 (G)'],
  ['parallel', 'Bilingual (B)', '双语对照 (B)'],
  ['contentsTab', 'Contents (C)', '目录 (C)'],
  ['notesTab', 'Notes (N)', '笔记 (N)'],
  ['annotationsTab', 'Marks (M)', '标记 (M)'],
  ['refsTab', 'Reference (R)', '文献 (R)']
];
const ROWS: readonly [string, string, string][] = [
  ['', 'Reading', '阅读'],
  ['← / →', 'Previous or next page / book section', '上一页或下一页 / 书籍上一节或下一节'],
  ['g', 'Go to page', '跳转到页码'],
  ['Alt+← / Alt+→', 'Jump back or forward in reading history', '在阅读跳转历史中后退或前进'],
  ['Ctrl/Cmd+F', 'Find in document', '文档内搜索'],
  ['b', 'Toggle original and bilingual view', '切换原文与双语对照'],
  ['s', 'Ask with a screenshot', '截图问 AI'],
  ['+ / = / -', 'Zoom in or zoom out', '放大或缩小页面'],
  ['?', 'Open keyboard shortcuts', '打开快捷键帮助'],
  ['Esc', 'Cancel screenshot, close menu, card, or dialog', '取消截图，关闭菜单、卡片或弹窗'],
  ['', 'Panels', '侧边栏与弹窗'],
  ['l', 'Open library', '打开资料库'],
  ['n', 'Toggle Notes sidebar', '打开或收起笔记栏'],
  ['c', 'Toggle Contents sidebar', '打开或收起目录栏'],
  ['m', 'Toggle Marks sidebar', '打开或收起标记栏'],
  ['r', 'Toggle Reference sidebar', '打开或收起文献栏'],
  ['Ctrl/Cmd+Shift+R', 'Open or collapse Research Workspace', '展开或收起科研工作台'],
  [
    '← / → / Home / End',
    'Switch tabs in sidebar, Library, Connections, or Vocabulary and history',
    '在侧栏、资料库、连接设置或生词与历史中切换标签页'
  ],
  ['', 'Notes editor', '笔记编辑器'],
  ['Ctrl/Cmd+S', 'Save notes', '保存笔记'],
  ['Ctrl/Cmd+B', 'Bold text', '加粗文字'],
  ['Ctrl/Cmd+I', 'Italic text', '斜体文字'],
  ['Ctrl/Cmd+Z / Ctrl/Cmd+Y', 'Undo or redo', '撤销或重做'],
  ['', 'Composers', '输入与问答'],
  [
    'Enter / Shift+Enter',
    'Send Paper chat or selection message / new line',
    '发送全文问答或选段提问 / 换行'
  ],
  ['Ctrl/Cmd+Enter', 'Save selection note or mark', '保存选区笔记或标记']
];

const closest = (t: EventTarget | null, s: string) =>
  Boolean((t as { closest?: (q: string) => Element | null } | null)?.closest?.(s));
const act = (fn: (e: KeyboardEvent) => boolean | void) => (e: KeyboardEvent) => {
  if (fn(e) !== false) {
    e.preventDefault();
  }
};
const th = (t: string) => Object.assign(el('th', '', t), { scope: 'col' });

function renderGroups(body: HTMLElement): void {
  body.replaceChildren();
  let tbody: HTMLTableSectionElement | undefined;
  for (const [keys, en, zh] of ROWS) {
    if (!keys) {
      const table = el('table', 'shortcuts-table');
      table
        .createTHead()
        .insertRow()
        .append(th(label('Key', '按键')), th(label('Action', '操作')));
      tbody = table.createTBody();
      const section = el('section', 'shortcuts-group');
      section.append(el('h3', '', label(en, zh)), table);
      body.append(section);
    } else if (tbody) {
      const td = el('td');
      for (const [i, k] of keys.split(' / ').entries()) {
        td.append(...(i ? [' / ', el('kbd', '', k)] : [el('kbd', '', k)]));
      }
      tbody.insertRow().append(td, el('td', '', label(en, zh)));
    }
  }
}

function handleEscape(a: ReaderShortcutActions, e: KeyboardEvent): void {
  if (a.isResearchWorkspaceOpen()) {
    if (a.handleWorkspaceEscape()) {
      e.preventDefault();
    }
  } else if (a.isCapturing()) {
    e.preventDefault();
    a.cancelCapture();
  } else if (a.isMenuOpen()) {
    a.closeMenu();
  } else if (!a.dismissDrawer()) {
    if (a.isCardOpen()) {
      a.dismissCard();
    } else if (a.isSearchOpen()) {
      e.preventDefault();
      a.closeSearch();
    }
  }
}

function bindDialog(doc: Document | undefined, signal: AbortSignal): () => void {
  const byIdOpt = (id: string) => doc?.getElementById(id);
  const dialog = byIdOpt('shortcutsDialog') as HTMLDialogElement | null;
  const body = byIdOpt('shortcutsBody');
  let prior: HTMLElement | undefined;
  byIdOpt('closeShortcuts')?.addEventListener('click', () => dialog?.close(), { signal });
  dialog?.addEventListener(
    'close',
    () => {
      if (prior?.isConnected) {
        prior.focus({ preventScroll: true });
      }
      prior = undefined;
    },
    { signal }
  );
  return () => {
    if (!dialog || !body || dialog.open) {
      return;
    }
    prior = doc?.activeElement instanceof HTMLElement ? doc.activeElement : undefined;
    renderGroups(body);
    dialog.showModal();
    dialog.scrollTop = 0;
  };
}

export function installShortcuts(
  a: ReaderShortcutActions,
  target: EventTarget = document
): ShortcutController {
  const doc = 'querySelector' in target ? (target as Document) : undefined;
  const ac = new AbortController();
  for (const [id, en, zh] of HINTS) {
    const node = doc?.getElementById(id);
    if (node) {
      node.title = label(en, zh);
    }
  }
  const open = bindDialog(doc, ac.signal);
  const hasDlg = () => Boolean(doc?.querySelector('dialog[open]'));
  const inPdf = () => Boolean(doc?.getSelection?.()?.focusNode?.parentElement?.closest(PDF_TEXT));
  const isBusy = () =>
    hasDlg() || a.isCapturing() || a.isPlacingPin() || a.isMenuOpen() || a.isRailModal();
  const blocked = (sel: string) => (e: KeyboardEvent) =>
    e.defaultPrevented || isBusy() || closest(e.target, sel);
  const onWs = act(() => a.toggleResearchWorkspace());
  const onFind = act(e => {
    if (a.isResearchWorkspaceOpen() || a.isRailModal() || closest(e.target, '.cm-editor, dialog')) {
      return false;
    }
    a.openSearch();
    return true;
  });
  const zoomIn = act(() => a.stepZoom(1));
  const globalMap = createKeybindingsHandler(
    {
      Escape: e => handleEscape(a, e),
      'Control+Shift+r': onWs,
      'Meta+Shift+r': onWs,
      'Control+f': onFind,
      'Meta+f': onFind
    },
    { ignore: e => e.defaultPrevented || hasDlg() }
  );
  const historyMap = createKeybindingsHandler(
    {
      'Alt+ArrowLeft': act(() => a.stepHistory('back')),
      'Alt+ArrowRight': act(() => a.stepHistory('forward'))
    },
    { ignore: blocked(HISTORY_IGNORE) }
  );
  const readingMap = createKeybindingsHandler(
    {
      '[Shift]+?': act(open),
      ArrowRight: act(() => !inPdf() && a.stepPage(1)),
      ArrowLeft: act(() => !inPdf() && a.stepPage(-1)),
      b: act(() => a.toggleBilingual()),
      n: act(() => a.toggleSidebar('notes')),
      c: act(() => a.toggleSidebar('contents')),
      m: act(() => a.toggleSidebar('marks')),
      r: act(() => a.toggleSidebar('reference')),
      l: act(() => a.openLibrary()),
      g: act(() => a.openPageJump()),
      s: act(() => a.beginCapture()),
      '[Shift]++': zoomIn,
      '[Shift]+Equal': zoomIn,
      NumpadAdd: zoomIn,
      '-': act(() => a.stepZoom(-1))
    },
    { ignore: blocked(READING_IGNORE) }
  );
  const onKey = (event: Event) => {
    const e = event as KeyboardEvent;
    // COMPAT: Keep keyCode === 229 alongside isComposing; exclude passive manual popovers (#toast).
    if (doc?.querySelector(AUTO_POPOVER) || e.isComposing || e.keyCode === 229) {
      return;
    }
    globalMap(e);
    if (!e.defaultPrevented && !a.isResearchWorkspaceOpen()) {
      historyMap(e);
      if (!e.defaultPrevented) {
        readingMap(e);
      }
    }
  };
  target.addEventListener('keydown', onKey, { signal: ac.signal });
  return { open, dispose: () => ac.abort() };
}
