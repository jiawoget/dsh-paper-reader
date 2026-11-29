import { REVIEW_PRESET_IDS, SUGGESTED_REVIEW_COLUMNS, type ReviewColumn, type ReviewColumnType, type ReviewPresetId } from '../../shared/review-types.js';
import { el, readerLabel as t } from '../ui.js';
import { researchIcon } from './icons.js';
import { researchText } from './labels.js';
import { mkBtn } from './paper-intake.js';
import { reviewColLabel } from './review-cell-status.js';

const PRESET_LABEL: Record<ReviewPresetId, () => string> = {
  general: () => researchText.presetGeneral(), cs_ai: () => researchText.presetCsAi(),
  pico: () => researchText.presetPico(), custom: () => researchText.presetCustom()
};
const SUG_HINT_ZH: Readonly<Record<string, string>> = {
  sample_size: '参与者或评测样本总量。', code_repo: '公开代码仓库或复现资源链接。',
  primary_endpoint: '预设的主要临床或实验终点指标。', adverse_events: '报告的安全性表现与主要不良事件。'
};

export function slugColumnId(name: string, existing: ReadonlySet<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 48) || 'col';
  const safe = base === '__screen__' || base.startsWith('screen:') ? `col_${base}` : base;
  if (!existing.has(safe)) return safe;
  let i = 2; while (existing.has(`${safe}_${i}`)) i++; return `${safe}_${i}`;
}
export const bindEsc = (node: HTMLElement, close: () => void) => node.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); close(); } });
export const closeIconBtn = (cls: string, label: string, onClick: () => void) => {
  const b = el('button', `icon-btn ${cls}`); b.type = 'button'; b.ariaLabel = b.title = label; b.append(researchIcon('close', 16)); b.addEventListener('click', onClick); return b;
};

export class ReviewColumnPicker {
  readonly backdrop = el('div', 'rt-col-backdrop'); readonly root = el('section', 'rt-col-picker');
  private readonly tplList = el('div', 'rt-tpl-list');
  private readonly sugList = el('div', 'rt-col-sug'); private readonly nameIn = el('input', 'search rt-col-name-in');
  private readonly promptIn = el('textarea', 'rt-col-prompt-in'); private readonly typeSel = el('select', 'rt-select rt-col-type-in');
  private readonly addBtn = el('button', 'btn primary rt-col-submit', t('Add column', '添加列'));
  private existing = new Set<string>(); private activePreset: ReviewPresetId = 'general'; private busy = false; private prevFocus: HTMLElement | null = null;

  constructor(private readonly onAdd: (col: ReviewColumn) => Promise<boolean>, private readonly onApplyPreset: (preset: ReviewPresetId) => Promise<boolean>) {
    this.backdrop.hidden = this.root.hidden = true; this.backdrop.addEventListener('click', () => this.close()); bindEsc(this.root, () => this.close());
    this.root.setAttribute('role', 'dialog'); this.root.setAttribute('aria-modal', 'true'); this.root.setAttribute('aria-label', t('Add Column', '添加提取列'));
    const head = el('div', 'rt-picker-head'), body = el('div', 'rt-col-body'), form = el('form', 'rt-col-form'), foot = el('div', 'rt-col-foot');
    head.append(el('h2', 'rt-col-title', t('Add Column', '添加提取列')), closeIconBtn('rt-col-close', t('Close column picker', '关闭添加列窗口'), () => this.close()));
    this.tplList.setAttribute('role', 'group'); this.tplList.ariaLabel = researchText.templates();
    form.id = 'rtAddColForm'; this.nameIn.type = 'text'; this.nameIn.required = true; this.nameIn.maxLength = 80;
    this.nameIn.placeholder = t('e.g., Inference Latency', '例如：推理延迟'); this.promptIn.rows = 2; this.promptIn.maxLength = 500;
    this.promptIn.placeholder = t('What should be extracted from each paper?', '描述要从每篇文献中提取的信息…');
    for (const [val, en, zh] of [['text', 'Text', '文本'], ['boolean', 'Boolean', '布尔值'], ['number', 'Number', '数值'], ['list', 'List', '列表']] as const) this.typeSel.append(new Option(t(en, zh), val));
    const field = (lbl: string, ctrl: HTMLElement) => { const f = el('label', 'rt-col-field'); f.append(el('span', 'rt-insp-label', lbl), ctrl); return f; };
    form.append(field(t('Column name', '列名称'), this.nameIn), field(t('Extraction prompt', '提取指令'), this.promptIn), field(t('Output type', '输出类型'), this.typeSel));
    form.addEventListener('submit', e => {
      e.preventDefault(); const name = this.nameIn.value.trim(); if (!name) return;
      void this.submit({ id: slugColumnId(name, this.existing), name, prompt: this.promptIn.value.trim() || name, type: this.typeSel.value as ReviewColumnType });
    });
    body.append(el('span', 'rt-insp-label', researchText.templates()), this.tplList, el('span', 'rt-insp-label', t('Suggested columns', '推荐列')), this.sugList, el('span', 'rt-insp-label', t('Custom column', '自定义列')), form);
    this.addBtn.type = 'submit'; this.addBtn.setAttribute('form', 'rtAddColForm');
    foot.append(mkBtn('btn', t('Cancel', '取消'), () => this.close()), this.addBtn); this.root.append(head, body, foot);
  }

  private syncBusy(): void {
    this.addBtn.disabled = this.busy;
    for (const b of this.tplList.querySelectorAll<HTMLButtonElement>('.rt-tpl-btn')) { b.disabled = this.busy; b.setAttribute('aria-pressed', String(b.dataset.preset === this.activePreset)); }
    for (const b of this.sugList.querySelectorAll<HTMLButtonElement>('.rt-sug-btn')) b.disabled = this.busy || this.existing.has(b.dataset.colId!);
  }
  private async applyPreset(preset: ReviewPresetId): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.syncBusy();
    try {
      if (await this.onApplyPreset(preset)) {
        this.activePreset = preset;
        if (preset === 'custom') this.nameIn.focus({ preventScroll: true });
        else this.close();
      }
    } finally { this.busy = false; this.syncBusy(); }
  }
  private async submit(col: ReviewColumn): Promise<void> { if (this.busy) return; this.busy = true; this.syncBusy(); try { if (await this.onAdd(col)) this.close(); } finally { this.busy = false; this.syncBusy(); } }
  isOpen(): boolean { return !this.root.hidden; }
  close(): void { this.backdrop.hidden = this.root.hidden = true; if (this.prevFocus?.isConnected) this.prevFocus.focus({ preventScroll: true }); this.prevFocus = null; }
  open(existingIds: readonly string[], currentPreset: ReviewPresetId): void {
    this.prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.existing = new Set(existingIds); this.activePreset = currentPreset; this.busy = false;
    this.nameIn.value = this.promptIn.value = ''; this.typeSel.value = 'text';
    this.tplList.replaceChildren(); this.sugList.replaceChildren();
    for (const preset of REVIEW_PRESET_IDS) {
      const btn = mkBtn('btn rt-tpl-btn', PRESET_LABEL[preset](), () => { void this.applyPreset(preset); });
      btn.dataset.preset = preset; btn.setAttribute('aria-pressed', String(preset === currentPreset));
      this.tplList.append(btn);
    }
    for (const col of SUGGESTED_REVIEW_COLUMNS) {
      const added = this.existing.has(col.id), btn = mkBtn('btn rt-sug-btn', (added ? '✓ ' : '+ ') + reviewColLabel(col), () => { if (!added) void this.submit({ ...col }); });
      btn.disabled = added; btn.dataset.colId = col.id; btn.title = Object.hasOwn(SUG_HINT_ZH, col.id) ? t(col.prompt, SUG_HINT_ZH[col.id]) : t(col.prompt, ''); this.sugList.append(btn);
    }
    this.syncBusy(); this.backdrop.hidden = this.root.hidden = false; this.nameIn.focus({ preventScroll: true });
  }
}
