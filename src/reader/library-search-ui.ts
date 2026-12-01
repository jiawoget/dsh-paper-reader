import { LIBRARY_PAGE_SIZE } from '../shared/library-relevance.js';
import type { DocumentInfo } from '../shared/types.js';
import {
  applyLibrarySearchError,
  applyLibrarySearchResult,
  beginLibrarySearch,
  bumpSearchSeq,
  createLibrarySearchState,
  formatGroupHeading,
  formatHitKind,
  formatSearchLiveSummary,
  removeDocsFromSearch,
  renameDocInSearch,
  summarizeLibrarySearch,
  type LibrarySearchState
} from './library-search.js';
import { createDocLink, docHref } from './library-url-state.js';
import { researchText } from './research/labels.js';
import {
  api,
  button,
  el,
  isZhLocale,
  message,
  readerLabel as t,
  toast,
  type ReaderPort
} from './ui.js';

export class LibrarySearchController {
  readonly matchesEl = el('section', 'library-search-matches');
  private state: LibrarySearchState = createLibrarySearchState();
  private timer = 0;
  private hitLimit = LIBRARY_PAGE_SIZE;

  constructor(
    private readonly opts: {
      app: ReaderPort;
      isOpen: () => boolean;
      closeDialog: () => void;
      onUpdate: () => void;
    }
  ) {
    this.matchesEl.hidden = true;
  }

  schedule(rawQuery: string, immediate = false, keepHits = false): void {
    window.clearTimeout(this.timer);
    if (!keepHits) {
      this.hitLimit = LIBRARY_PAGE_SIZE;
    }
    this.state = beginLibrarySearch(this.state, rawQuery, keepHits);
    if (this.state.phase !== 'pending') {
      return;
    }
    const { seq, query } = this.state;
    const settle = (next: LibrarySearchState) => {
      if (this.opts.isOpen() && next !== this.state) {
        this.state = next;
        this.opts.onUpdate();
      }
    };
    const run = () =>
      void api('library.search', { query }).then(
        ({ hits }) => settle(applyLibrarySearchResult(this.state, seq, hits)),
        error => settle(applyLibrarySearchError(this.state, seq, message(error)))
      );
    if (immediate) {
      run();
    } else {
      this.timer = window.setTimeout(run, 180);
    }
  }

  private refresh(rawQuery: string, keepHits: boolean): void {
    if (rawQuery.trim().length >= 2) {
      this.schedule(rawQuery, true, keepHits);
    }
  }
  onDocRenamed(docId: string, title: string, rawQuery: string): void {
    this.state = renameDocInSearch(this.state, docId, title);
    this.refresh(rawQuery, true);
  }
  onDocsDeleted(ids: string | ReadonlySet<string>, rawQuery: string): void {
    const pending = this.state.phase === 'pending';
    window.clearTimeout(this.timer);
    this.state = removeDocsFromSearch(this.state, ids);
    if (pending) {
      this.refresh(rawQuery, true);
    }
  }
  onDocRestored(rawQuery: string): void {
    this.state = bumpSearchSeq(this.state);
    this.refresh(rawQuery, false);
  }
  hide(): void {
    this.matchesEl.hidden = true;
  }
  destroy(): void {
    window.clearTimeout(this.timer);
    this.state = bumpSearchSeq(this.state);
  }

  render(
    rawQuery: string,
    eligibleIds: ReadonlySet<string>,
    shownIds: ReadonlySet<string>
  ): string {
    const query = rawQuery.trim();
    if (!query) {
      this.matchesEl.hidden = true;
      this.matchesEl.replaceChildren();
      return shownIds.size ? '' : t('No matching documents.', '没有找到符合条件的文档。');
    }
    const loc = isZhLocale() ? 'zh' : 'en';
    const errorText = this.state.phase === 'error' ? this.state.error : '';
    const summary = summarizeLibrarySearch(this.state, shownIds.size, {
      eligibleDocIds: eligibleIds,
      excludeDocIds: shownIds
    });
    this.matchesEl.replaceChildren();
    if (errorText) {
      this.matchesEl.hidden = shownIds.size === 0;
      if (!this.matchesEl.hidden) {
        this.matchesEl.append(el('p', 'library-status', errorText));
      }
      return shownIds.size === 0 ? errorText : formatSearchLiveSummary(summary, query, loc);
    }
    this.matchesEl.hidden = !summary.groups.length && !summary.pending;
    if (!summary.groups.length && summary.pending) {
      this.matchesEl.append(
        el('p', 'library-search-loading', t('Searching library…', '正在检索资料库…'))
      );
    }
    let remaining = this.hitLimit;
    let truncated = false;
    for (const group of summary.groups) {
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const visible = group.items.slice(0, remaining);
      if (visible.length < group.items.length) {
        truncated = true;
      }
      remaining -= visible.length;
      this.matchesEl.append(
        el('h3', 'library-matches-title', formatGroupHeading(group.kind, group.items.length, loc))
      );
      for (const hit of visible) {
        const anchor = group.kind === 'page' ? '' : 'anchor' in hit ? hit.anchor || '' : '';
        const quote = group.kind === 'page' ? '' : 'quote' in hit ? hit.quote || '' : '';
        const row = createDocLink(
          docHref(hit.docId, hit.page, anchor, quote),
          'doc-row library-search-hit',
          async () => {
            if (group.kind === 'page') {
              await this.opts.app.navigate(hit.docId, hit.page);
            } else {
              await this.opts.app.navigate(hit.docId, hit.page, anchor, quote);
              if (group.kind === 'note') {
                this.opts.app.showNotebook();
              }
            }
            this.opts.closeDialog();
          }
        );
        row.dataset.docId = hit.docId;
        const badge = el('span', 'library-hit-kind', formatHitKind(group.kind, loc));
        badge.dataset.kind = group.kind;
        const text = el('span', 'library-row-text');
        text.append(
          el(
            'strong',
            '',
            hit.docTitle + (hit.page ? ' · ' + t('p. ' + hit.page, '第 ' + hit.page + ' 页') : '')
          ),
          el('small', '', hit.snippet)
        );
        row.append(badge, text);
        this.matchesEl.append(row);
      }
    }
    if (truncated) {
      const pager = el('div', 'library-pager');
      pager.append(
        button(
          researchText.triageShowMore(LIBRARY_PAGE_SIZE),
          () => {
            const nextIdx = this.hitLimit;
            this.hitLimit += LIBRARY_PAGE_SIZE;
            this.opts.onUpdate();
            const hits = this.matchesEl.querySelectorAll<HTMLElement>('.library-search-hit');
            hits[nextIdx]?.focus({ preventScroll: true });
          },
          'btn library-search-more'
        )
      );
      this.matchesEl.append(pager);
    }
    return formatSearchLiveSummary(summary, query, loc);
  }
}

export function buildLibraryRenameForm(
  doc: DocumentInfo,
  onSaved: (title: string) => void,
  onCancel: () => void
): { form: HTMLFormElement; input: HTMLInputElement } {
  const form = el('form', 'library-rename');
  const rowEl = el('div', 'library-rename-row');
  const input = el('input', 'search');
  const errId = 'library-rename-err-' + doc.id;
  const errEl = el('p', 'library-rename-error');
  errEl.id = errId;
  errEl.setAttribute('role', 'alert');
  errEl.hidden = true;
  form.noValidate = true;
  input.name = 'documentTitle';
  input.autocomplete = 'off';
  input.value = doc.title;
  input.maxLength = 250;
  input.required = true;
  input.ariaLabel = input.placeholder = t('Document title', '文档标题');
  const save = el('button', 'btn primary', t('Save', '保存'));
  save.type = 'submit';
  const cancel = button(t('Cancel', '取消'), onCancel);
  const setErr = (msg: string) => {
    errEl.textContent = msg;
    errEl.hidden = !msg;
    if (msg) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', errId);
    } else {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
  };
  input.addEventListener('input', () => {
    if (!errEl.hidden && input.value.trim()) {
      setErr('');
    }
  });
  form.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  });
  form.onsubmit = async event => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) {
      setErr(t('Title cannot be empty.', '文档标题不能为空。'));
      input.focus();
      errEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    setErr('');
    save.disabled = true;
    try {
      onSaved((await api('library.rename', { id: doc.id, title })).doc.title);
    } catch (error) {
      toast(message(error));
      save.disabled = false;
    }
  };
  rowEl.append(input, save, cancel);
  form.append(rowEl, errEl);
  return { form, input };
}
