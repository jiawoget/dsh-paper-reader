import {
  isHumanVerified,
  type ExtractionCell,
  type ReviewDecision
} from '../../shared/review-types.js';
import { collectLibraryTags } from '../../shared/tags.js';
import type { DocMeta, DocumentInfo, TopicRecord } from '../../shared/types.js';
import { mountDocResourcesPanel } from '../doc-resources-panel.js';
import { closeTagPopover, mountTagPicker } from '../tag-picker.js';
import { api, el, message, readerLabel as t } from '../ui.js';
import { researchIcon, type ResearchIconName } from './icons.js';
import { researchText, researchViewName } from './labels.js';
import {
  reviewCellDraftKey,
  type ReviewCellDraft,
  type ReviewCellDraftStore
} from './review-cell-drafts.js';
import {
  canHumanVerify,
  coverageLabel,
  decisionLabel,
  evidenceLinkInfo,
  humanStatusInfo,
  quoteStatusInfo,
  type EvidenceLinkInfo
} from './review-cell-status.js';
import { bindEsc, closeIconBtn } from './review-column-picker.js';

export type ReviewPaperAction = 'read' | 'ask-ai' | 'citations' | 'citation-map';
interface InspectorTarget {
  tableId: string;
  doc: DocumentInfo;
  colId: string;
  colLabel: string;
  isScreening: boolean;
  cell?: ExtractionCell;
}
interface InspectorCallbacks {
  drafts: ReviewCellDraftStore;
  onClose: () => void;
  onSaveOverride: (
    docId: string,
    colId: string,
    value: string,
    reasoning?: string
  ) => Promise<void>;
  onToggleHumanVerify: (docId: string, colId: string, humanVerified: boolean) => Promise<void>;
  onDraftChange?: (docId: string, colId: string, saved?: boolean) => void;
  onRetry: (docId: string, colId: string) => Promise<void>;
  onJump: (docId: string, page: number, quote?: string) => void;
  onPaperAction?: (action: ReviewPaperAction, doc: DocumentInfo) => void;
  onAttachPaperHead?: (el: HTMLElement, doc: DocumentInfo) => void;
  aiConfigured?: () => boolean;
  onTagsUpdated?: (docId: string, meta: DocMeta) => void;
}
const normalizeDecision = (raw?: string): ReviewDecision => {
  const v = raw?.toLowerCase();
  return v === 'yes' || v === 'no' || v === 'maybe' ? v : 'maybe';
};
const baselineFor = (target: InspectorTarget) =>
  target.isScreening
    ? { value: normalizeDecision(target.cell?.value), reasoning: target.cell?.reasoning ?? '' }
    : { value: target.cell?.value ?? '' };
const PAPER_ACTIONS: readonly {
  key: ReviewPaperAction;
  icon: ResearchIconName;
  label: () => string;
}[] = [
  { key: 'read', icon: 'read', label: () => researchText.readMode() },
  { key: 'ask-ai', icon: 'ask-ai', label: () => researchText.askAi() },
  { key: 'citations', icon: 'citations', label: () => researchViewName('citations') },
  { key: 'citation-map', icon: 'citation-map', label: () => researchViewName('citation-map') }
];

export class ReviewTableInspector {
  readonly backdrop = el('div', 'rt-insp-backdrop');
  readonly root = el('aside', 'rt-inspector');
  private readonly headEl = el('div', 'rt-insp-head');
  private readonly titleEl = el('h2', 'rt-insp-title');
  private readonly subEl = el('div', 'rt-insp-sub');
  private readonly cellBody = el('div', 'rt-insp-body');
  private readonly cellFoot = el('div', 'rt-insp-foot');
  private readonly paperBody = el('div', 'rt-insp-body rt-insp-paper-body');
  private readonly paperFoot = el('div', 'rt-insp-foot');
  private readonly statusRow = el('div', 'rt-insp-status');
  private readonly verifyRow = el('div', 'rt-insp-verify-row');
  private readonly humanBadge = el('span', 'rt-badge');
  private readonly verifyBtn = el('button', 'btn rt-insp-verify-btn');
  private readonly quotePageEl = el('span', 'rt-insp-page');
  private readonly quoteEl = el('blockquote', 'rt-insp-quote');
  private readonly reasonEl = el('p', 'rt-insp-reason');
  private readonly valueArea = el('textarea', 'rt-insp-textarea');
  private readonly decSelect = el('select', 'rt-select rt-insp-dec');
  private readonly reasonIn = el('input', 'search rt-insp-reason-in');
  private readonly draftBadge = el('span', 'rt-draft-badge', researchText.reviewDraftUnsaved());
  private readonly errRow = el('div', 'rt-insp-error');
  private readonly errTextEl = el('span', 'rt-insp-err-text');
  private readonly errRetryBtn = el(
    'button',
    'btn rt-insp-err-retry',
    researchText.reviewDraftRetry()
  );
  private readonly saveBtn = el(
    'button',
    'btn primary rt-insp-save',
    t('Save override', '保存覆写')
  );
  private readonly discardBtn = el(
    'button',
    'btn rt-insp-discard',
    researchText.reviewDraftDiscard()
  );
  private readonly jumpLink = el('a', 'btn primary rt-insp-jump');
  private readonly retryBtn = el('button', 'btn rt-insp-retry', t('Retry cell', '重抽此格'));
  private readonly paperTagsSec = el('section', 'rt-insp-sec');
  private readonly paperTagsEl = el('div', 'rt-insp-tags');
  private readonly paperResSec = el('div', 'rt-insp-res');
  private readonly paperAbsEl = el('p', 'rt-insp-abstract');
  private readonly paperAbsErr = el('div', 'rt-insp-abs-error');
  private readonly paperAbsErrText = el('span', 'rt-insp-err-text');
  private readonly paperAbsRetryBtn = el(
    'button',
    'btn rt-insp-abs-retry',
    researchText.reviewDraftRetry()
  );
  private readonly paperReadBtn = el(
    'button',
    'btn primary rt-insp-open',
    `${researchText.openInReader()} ↗`
  );
  private readonly drafts: ReviewCellDraftStore;
  private readonly paperAbsCache = new Map<string, string | null>();
  private target: InspectorTarget | null = null;
  private paperDoc: DocumentInfo | null = null;
  private linkInfo: EvidenceLinkInfo | null = null;
  private busy = false;
  private verifying = false;
  private valError = false;
  private paperAbsSeq = 0;

  constructor(private readonly cb: InspectorCallbacks) {
    this.drafts = cb.drafts;
    this.backdrop.hidden = this.root.hidden = true;
    this.backdrop.addEventListener('click', () => this.close());
    bindEsc(this.root, () => this.close());
    this.root.setAttribute('aria-label', t('Evidence Inspector', 'Evidence 证据核验'));
    const headText = el('div', 'rt-insp-head-text');
    headText.append(this.titleEl, this.subEl);
    this.headEl.append(
      headText,
      closeIconBtn('rt-insp-close', t('Close panel', '关闭侧栏'), () => this.close())
    );
    this.verifyBtn.type = 'button';
    this.verifyBtn.addEventListener('click', () => {
      void this.toggleHumanVerify();
    });
    this.verifyRow.append(this.humanBadge, this.verifyBtn);
    const qHead = el('div', 'rt-insp-sec-head');
    const qSec = el('section', 'rt-insp-sec');
    const rSec = el('section', 'rt-insp-sec');
    const form = el('form', 'rt-insp-edit');
    qHead.append(el('span', 'rt-insp-label', t('Verbatim Quote', '原文引句')), this.quotePageEl);
    qSec.append(qHead, this.quoteEl);
    rSec.append(el('span', 'rt-insp-label', t('Reasoning', '判断依据')), this.reasonEl);
    this.valueArea.rows = 3;
    this.valueArea.ariaLabel = t('Manual override value', '人工覆写内容');
    this.valueArea.placeholder = t('Edit extracted value…', '编辑提取内容…');
    this.decSelect.ariaLabel = t('Screening decision', '筛选结论');
    for (const d of ['yes', 'maybe', 'no'] as const) {
      this.decSelect.append(new Option(decisionLabel(d), d));
    }
    this.reasonIn.type = 'text';
    this.reasonIn.ariaLabel = t('Override note', '覆写说明');
    this.reasonIn.placeholder = t('Optional note…', '可选说明…');
    this.draftBadge.hidden =
      this.errRow.hidden =
      this.errRetryBtn.hidden =
      this.discardBtn.hidden =
        true;
    this.errRow.setAttribute('role', 'alert');
    this.errTextEl.id = 'rtInspErr';
    this.errRetryBtn.type = this.discardBtn.type = 'button';
    this.saveBtn.type = 'submit';
    this.errRetryBtn.addEventListener('click', () => {
      void this.submitOverride();
    });
    this.discardBtn.addEventListener('click', () => this.discardCurrent());
    this.errRow.append(this.errTextEl, this.errRetryBtn);
    const editHead = el('div', 'rt-insp-edit-head');
    const editActions = el('div', 'rt-insp-edit-actions');
    editHead.append(
      el('span', 'rt-insp-label', t('✎ Manual override', '✎ 人工覆写')),
      this.draftBadge
    );
    editActions.append(this.saveBtn, this.discardBtn);
    form.append(editHead, this.decSelect, this.reasonIn, this.valueArea, this.errRow, editActions);
    this.valueArea.addEventListener('input', () => this.recordDraft());
    this.decSelect.addEventListener('change', () => this.recordDraft());
    this.reasonIn.addEventListener('input', () => this.recordDraft());
    form.addEventListener('submit', e => {
      e.preventDefault();
      void this.submitOverride();
    });
    this.cellBody.append(this.statusRow, this.verifyRow, qSec, rSec, form);
    this.retryBtn.type = this.paperReadBtn.type = 'button';
    this.jumpLink.addEventListener('click', e => {
      if (
        !this.target ||
        !this.linkInfo ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      ) {
        return;
      }
      e.preventDefault();
      this.cb.onJump(this.target.doc.id, this.linkInfo.page, this.linkInfo.quote);
    });
    this.retryBtn.addEventListener('click', () => {
      if (this.target && !this.busy) {
        void this.cb.onRetry(this.target.doc.id, this.target.colId);
      }
    });
    this.cellFoot.append(this.jumpLink, this.retryBtn);
    const actSec = el('section', 'rt-insp-sec');
    const actRow = el('div', 'rt-paper-actions');
    actRow.setAttribute('role', 'group');
    actRow.ariaLabel = researchText.paperQuickActions();
    for (const def of PAPER_ACTIONS) {
      const btn = el('button', 'btn rt-paper-action');
      btn.type = 'button';
      btn.dataset.action = def.key;
      btn.append(researchIcon(def.icon, 18), el('span', '', def.label()));
      btn.addEventListener('click', () => {
        if (this.paperDoc) {
          this.cb.onPaperAction?.(def.key, this.paperDoc);
        }
      });
      actRow.append(btn);
    }
    actSec.append(el('span', 'rt-insp-label', researchText.paperQuickActions()), actRow);
    this.paperTagsSec.append(
      el('span', 'rt-insp-label', researchText.tagsHeading()),
      this.paperTagsEl
    );
    const absSec = el('section', 'rt-insp-sec');
    this.paperAbsErr.hidden = true;
    this.paperAbsErr.setAttribute('role', 'alert');
    this.paperAbsRetryBtn.type = 'button';
    this.paperAbsRetryBtn.addEventListener('click', () => {
      if (this.paperDoc) {
        this.loadPaperAbstract(this.paperDoc, true);
      }
    });
    this.paperAbsErr.append(this.paperAbsErrText, this.paperAbsRetryBtn);
    absSec.append(
      el('span', 'rt-insp-label', researchText.abstractHeading()),
      this.paperAbsEl,
      this.paperAbsErr
    );
    this.paperBody.append(actSec, this.paperTagsSec, this.paperResSec, absSec);
    this.paperReadBtn.addEventListener('click', () => {
      if (this.paperDoc) {
        this.cb.onPaperAction?.('read', this.paperDoc);
      }
    });
    this.paperFoot.append(this.paperReadBtn);
    this.paperBody.hidden = this.paperFoot.hidden = true;
    this.root.append(this.headEl, this.cellBody, this.cellFoot, this.paperBody, this.paperFoot);
  }

  private currentKey(): string | null {
    return this.target
      ? reviewCellDraftKey(this.target.tableId, this.target.doc.id, this.target.colId)
      : null;
  }
  private currentDraft(): ReviewCellDraft | undefined {
    const k = this.currentKey();
    return k ? this.drafts.getDraft(k) : undefined;
  }
  private snapshot(target: InspectorTarget) {
    const base = baselineFor(target);
    return target.isScreening
      ? {
          value: this.decSelect.value,
          reasoning: this.reasonIn.value,
          baselineValue: base.value,
          baselineReasoning: base.reasoning
        }
      : { value: this.valueArea.value, baselineValue: base.value };
  }
  private recordDraft(): void {
    if (!this.target) {
      return;
    }
    this.valError = false;
    this.drafts.setDraft(this.currentKey()!, this.snapshot(this.target));
    this.syncDraftUi();
    this.cb.onDraftChange?.(this.target.doc.id, this.target.colId, false);
  }
  private discardCurrent(): void {
    if (!this.target) {
      return;
    }
    const { doc, colId, isScreening } = this.target;
    const base = baselineFor(this.target);
    this.valError = false;
    this.drafts.discard(this.currentKey()!);
    if (isScreening) {
      this.decSelect.value = base.value;
      this.reasonIn.value = base.reasoning ?? '';
    } else {
      this.valueArea.value = base.value;
    }
    this.syncDraftUi();
    this.cb.onDraftChange?.(doc.id, colId, false);
  }
  private syncDraftUi(): void {
    const key = this.currentKey();
    const draft = this.currentDraft();
    const dirty = Boolean(key && this.drafts.isDirty(key));
    const errMsg = this.valError ? researchText.reviewDraftEmptyError() : (draft?.error ?? '');
    this.draftBadge.hidden = this.discardBtn.hidden = !dirty;
    this.errRow.hidden = !errMsg;
    this.errTextEl.textContent = errMsg;
    this.errRetryBtn.hidden = this.valError || !draft?.error;
    this.valueArea.removeAttribute('aria-invalid');
    this.valueArea.removeAttribute('aria-describedby');
    this.decSelect.removeAttribute('aria-describedby');
    if (this.valError) {
      this.valueArea.setAttribute('aria-invalid', 'true');
    }
    if (errMsg && this.target) {
      (this.target.isScreening ? this.decSelect : this.valueArea).setAttribute(
        'aria-describedby',
        this.errTextEl.id
      );
    }
    const saving = Boolean(draft?.saving);
    this.saveBtn.disabled =
      this.errRetryBtn.disabled =
      this.retryBtn.disabled =
      this.verifyBtn.disabled =
        this.busy || saving || this.verifying;
    this.discardBtn.disabled = this.busy;
  }
  private async toggleHumanVerify(): Promise<void> {
    if (
      !this.target ||
      this.busy ||
      this.verifying ||
      !canHumanVerify(this.target.cell, this.target.doc.kind)
    ) {
      return;
    }
    const { doc, colId, cell } = this.target;
    const next = !isHumanVerified(cell);
    this.verifying = true;
    this.syncDraftUi();
    try {
      await this.cb.onToggleHumanVerify(doc.id, colId, next);
    } finally {
      this.verifying = false;
      this.syncDraftUi();
    }
  }
  private async submitOverride(): Promise<void> {
    if (!this.target || this.busy) {
      return;
    }
    const { doc, colId, isScreening } = this.target;
    const key = this.currentKey()!;
    if (this.drafts.getDraft(key)?.saving) {
      return;
    }
    const snap = this.snapshot(this.target);
    const val = isScreening ? snap.value : snap.value.trim();
    if (!val) {
      this.valError = true;
      this.syncDraftUi();
      this.valueArea.focus({ preventScroll: true });
      return;
    }
    const sendReason = isScreening ? snap.reasoning?.trim() || undefined : undefined;
    this.valError = false;
    const saveSeq = this.drafts.beginSave(key, snap);
    this.syncDraftUi();
    try {
      await this.cb.onSaveOverride(doc.id, colId, val, sendReason);
      this.drafts.commitSave(key, saveSeq, {
        value: val,
        ...(isScreening ? { reasoning: sendReason ?? '' } : {})
      });
      this.cb.onDraftChange?.(doc.id, colId, true);
    } catch (err) {
      this.drafts.failSave(key, saveSeq, message(err));
      this.cb.onDraftChange?.(doc.id, colId, false);
    }
    if (this.currentKey() === key) {
      this.syncDraftUi();
    }
  }

  private setPaperAbstract(state: 'loading' | 'ready' | 'empty' | 'error', text = ''): void {
    this.paperAbsEl.dataset.state = state;
    this.paperAbsEl.hidden = state === 'error';
    this.paperAbsEl.classList.toggle('is-muted', state === 'loading' || state === 'empty');
    if (state === 'loading') {
      this.paperAbsEl.setAttribute('aria-busy', 'true');
    } else {
      this.paperAbsEl.removeAttribute('aria-busy');
    }
    this.paperAbsEl.textContent =
      state === 'loading'
        ? researchText.abstractLoading()
        : state === 'empty'
          ? researchText.noAbstract()
          : text;
    this.paperAbsErr.hidden = state !== 'error';
    if (state === 'error') {
      this.paperAbsErrText.textContent = researchText.abstractLoadFailed();
    }
  }
  private loadPaperAbstract(doc: DocumentInfo, force = false): void {
    const seq = ++this.paperAbsSeq;
    const key = `${doc.id}:${doc.kind}`;
    const inline = doc.abstract?.trim();
    if (!force && inline) {
      this.paperAbsCache.set(key, inline);
      this.setPaperAbstract('ready', inline);
      return;
    }
    if (!force && this.paperAbsCache.has(key)) {
      const cached = this.paperAbsCache.get(key);
      if (cached) {
        doc.abstract = cached;
        this.setPaperAbstract('ready', cached);
      } else {
        this.setPaperAbstract('empty');
      }
      return;
    }
    this.setPaperAbstract('loading');
    void api('library.abstract', { docId: doc.id }).then(
      res => {
        if (seq !== this.paperAbsSeq || this.paperDoc?.id !== doc.id) {
          return;
        }
        const text = res.abstract?.trim() || null;
        this.paperAbsCache.set(key, text);
        if (text) {
          doc.abstract = text;
          this.setPaperAbstract('ready', text);
        } else {
          this.setPaperAbstract('empty');
        }
      },
      () => {
        if (seq !== this.paperAbsSeq || this.paperDoc?.id !== doc.id) {
          return;
        }
        this.setPaperAbstract('error');
      }
    );
  }

  isOpen(): boolean {
    return (this.target !== null || this.paperDoc !== null) && !this.root.hidden;
  }
  setBusy(busy: boolean): void {
    this.busy = busy;
    this.syncDraftUi();
  }
  close(): void {
    closeTagPopover();
    ++this.paperAbsSeq;
    if (!this.target && !this.paperDoc && this.root.hidden) {
      return;
    }
    this.valError = false;
    this.target = null;
    this.paperDoc = null;
    this.linkInfo = null;
    this.backdrop.hidden = this.root.hidden = true;
    this.cb.onClose();
  }
  show(target: InspectorTarget): void {
    closeTagPopover();
    ++this.paperAbsSeq;
    const prevKey = this.currentKey();
    const nextKey = reviewCellDraftKey(target.tableId, target.doc.id, target.colId);
    if (prevKey !== nextKey) {
      this.valError = false;
    }
    this.target = target;
    this.paperDoc = null;
    this.backdrop.hidden = this.root.hidden = false;
    this.cellBody.hidden = this.cellFoot.hidden = false;
    this.paperBody.hidden = this.paperFoot.hidden = true;
    this.root.setAttribute('aria-label', t('Evidence Inspector', 'Evidence 证据核验'));
    const { doc, cell, colLabel, isScreening } = target;
    const qStatus = quoteStatusInfo(cell, doc.kind);
    const hStatus = humanStatusInfo(cell);
    const link = evidenceLinkInfo(doc, cell);
    this.linkInfo = link;
    this.titleEl.textContent = doc.paperTitle || doc.title;
    this.subEl.replaceChildren(
      el('span', 'rt-insp-col', colLabel),
      el(
        'span',
        `rt-src-badge ${doc.kind === 'abstract' ? 'is-abstract' : 'is-pdf'}`,
        coverageLabel(doc.kind)
      )
    );
    this.statusRow.replaceChildren(el('span', `rt-badge is-${qStatus.kind}`, qStatus.text));
    if (cell?.sourceKind === 'abstract' && doc.kind !== 'abstract') {
      this.statusRow.append(
        el('span', 'rt-stale-note', t('From abstract — PDF attached', '源自摘要，已附加 PDF'))
      );
    }
    const verifiable = canHumanVerify(cell, doc.kind);
    this.verifyRow.hidden = !verifiable;
    if (verifiable) {
      this.humanBadge.className = `rt-badge ${hStatus.verified ? 'is-human-verified' : 'is-empty'}`;
      this.humanBadge.textContent = hStatus.text;
      this.verifyBtn.textContent = hStatus.verified
        ? researchText.reviewUnverifyAction()
        : researchText.reviewVerifyAction();
      this.verifyBtn.setAttribute('aria-pressed', String(hStatus.verified));
      this.verifyBtn.title = hStatus.verified
        ? researchText.reviewUnverifyHint()
        : researchText.reviewVerifyAction();
    }
    this.quotePageEl.textContent =
      link.hasLocatedPage && cell?.page
        ? t(`p. ${cell.page}`, `第 ${cell.page} 页`)
        : doc.kind === 'abstract' && link.quoteLocated
          ? researchText.abstractHeading()
          : '';
    this.quoteEl.textContent = cell?.quote || t('No verbatim quote captured.', '未捕获原文引句。');
    this.reasonEl.textContent =
      cell?.reasoning || t('No reasoning recorded yet.', '暂无判断依据。');
    this.decSelect.hidden = this.reasonIn.hidden = !isScreening;
    this.valueArea.hidden = isScreening;
    const draft = this.drafts.getDraft(nextKey);
    const base = baselineFor(target);
    if (isScreening) {
      const nextDec = draft ? draft.value : base.value;
      const nextReason = draft ? (draft.reasoning ?? '') : (base.reasoning ?? '');
      if (this.decSelect.value !== nextDec) {
        this.decSelect.value = nextDec;
      }
      if (this.reasonIn.value !== nextReason) {
        this.reasonIn.value = nextReason;
      }
    } else {
      const nextVal = draft ? draft.value : base.value;
      if (this.valueArea.value !== nextVal) {
        this.valueArea.value = nextVal;
      }
    }
    this.jumpLink.href = link.href;
    this.jumpLink.textContent = link.label;
    this.retryBtn.hidden = isScreening;
    this.syncDraftUi();
    this.cb.onAttachPaperHead?.(this.headEl, doc);
  }
  showPaper(
    doc: DocumentInfo,
    docs?: readonly DocumentInfo[],
    topics?: readonly TopicRecord[]
  ): void {
    closeTagPopover();
    this.valError = false;
    this.target = null;
    this.linkInfo = null;
    this.paperDoc = doc;
    this.backdrop.hidden = this.root.hidden = false;
    this.cellBody.hidden = this.cellFoot.hidden = true;
    this.paperBody.hidden = this.paperFoot.hidden = false;
    this.root.setAttribute('aria-label', researchText.paperSummary());
    this.titleEl.textContent = doc.paperTitle || doc.title;
    const meta = [doc.authors, doc.venue, doc.year].filter(Boolean).join(' · ');
    this.subEl.replaceChildren(
      ...(meta ? [el('span', 'rt-insp-meta', meta)] : []),
      el(
        'span',
        `rt-src-badge ${doc.kind === 'abstract' ? 'is-abstract' : 'is-pdf'}`,
        coverageLabel(doc.kind)
      )
    );
    this.paperTagsSec.hidden = false;
    mountTagPicker(this.paperTagsEl, {
      doc,
      compact: true,
      getTaxonomy: () => collectLibraryTags(docs ?? [doc], topics),
      aiConfigured: this.cb.aiConfigured?.(),
      onMetaUpdated: next => this.cb.onTagsUpdated?.(doc.id, next)
    });
    mountDocResourcesPanel(this.paperResSec, {
      docId: doc.id,
      docs,
      onOpenDoc: id => this.cb.onJump(id, 1)
    });
    this.loadPaperAbstract(doc);
    this.cb.onAttachPaperHead?.(this.headEl, doc);
  }
}
