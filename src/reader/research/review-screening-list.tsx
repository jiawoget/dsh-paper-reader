import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type {
  ReviewDecision,
  ReviewScreeningStatus,
  ScreeningStatusResult
} from '../../shared/review-types.js';
import type { DocumentInfo } from '../../shared/types.js';
import { message, readerLabel as t, toast } from '../ui.js';
import { researchText as rt } from './labels.js';
import { cellDisplayInfo, decisionLabel } from './review-cell-status.js';
import { cellKey, type ReviewTableStore } from './review-table-state.js';
import {
  ab,
  Btn,
  DomSlot,
  MiniCellBadge,
  PaperBadges,
  PaperBtn,
  RT,
  usePaperRow
} from './review-ui.js';

const DEC_TONE: Record<ReviewScreeningStatus, string> = {
  yes: 'bg-[var(--cm-lib-bg)] text-[var(--cm-lib-ink)]',
  maybe: 'bg-warn-bg text-warn',
  no: 'bg-danger-bg text-danger',
  unscreened: 'bg-surface-sunken text-muted border border-line'
};
const S = {
  srow: 'rt-srow grid gap-3 px-3 py-4 border-0 border-b border-line rounded-sm hover:bg-surface-sunken motion-safe:transition-colors motion-safe:duration-150',
  decPill:
    'rt-dec-pill inline-flex items-center px-2 py-px rounded-pill text-[11.5px] font-semibold',
  scrit: `btn rt-scrit-cell inline-flex items-center gap-1.5 min-h-7 px-2 py-[3px] text-xs ${RT.dirtyDot}`,
  decBtn: `btn rt-dec-btn min-h-7 px-2.5 py-0.5 text-xs ${RT.pressed}`
};

export function ReviewScreeningSubBar({ store }: { store: ReviewTableStore }) {
  const s = store.ui.value;
  const tbl = s.table;
  const critRef = useRef<HTMLDivElement>(null);
  const [busy, curIds] = [store.isBusy(), store.activeIds()];
  const dis = busy || !curIds.length;
  useLayoutEffect(() => {
    const h = critRef.current;
    if (!h || !tbl || !store.designUndo) {
      return;
    }
    h.replaceChildren(store.designUndo.buildCriteriaRow(tbl));
    return () => h.replaceChildren();
  }, [store, tbl?.id, tbl?.criteria]);
  useEffect(() => {
    const sel = '.rt-crit-req, .rt-crit-del, .rt-crit-add';
    for (const b of critRef.current?.querySelectorAll<HTMLButtonElement>(sel) ?? []) {
      b.disabled = busy;
    }
  }, [busy, tbl?.id, tbl?.criteria]);

  if (!tbl) {
    return null;
  }
  const pct = Math.round(tbl.threshold * 100);
  const hide = s.toolsOpen ? '' : ' max-[700px]:hidden';
  const tip = curIds.length ? '' : store.emptyScopeMsg();
  const onStrict = () => void store.saveTablePatch({ strictCriterion: !tbl.strictCriterion });
  const onThIn = (e: Event) =>
    store.setThresholdPreview(Number((e.currentTarget as HTMLInputElement).value) / 100);
  const onNext = () => void store.saveAndNext().catch(e => toast(message(e)));
  return (
    <>
      <div ref={critRef} class={s.toolsOpen ? 'contents' : 'max-[700px]:hidden'} />
      <div class={`rt-screen-ctrls ${RT.ctrlBar}${s.toolsOpen ? ' max-[700px]:flex-wrap' : ''}`}>
        <Btn
          class={`btn rt-strict-btn ${RT.pressed}${hide}`}
          aria-pressed={ab(tbl.strictCriterion)}
          disabled={busy}
          onClick={onStrict}
        >
          {t('Strict Criterion', '严格条件')}
        </Btn>
        <label class={`rt-th-wrap inline-flex items-center gap-1.5 text-xs text-muted${hide}`}>
          <span class="rt-th-lbl">{t('Threshold', '阈值')}</span>
          <input
            type="range"
            class="rt-threshold w-[92px] min-h-6"
            min={10}
            max={100}
            step={5}
            value={pct}
            aria-label={t('Inclusion threshold', '纳入阈值')}
            onInput={onThIn}
            onChange={e =>
              void store.saveTablePatch({ threshold: Number(e.currentTarget.value) / 100 })
            }
          />
          <span class="rt-th-val tabular-nums min-w-[34px] text-desk-ink font-semibold">{`${pct}%`}</span>
        </label>
        <Btn
          class="btn primary rt-screen-run"
          disabled={dis}
          title={tip}
          onClick={() => void store.runBatch('screen')}
        >
          {t('Screen all', '开始筛选')}
        </Btn>
        <Btn class={RT.stopBtn} hidden={!s.running} onClick={store.stopRunning}>
          {rt.stop()}
        </Btn>
        <Btn class="btn rt-save-next" disabled={dis} onClick={onNext}>
          {t('Save & next', '保存并下一篇')}
        </Btn>
      </div>
    </>
  );
}

function pillSummary(st: ScreeningStatusResult) {
  if (!st.decision) {
    return rt.triageUnscreenedPill();
  }
  let suffix = '';
  if (st.manualOverride) {
    suffix = ' ✎';
  } else if (st.evaluatedCount) {
    suffix = ` · ${Math.round(st.score * 100)}%`;
  }
  return `${decisionLabel(st.decision)}${suffix}`;
}

function ScreeningRow(p: {
  doc: DocumentInfo;
  status: ScreeningStatusResult;
  store: ReviewTableStore;
}) {
  const { doc, status, store } = p;
  const s = store.ui.value;
  const { ref, checkbox, relPill } = usePaperRow<HTMLElement>(store, doc);
  const criteria = s.table?.criteria ?? [];
  const setDec = (d: ReviewDecision) => {
    store.patch({ activeScreenDocId: doc.id });
    void store.setManualCell(doc.id, '__screen__', d).catch(e => toast(message(e)));
  };
  const cls = `${S.srow} ${doc.id === s.activeScreenDocId ? 'is-active bg-lavender' : 'bg-transparent'}`;
  return (
    <article ref={ref} class={cls} data-doc-id={doc.id}>
      <div class="rt-srow-head flex items-start justify-between flex-wrap gap-2">
        <DomSlot node={checkbox} />
        <div class="rt-srow-info flex-1 min-w-[220px] grid gap-1">
          <PaperBtn doc={doc} selected={s.selectedPaperId === doc.id} onOpen={store.openPaper} />
          <PaperBadges
            kind={doc.kind}
            pill={relPill}
            cls="rt-srow-badges flex items-center flex-wrap gap-1.5"
          >
            <span class={`${S.decPill} is-${status.status} ${DEC_TONE[status.status]}`}>
              {pillSummary(status)}
            </span>
          </PaperBadges>
        </div>
        <div
          class="rt-dec-group inline-flex items-center gap-1 flex-none"
          role="group"
          aria-label={t('Screening decision', '筛选结论')}
        >
          {(['yes', 'maybe', 'no'] as const).map(d => (
            <Btn
              key={d}
              class={`${S.decBtn} is-${d}`}
              data-decision={d}
              aria-pressed={ab(status.decision === d)}
              onClick={() => setDec(d)}
            >
              {decisionLabel(d)}
            </Btn>
          ))}
        </div>
      </div>
      {criteria.length > 0 && (
        <div class="rt-scrit-cells flex flex-wrap gap-1.5 pt-1.5 border-0 border-t border-dashed border-line">
          {criteria.map(cr => {
            const colId = `screen:${cr.id}`;
            const ci = cellDisplayInfo(s.cells.get(cellKey(doc.id, colId)), doc.kind, true);
            return (
              <Btn
                key={colId}
                class={S.scrit}
                data-doc-id={doc.id}
                data-col-id={colId}
                data-dirty={store.isDirtyCell(doc.id, colId) ? 'true' : undefined}
                onClick={() => {
                  store.patch({ activeScreenDocId: doc.id });
                  store.openCell(doc.id, colId);
                }}
              >
                <span class="rt-scrit-name text-muted">{cr.label}</span>
                <span class="rt-scrit-val font-semibold">{ci.text}</span>
                {ci.badge.short && <MiniCellBadge badge={ci.badge} />}
              </Btn>
            );
          })}
        </div>
      )}
    </article>
  );
}

export function ReviewScreeningList({ store }: { store: ReviewTableStore }) {
  const [s, view, focus] = [store.ui.value, store.view.value, store.focusScreen.value];
  const wrapRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row =
      focus &&
      wrapRef.current?.querySelector<HTMLElement>(
        `.rt-srow[data-doc-id="${CSS.escape(focus.docId)}"]`
      );
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      row.querySelector<HTMLButtonElement>('.rt-dec-btn')?.focus({ preventScroll: true });
    }
  }, [focus]);
  if (!s.table || !view) {
    return null;
  }
  if (!view.allDocs.length) {
    return (
      <p class={RT.empty}>
        {t(
          'Import papers into your library to start screening.',
          '请先向文献库导入论文以开始筛选。'
        )}
      </p>
    );
  }
  if (!view.pageItems.length) {
    return <DomSlot node={store.triage?.makeEmptyNode(view.allDocs.length) ?? null} />;
  }
  return (
    <div ref={wrapRef} class="rt-screen-wrap flex-none px-6 pt-5 pb-7 grid gap-5 max-w-[1120px]">
      {view.sections.map(({ part, title, items }) => (
        <section key={part} class="rt-part grid gap-2" data-part={part}>
          <h3 class="rt-part-head text-sm font-semibold text-muted m-0 text-balance">{`${title} (${items.length})`}</h3>
          {items.map(({ doc, status }) => (
            <ScreeningRow key={doc.id} doc={doc} status={status} store={store} />
          ))}
        </section>
      ))}
    </div>
  );
}
