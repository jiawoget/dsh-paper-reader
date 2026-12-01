import type {
  ExtractionCell,
  ReviewColumn,
  ReviewTable,
  ScreeningCriterion
} from '../../shared/review-types.js';
import { el, readerLabel as t, removeLabel, toast, undoLabel } from '../ui.js';
import { researchText } from './labels.js';
import { mkBtn } from './paper-intake.js';
import { reviewColLabel } from './review-cell-status.js';
import { bindEsc, slugColumnId } from './review-column-picker.js';

interface ListItemSnapshot<T> {
  item: T;
  index: number;
}
type DesignKind = 'column' | 'criterion';
type UndoPayload =
  | { kind: 'column'; snapshot: ListItemSnapshot<ReviewColumn> }
  | { kind: 'criterion'; snapshot: ListItemSnapshot<ScreeningCriterion> };
interface ReviewDesignUndoCallbacks {
  getTable: () => ReviewTable | null;
  getCells: () => Iterable<ExtractionCell>;
  isBusy: () => boolean;
  savePatch: (
    patch: Partial<Pick<ReviewTable, 'columns' | 'criteria'>>,
    reload?: boolean
  ) => Promise<boolean>;
  syncBusy: () => void;
  findTrigger: (kind: DesignKind, id: string) => HTMLButtonElement | null;
}
const SCREEN_DECISION_RE = /^(?:yes|no|maybe)$/i;

export function countAffectedCells(cells: Iterable<ExtractionCell>, colId: string): number {
  const isScreen = colId.startsWith('screen:');
  const docs = new Set<string>();
  for (const cell of cells) {
    if (cell.colId !== colId) {
      continue;
    }
    const val = cell.value.trim();
    if (
      isScreen
        ? cell.status === 'done' && SCREEN_DECISION_RE.test(val)
        : (cell.status === 'done' && val.length > 0) || cell.humanVerified === true
    ) {
      docs.add(cell.docId);
    }
  }
  return docs.size;
}
export function removeAtWithSnapshot<T extends { id: string }>(
  list: readonly T[],
  index: number
): { next: T[]; snapshot: ListItemSnapshot<T> } | null {
  if (!Number.isInteger(index) || index < 0 || index >= list.length) {
    return null;
  }
  return {
    next: [...list.slice(0, index), ...list.slice(index + 1)],
    snapshot: { item: { ...list[index] }, index }
  };
}
export function restoreAt<T extends { id: string }>(
  list: readonly T[],
  snapshot: ListItemSnapshot<T>
): T[] {
  if (list.some(item => item.id === snapshot.item.id)) {
    return [...list];
  }
  const at = Math.max(0, Math.min(snapshot.index, list.length));
  return [...list.slice(0, at), { ...snapshot.item }, ...list.slice(at)];
}

const DU = {
  strip:
    'rt-design-confirm flex items-center justify-between flex-wrap gap-x-3 gap-y-2 px-3 py-2 border-t border-line bg-surface-sunken',
  input: 'search rt-crit-in flex-1 min-w-[120px] min-h-[30px] px-2 py-[3px] text-xs',
  chip: 'rt-crit-chip inline-flex items-center gap-1 px-1.5 py-0.5 border border-line rounded-pill bg-paper text-xs data-[pending-remove=true]:border-danger-border data-[pending-remove=true]:bg-danger-bg',
  req: 'rt-crit-req min-h-6 min-w-6 px-1.5 py-px rounded-pill text-[11px] text-muted aria-pressed:bg-warn-bg aria-pressed:text-warn aria-pressed:font-semibold',
  del: 'rt-crit-del min-w-6 min-h-6 px-1 py-0 rounded-sm text-muted text-sm leading-none hover:bg-danger-bg hover:text-danger',
  rm: 'btn rt-design-remove text-danger border-danger-border bg-danger-bg font-semibold hover:border-danger focus-visible:border-danger',
  msg: 'rt-design-msg m-0 text-[13px] leading-[1.45] text-desk-ink tabular-nums'
};

export class ReviewDesignUndoController {
  readonly stripEl = el('div', DU.strip);
  private pending: {
    kind: DesignKind;
    id: string;
    trigger: HTMLButtonElement | null;
    hostEl: HTMLElement | null;
  } | null = null;
  private saving = false;

  constructor(private readonly cb: ReviewDesignUndoCallbacks) {
    this.stripEl.hidden = true;
    this.stripEl.setAttribute('role', 'region');
    this.stripEl.ariaLabel = t('Confirm removal', '确认移除');
    bindEsc(this.stripEl, () => this.clear(true));
  }
  isOpen(): boolean {
    return this.pending !== null && !this.stripEl.hidden;
  }
  isSaving(): boolean {
    return this.saving;
  }
  clear(restoreFocus = false): void {
    const prev = this.pending;
    if (prev?.hostEl) {
      delete prev.hostEl.dataset.pendingRemove;
    }
    this.pending = null;
    this.stripEl.hidden = true;
    delete this.stripEl.dataset.kind;
    delete this.stripEl.dataset.targetId;
    this.stripEl.replaceChildren();
    if (restoreFocus && prev) {
      (prev.trigger?.isConnected ? prev.trigger : this.cb.findTrigger(prev.kind, prev.id))?.focus({
        preventScroll: true
      });
    }
  }
  requestRemoveColumn(col: ReviewColumn, trigger: HTMLButtonElement): void {
    this.requestRemove('column', col.id, reviewColLabel(col), trigger);
  }

  buildCriteriaRow(table: ReviewTable): HTMLElement {
    const row = el('div', 'rt-screen-row flex items-center flex-wrap gap-2');
    const chips = el('div', 'rt-crit-list flex items-center flex-wrap gap-2');
    const form = el('form', 'rt-crit-form flex items-center gap-1.5 flex-1 min-w-[200px]');
    const input = el('input', DU.input);
    const addBtn = el('button', 'btn rt-crit-add', t('+ Add Criterion', '+ 添加条件'));
    for (const cr of table.criteria) {
      const chip = el('span', DU.chip);
      const reqBtn = mkBtn(
        DU.req,
        cr.required ? t('Required', '必选') : t('Optional', '可选'),
        () => {
          const cur = this.cb.getTable();
          if (cur) {
            this.clear(false);
            void this.cb.savePatch({
              criteria: cur.criteria.map(c =>
                c.id === cr.id ? { ...c, required: !c.required } : c
              )
            });
          }
        }
      );
      reqBtn.setAttribute('aria-pressed', String(Boolean(cr.required)));
      const delBtn = mkBtn(DU.del, '×', () =>
        this.requestRemove('criterion', cr.id, cr.label, delBtn)
      );
      delBtn.dataset.critDelId = cr.id;
      delBtn.ariaLabel = t(`Remove criterion ${cr.label}`, `移除条件 ${cr.label}`);
      chip.append(el('span', 'rt-crit-lbl', cr.label), reqBtn, delBtn);
      chips.append(chip);
    }
    input.type = 'text';
    input.maxLength = 160;
    input.placeholder = t('Add screening criterion…', '输入筛选条件…');
    input.ariaLabel = t('New screening criterion', '新建筛选条件');
    addBtn.type = 'submit';
    const idleLabel = addBtn.textContent ?? '';
    form.append(input, addBtn);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const lbl = input.value.trim();
      const cur = this.cb.getTable();
      if (!lbl || !cur || this.saving || this.cb.isBusy()) {
        return;
      }
      input.readOnly = true;
      addBtn.textContent = t('Adding…', '添加中…');
      const ok = await this.withSaving(
        () =>
          this.cb.savePatch({
            criteria: [
              ...cur.criteria,
              { id: slugColumnId(lbl, new Set(cur.criteria.map(c => c.id))), label: lbl }
            ]
          }),
        addBtn,
        () => {
          if (addBtn.isConnected) {
            addBtn.textContent = idleLabel;
          }
          if (input.isConnected) {
            input.readOnly = false;
          }
        }
      );
      if (ok) {
        input.value = '';
      } else if (input.isConnected) {
        input.focus({ preventScroll: true });
      }
    });
    row.append(chips, form);
    return row;
  }

  private async withSaving(
    run: () => Promise<boolean>,
    busyBtn?: HTMLButtonElement,
    onDone?: () => void,
    otherBtn?: HTMLButtonElement
  ): Promise<boolean> {
    this.saving = true;
    if (busyBtn) {
      busyBtn.disabled = true;
      busyBtn.setAttribute('aria-busy', 'true');
    }
    if (otherBtn) {
      otherBtn.disabled = true;
    }
    this.cb.syncBusy();
    try {
      return await run();
    } finally {
      this.saving = false;
      if (busyBtn?.isConnected) {
        busyBtn.disabled = false;
        busyBtn.removeAttribute('aria-busy');
      }
      if (otherBtn?.isConnected) {
        otherBtn.disabled = false;
      }
      onDone?.();
      this.cb.syncBusy();
    }
  }
  private requestRemove(
    kind: DesignKind,
    id: string,
    label: string,
    trigger: HTMLButtonElement
  ): void {
    const table = this.cb.getTable();
    if (
      !table ||
      this.saving ||
      this.cb.isBusy() ||
      (kind === 'column' && table.columns.length <= 1)
    ) {
      return;
    }
    if (this.pending?.kind === kind && this.pending.id === id) {
      this.clear(true);
      return;
    }
    const affected = countAffectedCells(
      this.cb.getCells(),
      kind === 'criterion' ? `screen:${id}` : id
    );
    this.clear(false);
    if (affected === 0) {
      void this.commitRemove(kind, id);
      return;
    }
    const hostEl = trigger.closest<HTMLElement>(
      kind === 'column' ? '.rt-col-dyn' : '.rt-crit-chip'
    );
    if (hostEl) {
      hostEl.dataset.pendingRemove = 'true';
    }
    this.pending = { kind, id, trigger, hostEl };
    const msg =
      kind === 'column'
        ? t(
            `Remove "${label}"? ${affected} ${affected === 1 ? 'paper has' : 'papers have'} values.`,
            `移除「${label}」？已有 ${affected} 篇文献包含记录。`
          )
        : t(
            `Remove "${label}"? ${affected} ${affected === 1 ? 'paper has' : 'papers have'} decisions.`,
            `移除「${label}」？已有 ${affected} 篇文献包含筛选记录。`
          );
    const actions = el('div', 'rt-design-actions flex items-center gap-2 flex-none');
    const confirmBtn = mkBtn(DU.rm, removeLabel(), () => {
      void this.commitRemove(kind, id, confirmBtn, cancelBtn);
    });
    const cancelBtn = mkBtn('btn rt-design-cancel', researchText.resourceCancel(), () =>
      this.clear(true)
    );
    actions.append(confirmBtn, cancelBtn);
    this.stripEl.dataset.kind = kind;
    this.stripEl.dataset.targetId = id;
    this.stripEl.replaceChildren(el('p', DU.msg, msg), actions);
    this.stripEl.hidden = false;
    cancelBtn.focus({ preventScroll: true });
  }
  private async commitRemove(
    kind: DesignKind,
    id: string,
    confirmBtn?: HTMLButtonElement,
    cancelBtn?: HTMLButtonElement
  ): Promise<void> {
    const table = this.cb.getTable();
    if (
      !table ||
      this.saving ||
      this.cb.isBusy() ||
      (kind === 'column' && table.columns.length <= 1)
    ) {
      return;
    }
    const tableId = table.id;
    const colRes =
      kind === 'column'
        ? removeAtWithSnapshot(
            table.columns,
            table.columns.findIndex(c => c.id === id)
          )
        : null;
    const critRes =
      kind === 'criterion'
        ? removeAtWithSnapshot(
            table.criteria,
            table.criteria.findIndex(c => c.id === id)
          )
        : null;
    const patch = colRes ? { columns: colRes.next } : critRes ? { criteria: critRes.next } : null;
    const undo: UndoPayload | null = colRes
      ? { kind: 'column', snapshot: colRes.snapshot }
      : critRes
        ? { kind: 'criterion', snapshot: critRes.snapshot }
        : null;
    if (
      !patch ||
      !undo ||
      !(await this.withSaving(
        () => this.cb.savePatch(patch, true),
        confirmBtn,
        undefined,
        cancelBtn
      ))
    ) {
      return;
    }
    this.clear(false);
    toast(
      kind === 'column'
        ? t('Column removed.', '已移除提取列。')
        : t('Criterion removed.', '已移除筛选条件。'),
      {
        label: undoLabel(),
        run: () => this.undoRemove(tableId, undo)
      }
    );
  }
  private async undoRemove(tableId: string, undo: UndoPayload): Promise<void> {
    const table = this.cb.getTable();
    if (!table || table.id !== tableId || this.saving || this.cb.isBusy()) {
      return;
    }
    this.clear(false);
    const patch =
      undo.kind === 'column'
        ? { columns: restoreAt(table.columns, undo.snapshot) }
        : { criteria: restoreAt(table.criteria, undo.snapshot) };
    if (await this.withSaving(() => this.cb.savePatch(patch, true))) {
      toast(
        undo.kind === 'column'
          ? t('Column restored.', '已恢复提取列。')
          : t('Criterion restored.', '已恢复筛选条件。')
      );
    }
  }
}
