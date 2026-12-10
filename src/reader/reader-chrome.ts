import type { DocumentInfo } from '../shared/types.js';
import { formatCompactAuthors, formatFullAuthors } from '../shared/citation-authors.js';
import { abstractOnlyLabel } from './abstract-attach.js';
import { showSectionControls } from './book-navigation.js';
import { initSkipLink, isTouchOrNarrowViewport } from './shell-a11y.js';
import { notifySkinPage } from './skin/host.js';
import { bindPopoverLifecycle } from './ui-kit/floating.js';
import {
  byId,
  el,
  icon,
  message,
  readerLabel as label,
  syncTheme,
  toast,
  type Glyph
} from './ui.js';

interface ReaderChromeHooks {
  getPage: () => number;
  onJumpPage: (page: number) => Promise<void>;
  onStepPage: (step: -1 | 1) => Promise<void>;
  onToggleSidebar: (tab: 'contents' | 'notes') => void;
  onCapture: () => void;
  onOpenLibrary: () => Promise<void>;
  onCloseMenu: () => void;
}
export const openLibraryLabel = () => label('Open library', '打开资料库');

export function initReaderChrome(hooks: ReaderChromeHooks): {
  click: (id: string, fn: () => unknown) => void;
  openPageJump: () => boolean;
} {
  document.documentElement.lang = /^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en';
  syncTheme();
  initSkipLink(label('Skip to content', '跳到正文'));
  const click = (id: string, fn: () => unknown) =>
    byId(id).addEventListener('click', () => {
      void Promise.resolve()
        .then(fn)
        .catch(error => toast(message(error)));
    });
  const glyphs: Record<string, Glyph> = {
    library: 'library',
    prev: 'back',
    next: 'next',
    more: 'more',
    mobileRail: 'book',
    closeRail: 'close',
    closeDialog: 'close',
    closeShortcuts: 'close'
  };
  for (const [id, name] of Object.entries(glyphs)) {
    byId(id).append(icon(name));
  }
  for (const [sel, en, zh] of [
    ['.workspace', 'Reading area', '阅读区'],
    ['.toolbar', 'Reading tools', '阅读工具'],
    ['.reader-mode-switch', 'Reading mode', '阅读模式']
  ] as const) {
    document.querySelector<HTMLElement>(sel)!.ariaLabel = label(en, zh);
  }
  for (const [id, en, zh, withTitle] of [
    ['menu', 'Reader actions', '更多菜单'],
    ['pageJump', 'Go to page', '跳转到页码'],
    ['paperScroll', 'Document pages', '文档页面'],
    ['pageSplit', 'Resize original and translation', '调整原文与译文宽度', true],
    ['selectionDock', 'Passage workspace', '选段工具区'],
    ['notesSplit', 'Resize notes', '调整笔记宽度', true],
    ['rail', 'Reading notes', '阅读笔记'],
    ['notebookPose', 'Notes position', '笔记位置', true],
    ['card', 'Selection card', '选区卡片'],
    ['closeShortcuts', 'Close keyboard shortcuts', '关闭快捷键帮助', true],
    ['closeDialog', 'Close dialog', '关闭窗口'],
    ['closeRail', 'Close notes', '关闭笔记', true],
    ['prev', 'Previous page', '上一页'],
    ['next', 'Next page', '下一页'],
    ['pageCount', 'Go to page', '跳转到页码', true],
    ['more', 'More actions', '更多操作']
  ] as const) {
    const node = byId(id);
    node.ariaLabel = label(en, zh);
    if (withTitle) {
      node.title = node.ariaLabel;
    }
  }
  for (const [sel, en, zh] of [
    ['#loading', 'Opening document…', '正在打开文档…'],
    ['#shortcutsTitle', 'Keyboard shortcuts', '快捷键'],
    ['#contentsTab', 'Contents', '目录'],
    ['#notebookHandle', 'Notes', '笔记'],
    ['#annotationsTab', 'Marks', '标记'],
    ['#notesTab', 'Notes', '笔记'],
    ['#refsTab', 'Reference', '文献'],
    ['#pageJump label', 'Page number', '页码'],
    ['#pageJump button[type="submit"]', 'Go', '跳转'],
    ['#originalMode .mode-full', 'Original', '原文'],
    ['#originalMode .mode-compact', 'Orig', '原文'],
    ['#parallel .mode-wide', 'Bilingual', '双语对照'],
    ['#parallel .mode-narrow', 'Bilingual', '双语'],
    ['#translationOnly .mode-full', 'Translation', '译文'],
    ['#translationOnly .mode-compact', 'Trans', '译文'],
    ['#parallel .mode-compact', 'Both', '双语']
  ] as const) {
    document.querySelector<HTMLElement>(sel)!.textContent = label(en, zh);
  }
  byId('library').append(el('span', '', label('Library', '资料库')));
  byId('library').ariaLabel = byId('library').title = openLibraryLabel();
  const contents = byId('contentsToggle');
  contents.replaceChildren(icon('contents'), el('span', '', label('Contents', '目录')));
  contents.ariaLabel = label('Contents', '目录');
  byId('contentsTab').parentElement!.ariaLabel = label('Reading sidebar', '阅读侧边栏');
  click('contentsToggle', () => hooks.onToggleSidebar('contents'));
  click('mobileRail', () => hooks.onToggleSidebar('notes'));
  for (const [id, step, name] of [
    ['previousSection', -1, label('Previous section', '上一节')],
    ['nextSection', 1, label('Next section', '下一节')]
  ] as const) {
    const control = byId(id);
    control.ariaLabel = control.title = name;
    control.append(icon(step < 0 ? 'back' : 'next'));
    click(id, () => hooks.onStepPage(step));
  }
  byId('mobileRail').append(el('span', '', label('Notes', '笔记')));
  byId('captureRegion').append(icon('capture'), el('span', 'capture-label'));
  click('captureRegion', () => hooks.onCapture());
  const display = byId<HTMLSelectElement>('highlightDisplay');
  display.ariaLabel = label('Highlight display', '高亮显示');
  display.closest('label')!.querySelector('span')!.textContent = label('Highlights', '高亮');
  display.options[0].text = label('In Notes', '随笔记显示');
  display.options[1].text = label('In Marks only', '仅在标记中显示');
  byId('parallel').prepend(icon('columns', 14));
  const [sourceHead, targetHead] = document.querySelectorAll<HTMLElement>('.headings b');
  if (sourceHead) {
    sourceHead.textContent = label('Original', '原文');
  }
  if (targetHead) {
    targetHead.textContent = label('Translation', '译文');
  }
  click('library', () => hooks.onOpenLibrary());
  click('prev', () => hooks.onStepPage(-1));
  click('next', () => hooks.onStepPage(1));
  const jump = byId<HTMLFormElement>('pageJump');
  const pageCountBtn = byId<HTMLButtonElement>('pageCount');
  const input = byId<HTMLInputElement>('pageNumber');
  bindPopoverLifecycle(pageCountBtn, jump, {
    placement: 'bottom-start',
    offset: 6,
    padding: 8,
    syncAriaExpanded: false,
    onBeforeOpen: () => {
      input.value = String(hooks.getPage());
    },
    onOpen: () => {
      if (!isTouchOrNarrowViewport()) {
        input.focus({ preventScroll: true });
        input.select();
      }
    }
  });
  const openPageJump = (): boolean => {
    if (pageCountBtn.disabled || Boolean(pageCountBtn.closest('[hidden]'))) {
      return false;
    }
    jump.showPopover();
    input.focus({ preventScroll: true });
    input.select();
    return true;
  };
  jump.addEventListener('submit', event => {
    event.preventDefault();
    jump.hidePopover();
    void hooks.onJumpPage(input.valueAsNumber).catch(error => toast(message(error)));
  });
  window.addEventListener('resize', () => {
    if (jump.matches(':popover-open')) {
      jump.hidePopover();
    }
    if (!byId('menu').hidden) {
      hooks.onCloseMenu();
    }
  });
  return { click, openPageJump };
}

export const SIDEBAR_TABS = {
  contentsTab: 'contents',
  notesTab: 'notes',
  annotationsTab: 'marks',
  refsTab: 'reference'
} as const;
export type SidebarTab = (typeof SIDEBAR_TABS)[keyof typeof SIDEBAR_TABS];

function nextTabIndex(key: string, index: number, length: number): number {
  if (key === 'Home') {
    return 0;
  }
  if (key === 'End') {
    return length - 1;
  }
  return (index + (key === 'ArrowRight' ? 1 : -1) + length) % length;
}

function docMetaText(doc: DocumentInfo, page: number): string {
  const section = doc.book?.sections[page - 1];
  if (section) {
    return section.title;
  }
  const compactAuthors = formatCompactAuthors(doc.authors, doc.authorList);
  if (compactAuthors) {
    return [compactAuthors, doc.venue].filter(Boolean).join(' · ');
  }
  return doc.kind === 'web' && doc.url ? new URL(doc.url).hostname : '';
}

function sourceInfoText(doc: DocumentInfo): string {
  if (doc.book) {
    return label('Book section', '书籍小节');
  }
  if (doc.kind === 'abstract') {
    return abstractOnlyLabel();
  }
  return doc.kind === 'web' ? label('Web article', '网页文章') : 'PDF';
}

export function bindSidebarTabs(
  click: (id: string, fn: () => unknown) => void,
  onSelect: (tab: SidebarTab) => void
): void {
  const tabs = Object.keys(SIDEBAR_TABS) as (keyof typeof SIDEBAR_TABS)[];
  for (const [index, id] of tabs.entries()) {
    click(id, () => onSelect(SIDEBAR_TABS[id]));
    byId(id).addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        return;
      }
      event.preventDefault();
      const target = byId(tabs[nextTabIndex(event.key, index, tabs.length)]);
      target.click();
      target.focus();
    });
  }
}

export function syncSidebarToggleButtons(notebookOpen: boolean, contents: boolean): void {
  const notes = notebookOpen && !contents;
  const navOpen = notebookOpen && contents;
  const toggle = byId('mobileRail');
  toggle.ariaLabel = notes ? label('Hide notes', '收起笔记') : label('Show notes', '打开笔记');
  toggle.title = toggle.ariaLabel + ' (N)';
  toggle.setAttribute('aria-expanded', String(notes));
  const nav = byId('contentsToggle');
  nav.title =
    (navOpen ? label('Hide contents', '收起目录') : label('Show contents', '打开目录')) + ' (C)';
  nav.setAttribute('aria-expanded', String(navOpen));
}

export function syncSidebarChrome(tab: SidebarTab, body: HTMLElement): boolean {
  const contents = tab === 'contents';
  byId('contentsPanel').hidden = !contents;
  body.hidden = contents;
  const activeTabId =
    Object.entries(SIDEBAR_TABS).find(([, entry]) => entry === tab)?.[0] ?? 'notesTab';
  byId('notebookHandle').textContent = byId(activeTabId).textContent;
  byId('rail').ariaLabel = contents
    ? label('Contents', '目录')
    : label('Reading notes', '阅读笔记');
  byId('closeRail').ariaLabel = byId('closeRail').title = contents
    ? label('Close contents', '关闭目录')
    : label('Close notes', '关闭笔记');
  byId('notebookPose').ariaLabel = byId('notebookPose').title = contents
    ? label('Sidebar position', '侧边栏位置')
    : label('Notes position', '笔记位置');
  for (const [id, entry] of Object.entries(SIDEBAR_TABS)) {
    const buttonEl = byId(id);
    const selected = tab === entry;
    buttonEl.setAttribute('aria-selected', String(selected));
    buttonEl.tabIndex = selected ? 0 : -1;
    if (selected && !contents) {
      body.setAttribute('aria-labelledby', id);
    }
  }
  return contents;
}

export function syncDocumentHeader(doc: DocumentInfo, page: number, pdfPages?: number): void {
  document.title = doc.title + ' · Paper Reader';
  byId('docTitle').textContent = doc.title;
  const section = doc.book?.sections[page - 1];
  const fullAuthors = formatFullAuthors(doc.authors, doc.authorList);
  byId('docMeta').textContent = docMetaText(doc, page);
  byId('docMeta').title = section
    ? section.chapterTitle + ' · ' + section.title
    : [fullAuthors, doc.venue].filter(Boolean).join(' · ');
  byId('sourceInfo').textContent = sourceInfoText(doc);
  byId('pageCount').closest<HTMLElement>('.page-navigation')!.hidden = !pdfPages;
  showSectionControls(doc, page);
  const pages = pdfPages || 1;
  const count = byId<HTMLButtonElement>('pageCount');
  count.textContent = page + ' / ' + pages;
  count.ariaLabel = label(
    'Go to page, current page ' + page + ' of ' + pages,
    '跳转到页码，当前第 ' + page + ' / ' + pages + ' 页'
  );
  count.disabled = pages === 1;
  byId<HTMLInputElement>('pageNumber').max = String(pages);
  byId('pageLimit').textContent = label('of ' + pages, '/ ' + pages);
  byId<HTMLButtonElement>('prev').disabled = page <= 1;
  byId<HTMLButtonElement>('next').disabled = page >= pages;
  notifySkinPage({ docId: doc.id, page, pages });
}
