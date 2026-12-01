import {
  REVIEW_PRESET_IDS,
  SUGGESTED_REVIEW_COLUMNS,
  type ReviewColumn,
  type ReviewColumnType,
  type ReviewPresetId
} from '../../shared/review-types.js';
import { isTouchOrNarrowViewport } from '../shell-a11y.js';
import { el, readerLabel as t } from '../ui.js';
import { researchIcon } from './icons.js';
import { researchText } from './labels.js';
import { mkBtn } from './paper-intake.js';
import { reviewColLabel } from './review-cell-status.js';

const PRESET_LABEL: Record<ReviewPresetId, () => string> = {
  general: () => researchText.presetGeneral(),
  cs_ai: () => researchText.presetCsAi(),
  pico: () => researchText.presetPico(),
  custom: () => researchText.presetCustom()
};
const SUG_HINT_ZH: Readonly<Record<string, string>> = {
  sample_size: '参与者或评测样本总量。',
  code_repo: '公开代码仓库或复现资源链接。',
  primary_endpoint: '预设的主要临床或实验终点指标。',
  adverse_events: '报告的安全性表现与主要不良事件。'
};

export function slugColumnId(name: string, existing: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .slice(0, 48) || 'col';
  const safe = base === '__screen__' || base.startsWith('screen:') ? `col_${base}` : base;
  if (!existing.has(safe)) {
    return safe;
  }
  let i = 2;
  while (existing.has(`${safe}_${i}`)) {
    i++;
  }
  return `${safe}_${i}`;
}
export const bindEsc = (node: HTMLElement, close: () => void) =>
  node.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
const closeIconBtn = (cls: string, label: string, onClick: () => void) => {
  const b = el('button', `icon-btn ${cls}`);
  b.type = 'button';
  b.ariaLabel = b.title = label;
  b.append(researchIcon('close', 16));
  b.addEventListener('click', onClick);
  return b;
};

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

const CP = {
  root: 'rt-col-picker w-[min(440px,calc(100vw-24px))] max-w-[calc(100vw-24px)] max-h-[min(560px,85dvh)] rounded-lg overflow-hidden overscroll-contain open:flex open:flex-col',
  prompt:
    'rt-col-prompt-in w-full box-border px-[9px] py-[7px] border border-border-strong rounded-sm bg-surface-sunken text-desk-ink font-[inherit] text-[13px] resize-y',
  type: 'rt-select rt-col-type-in min-h-8 px-2 py-1 border border-border-strong rounded-sm bg-paper text-desk-ink text-xs',
  title:
    'rt-col-title text-[15px] font-[650] leading-[1.3] m-0 text-balance [overflow-wrap:anywhere]',
  head: 'rt-picker-head flex items-center justify-between gap-2 px-3 py-2.5 border-b border-line flex-none',
  body: 'rt-col-body flex-1 min-h-0 overflow-auto overscroll-contain p-3 grid content-start gap-3',
  foot: 'rt-col-foot flex items-center justify-end flex-wrap gap-2 px-3 py-2.5 border-t border-line bg-paper flex-none',
  lbl: 'rt-insp-label text-[11.5px] font-[650] text-muted',
  tpl: 'btn rt-tpl-btn min-h-7 px-3 py-1 text-xs aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold motion-safe:transition-colors motion-safe:duration-150'
};

export class ReviewColumnPicker {
  readonly root = el('dialog', CP.root);
  private readonly closeBtn = closeIconBtn(
    'rt-col-close flex-none min-w-[30px] min-h-[30px] text-muted',
    t('Close column picker', '关闭添加列窗口'),
    () => this.dismiss()
  );
  private readonly tplList = el('div', 'rt-tpl-list flex items-center flex-wrap gap-2');
  private readonly sugList = el('div', 'rt-col-sug flex items-center flex-wrap gap-2');
  private readonly nameIn = el('input', 'search rt-col-name-in');
  private readonly promptIn = el('textarea', CP.prompt);
  private readonly typeSel = el('select', CP.type);
  private readonly addBtn = el('button', 'btn primary rt-col-submit', t('Add column', '添加列'));
  private existing = new Set<string>();
  private activePreset: ReviewPresetId = 'general';
  private busy: 'idle' | 'add' | 'preset' = 'idle';
  private opSeq = 0;
  private backdropDown = false;
  private skipRestore = false;
  private prevFocus: HTMLElement | null = null;

  constructor(
    private readonly onAdd: (col: ReviewColumn) => Promise<boolean>,
    private readonly onApplyPreset: (preset: ReviewPresetId) => Promise<boolean>
  ) {
    const title = el('h2', CP.title, t('Add Column', '添加提取列'));
    title.id = 'rtColPickerTitle';
    this.root.setAttribute('aria-labelledby', title.id);
    const isBackdropHit = (e: MouseEvent) => {
      if (e.target !== this.root) {
        return false;
      }
      const r = this.root.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    this.root.addEventListener('cancel', e => {
      if (this.busy !== 'idle') {
        e.preventDefault();
      }
    });
    this.root.addEventListener('pointerdown', e => {
      this.backdropDown = isBackdropHit(e);
    });
    this.root.addEventListener('click', e => {
      const hit = this.backdropDown && isBackdropHit(e);
      this.backdropDown = false;
      if (hit) {
        this.dismiss();
      }
    });
    this.root.addEventListener('keydown', e => {
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const list = [...this.root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        n => n.getClientRects().length > 0
      );
      if (!list.length) {
        return;
      }
      const idx =
        document.activeElement instanceof HTMLElement ? list.indexOf(document.activeElement) : -1;
      if (e.shiftKey ? idx <= 0 : idx === list.length - 1 || idx === -1) {
        e.preventDefault();
        (e.shiftKey ? list[list.length - 1] : list[0]).focus({ preventScroll: true });
      }
    });
    this.root.addEventListener('close', () => {
      if (this.root.open) {
        return;
      }
      this.opSeq++;
      this.backdropDown = false;
      const target = this.prevFocus;
      const skip = this.skipRestore;
      this.prevFocus = null;
      this.skipRestore = false;
      if (skip || !this.root.isConnected) {
        return;
      }
      const next =
        target?.isConnected && target.getClientRects().length > 0
          ? target
          : [
              ...(this.root.parentElement?.querySelectorAll<HTMLElement>(
                '.rt-add-col-btn, .rt-add-col-m'
              ) ?? [])
            ].find(n => n.getClientRects().length > 0);
      next?.focus({ preventScroll: true });
    });
    const head = el('div', CP.head);
    const body = el('div', CP.body);
    const form = el('form', 'rt-col-form grid gap-[5px]');
    const foot = el('div', CP.foot);
    head.append(title, this.closeBtn);
    this.tplList.setAttribute('role', 'group');
    this.tplList.ariaLabel = researchText.templates();
    form.id = 'rtAddColForm';
    this.nameIn.type = 'text';
    this.nameIn.name = 'columnName';
    this.nameIn.autocomplete = 'off';
    this.nameIn.required = true;
    this.nameIn.maxLength = 80;
    this.nameIn.placeholder = t('e.g., Inference Latency…', '例如：推理延迟…');
    this.promptIn.name = 'extractionPrompt';
    this.promptIn.autocomplete = 'off';
    this.promptIn.rows = 2;
    this.promptIn.maxLength = 500;
    this.promptIn.placeholder = t(
      'Describe what to extract from each paper…',
      '描述要从每篇文献中提取的信息…'
    );
    this.typeSel.name = 'outputType';
    this.typeSel.autocomplete = 'off';
    for (const [val, en, zh] of [
      ['text', 'Text', '文本'],
      ['boolean', 'Boolean', '布尔值'],
      ['number', 'Number', '数值'],
      ['list', 'List', '列表']
    ] as const) {
      this.typeSel.append(new Option(t(en, zh), val));
    }
    const field = (lbl: string, ctrl: HTMLElement) => {
      const f = el('label', 'rt-col-field grid gap-[5px]');
      f.append(el('span', CP.lbl, lbl), ctrl);
      return f;
    };
    form.append(
      field(t('Column name', '列名称'), this.nameIn),
      field(t('Extraction prompt', '提取指令'), this.promptIn),
      field(t('Output type', '输出类型'), this.typeSel)
    );
    form.addEventListener('submit', e => {
      e.preventDefault();
      const name = this.nameIn.value.trim();
      if (!name) {
        return;
      }
      void this.submit({
        id: slugColumnId(name, this.existing),
        name,
        prompt: this.promptIn.value.trim() || name,
        type: this.typeSel.value as ReviewColumnType
      });
    });
    body.append(
      el('span', CP.lbl, researchText.templates()),
      this.tplList,
      el('span', CP.lbl, t('Suggested columns', '推荐列')),
      this.sugList,
      el('span', CP.lbl, t('Custom column', '自定义列')),
      form
    );
    this.addBtn.type = 'submit';
    this.addBtn.setAttribute('form', 'rtAddColForm');
    foot.append(
      mkBtn('btn', t('Cancel', '取消'), () => this.dismiss()),
      this.addBtn
    );
    this.root.append(head, body, foot);
  }

  private dismiss(): void {
    if (this.busy === 'idle') {
      this.close();
    }
  }
  private syncBusy(): void {
    const locked = this.busy !== 'idle';
    const adding = this.busy === 'add';
    this.addBtn.disabled = locked;
    if (adding) {
      this.addBtn.setAttribute('aria-busy', 'true');
    } else {
      this.addBtn.removeAttribute('aria-busy');
    }
    this.addBtn.textContent = adding ? t('Adding…', '添加中…') : t('Add column', '添加列');
    for (const b of this.tplList.querySelectorAll<HTMLButtonElement>('.rt-tpl-btn')) {
      b.disabled = locked;
      b.setAttribute('aria-pressed', String(b.dataset.preset === this.activePreset));
    }
    for (const b of this.sugList.querySelectorAll<HTMLButtonElement>('.rt-sug-btn')) {
      b.disabled = locked || this.existing.has(b.dataset.colId!);
    }
  }
  private async applyPreset(preset: ReviewPresetId): Promise<void> {
    if (this.busy !== 'idle') {
      return;
    }
    const seq = ++this.opSeq;
    this.busy = 'preset';
    this.syncBusy();
    try {
      const ok = await this.onApplyPreset(preset);
      if (seq !== this.opSeq) {
        return;
      }
      if (ok) {
        this.activePreset = preset;
        if (preset === 'custom') {
          this.nameIn.focus({ preventScroll: true });
        } else {
          this.close();
        }
      }
    } finally {
      if (seq === this.opSeq) {
        this.busy = 'idle';
        this.syncBusy();
      }
    }
  }
  private async submit(col: ReviewColumn): Promise<void> {
    if (this.busy !== 'idle') {
      return;
    }
    const seq = ++this.opSeq;
    this.busy = 'add';
    this.syncBusy();
    try {
      const ok = await this.onAdd(col);
      if (seq !== this.opSeq) {
        return;
      }
      if (ok) {
        this.close();
      }
    } finally {
      if (seq === this.opSeq) {
        this.busy = 'idle';
        this.syncBusy();
      }
    }
  }
  isOpen(): boolean {
    return this.root.open;
  }
  close(restoreFocus = true): void {
    this.opSeq++;
    this.busy = 'idle';
    this.backdropDown = false;
    this.syncBusy();
    if (!restoreFocus) {
      this.skipRestore = true;
    }
    if (this.root.open) {
      this.root.close();
    }
  }
  open(existingIds: readonly string[], currentPreset: ReviewPresetId): void {
    this.opSeq++;
    this.skipRestore = false;
    this.backdropDown = false;
    if (!this.root.open) {
      this.prevFocus =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.existing = new Set(existingIds);
    this.activePreset = currentPreset;
    this.busy = 'idle';
    this.nameIn.value = this.promptIn.value = '';
    this.typeSel.value = 'text';
    this.tplList.replaceChildren();
    this.sugList.replaceChildren();
    for (const preset of REVIEW_PRESET_IDS) {
      const btn = mkBtn(CP.tpl, PRESET_LABEL[preset](), () => {
        void this.applyPreset(preset);
      });
      btn.dataset.preset = preset;
      btn.setAttribute('aria-pressed', String(preset === currentPreset));
      this.tplList.append(btn);
    }
    for (const col of SUGGESTED_REVIEW_COLUMNS) {
      const added = this.existing.has(col.id);
      const btn = mkBtn(
        'btn rt-sug-btn min-h-7 px-2.5 py-0.5 text-xs',
        (added ? '✓ ' : '+ ') + reviewColLabel(col),
        () => {
          if (!added) {
            void this.submit({ ...col });
          }
        }
      );
      btn.disabled = added;
      btn.dataset.colId = col.id;
      btn.title = Object.hasOwn(SUG_HINT_ZH, col.id)
        ? t(col.prompt, SUG_HINT_ZH[col.id])
        : t(col.prompt, '');
      this.sugList.append(btn);
    }
    this.syncBusy();
    if (!this.root.open) {
      this.root.showModal();
    }
    (isTouchOrNarrowViewport() ? this.closeBtn : this.nameIn).focus({ preventScroll: true });
  }
}
