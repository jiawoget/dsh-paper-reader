import type {
  DocDeleteCounts,
  DocDeletePreview,
  DocumentInfo,
  TrashedDocument
} from '../shared/types.js';
import { researchText } from './research/labels.js';
import {
  api,
  button,
  el,
  icon,
  message,
  readerLabel as t,
  toast,
  undoLabel,
  type ReaderPort
} from './ui.js';

function formatDeleteSummary(counts: DocDeleteCounts): string {
  const parts: string[] = [];
  if (counts.highlights) {
    parts.push(
      t(
        `${counts.highlights} highlight${counts.highlights === 1 ? '' : 's'}`,
        `${counts.highlights} 条高亮`
      )
    );
  }
  if (counts.notes) {
    parts.push(t(`${counts.notes} note${counts.notes === 1 ? '' : 's'}`, `${counts.notes} 条笔记`));
  }
  if (counts.chats) {
    parts.push(t(`${counts.chats} chat${counts.chats === 1 ? '' : 's'}`, `${counts.chats} 次对话`));
  }
  if (counts.reviewCells) {
    parts.push(
      t(
        `${counts.reviewCells} review cell${counts.reviewCells === 1 ? '' : 's'}`,
        `${counts.reviewCells} 项提取`
      )
    );
  }
  if (counts.resources) {
    parts.push(
      t(
        `${counts.resources} resource${counts.resources === 1 ? '' : 's'}`,
        `${counts.resources} 条资源`
      )
    );
  }
  const total =
    counts.highlights + counts.notes + counts.chats + counts.reviewCells + counts.resources;
  if (!total) {
    return t('No linked notes or marks.', '无关联笔记或标记。');
  }
  return parts.length > 1
    ? t(`${total} linked items: ${parts.join(' · ')}`, `共 ${total} 项关联：${parts.join(' · ')}`)
    : parts[0];
}

function formatDeletedAt(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) {
    return '';
  }
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(ts);
  } catch {
    return iso.slice(0, 10);
  }
}

interface TrashCallbacks {
  app: ReaderPort;
  isOpen: () => boolean;
  onToggleView: (open: boolean) => void;
  onRestored: (doc: DocumentInfo) => void;
}

export class LibraryTrashController {
  readonly toggleBtn: HTMLButtonElement;
  readonly panelEl = el('section', 'library-trash-view');
  private items: TrashedDocument[] = [];
  private readonly previewCache = new Map<string, DocDeletePreview>();
  private showing = false;

  constructor(private readonly cb: TrashCallbacks) {
    this.toggleBtn = button('', () => this.toggle(!this.showing), 'text-btn library-trash-toggle');
    this.toggleBtn.hidden = this.panelEl.hidden = true;
    this.panelEl.ariaLabel = t('Trash', '回收站');
  }
  setItems(items: TrashedDocument[]): void {
    this.items = items;
    this.syncToggle();
    if (this.showing) {
      this.renderView();
    }
  }
  isShowing(): boolean {
    return this.showing;
  }
  async refresh(): Promise<void> {
    this.setItems((await api('library.listTrash', {}).catch(() => ({ items: this.items }))).items);
  }
  clearPreview(docId: string): void {
    this.previewCache.delete(docId);
  }
  private syncToggle(): void {
    this.toggleBtn.hidden = this.items.length === 0 && !this.showing;
    this.toggleBtn.setAttribute('aria-pressed', String(this.showing));
    this.toggleBtn.replaceChildren(
      icon('trash', 14),
      t(`Trash (${this.items.length})`, `回收站 (${this.items.length})`)
    );
  }
  toggle(open: boolean): void {
    this.showing = open;
    this.panelEl.hidden = !open;
    this.cb.onToggleView(open);
    if (open) {
      this.renderView();
    } else if (!this.toggleBtn.hidden) {
      this.toggleBtn.focus({ preventScroll: true });
    }
    this.syncToggle();
  }
  async restore(docId: string, reopen = false): Promise<void> {
    const { doc } = await api('library.restore', { docId });
    this.items = this.items.filter(item => item.docId !== docId);
    this.cb.app.notifyDocumentMutated?.(doc.id);
    if (reopen) {
      await this.cb.app.navigate(doc.id);
    } else {
      await this.cb.app.refresh();
    }
    if (this.cb.isOpen()) {
      this.cb.onRestored(doc);
      this.syncToggle();
      if (this.showing && !this.items.length) {
        this.toggle(false);
      } else if (this.showing) {
        this.renderView();
      }
    }
    toast(t('Document restored.', '文档已恢复。'));
  }
  showMovedToast(docId: string, wasActive: boolean): void {
    toast(t('Moved to Trash.', '已移入回收站。'), {
      label: undoLabel(),
      run: () => this.restore(docId, wasActive)
    });
  }

  buildConfirm(opts: {
    docId: string;
    activeTag?: string;
    isConfirming: () => boolean;
    onRemoveTag?: () => Promise<void>;
    onMoveToTrash: () => Promise<void>;
    onCancel: () => void;
  }): { panel: HTMLElement; cancelBtn: HTMLButtonElement } {
    const panel = el('div', 'library-delete-panel');
    panel.setAttribute('role', 'region');
    panel.ariaLabel = t('Confirm document removal', '确认移除文档');
    const cached = this.previewCache.get(opts.docId);
    const impact = el(
      'p',
      'library-delete-impact',
      cached ? formatDeleteSummary(cached) : t('Checking linked items…', '正在统计关联数据…')
    );
    const actions = el('div', 'library-delete-actions');
    if (opts.activeTag && opts.onRemoveTag) {
      actions.append(
        button(
          t(`Remove from "${opts.activeTag}"`, `仅从「${opts.activeTag}」移出`),
          opts.onRemoveTag,
          'btn library-untag-btn'
        )
      );
    }
    const trashBtn = button(
      t('Move to Trash', '移入回收站'),
      opts.onMoveToTrash,
      'btn library-delete-confirm'
    );
    trashBtn.ariaLabel = trashBtn.title = t('Move to Trash', '移入回收站');
    const cancelBtn = button(researchText.resourceCancel(), opts.onCancel, 'btn');
    actions.append(trashBtn, cancelBtn);
    panel.append(impact, actions);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        opts.onCancel();
      }
    });
    if (!cached) {
      void api('library.deletePreview', { docId: opts.docId }).then(
        preview => {
          this.previewCache.set(opts.docId, preview);
          if (opts.isConfirming() && panel.isConnected) {
            impact.textContent = formatDeleteSummary(preview);
          }
        },
        error => {
          if (opts.isConfirming() && panel.isConnected) {
            impact.textContent = message(error);
          }
        }
      );
    }
    return { panel, cancelBtn };
  }

  private renderView(): void {
    const head = el('div', 'library-trash-head');
    head.append(
      el('h3', '', t(`Trash (${this.items.length})`, `回收站 (${this.items.length})`)),
      button(t('Back to Library', '返回资料库'), () => this.toggle(false), 'btn')
    );
    if (this.items.length) {
      const emptyWrap = el('div', 'library-trash-empty-wrap');
      const showDefault = (focus = false) => {
        const emptyBtn = button(
          t('Empty Trash', '清空回收站'),
          () => {
            const confirmBtn = button(
              t('Confirm empty', '确认清空'),
              async () => {
                await api('library.purgeTrash', {});
                this.items = [];
                this.toggle(false);
                toast(t('Trash emptied.', '已清空回收站。'));
              },
              'btn library-delete-confirm'
            );
            const cancelBtn = button(researchText.resourceCancel(), () => showDefault(true), 'btn');
            emptyWrap.replaceChildren(confirmBtn, cancelBtn);
            cancelBtn.focus({ preventScroll: true });
          },
          'btn library-delete-confirm'
        );
        emptyWrap.replaceChildren(emptyBtn);
        if (focus) {
          emptyBtn.focus({ preventScroll: true });
        }
      };
      emptyWrap.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !e.isComposing && emptyWrap.children.length > 1) {
          e.preventDefault();
          e.stopPropagation();
          showDefault(true);
        }
      });
      showDefault();
      head.append(emptyWrap);
    }
    if (!this.items.length) {
      this.panelEl.replaceChildren(
        head,
        el('p', 'library-status', t('Trash is empty.', '回收站为空。'))
      );
      return;
    }
    const list = el('div', 'library-trash-list');
    for (const item of this.items) {
      const row = el('div', 'library-trash-item');
      row.dataset.docId = item.docId;
      const main = el('div', 'library-trash-main');
      const text = el('span', 'library-row-text');
      text.append(
        el('strong', '', item.title),
        el(
          'small',
          '',
          [formatDeletedAt(item.deletedAt), formatDeleteSummary(item.counts)]
            .filter(Boolean)
            .join(' · ')
        )
      );
      main.append(icon(item.kind === 'web' ? 'globe' : 'note', 18), text);
      const actions = el('div', 'library-trash-actions');
      actions.append(
        button(
          t('Restore', '恢复'),
          () => this.restore(item.docId, false),
          'btn primary library-trash-restore'
        ),
        button(
          t('Delete permanently', '永久删除'),
          async () => {
            await api('library.purgeTrash', { docId: item.docId });
            this.items = this.items.filter(x => x.docId !== item.docId);
            this.syncToggle();
            if (!this.items.length) {
              this.toggle(false);
            } else {
              this.renderView();
            }
            toast(t('Deleted permanently.', '已永久删除。'));
          },
          'btn library-delete-confirm library-trash-purge'
        )
      );
      row.append(main, actions);
      list.append(row);
    }
    this.panelEl.replaceChildren(head, list);
  }
}
