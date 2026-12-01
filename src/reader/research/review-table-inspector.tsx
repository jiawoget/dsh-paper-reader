import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { isHumanVerified, type ReviewDecision } from '../../shared/review-types.js';
import { closeTagPopover } from '../tag-picker.js';
import { message, readerLabel as t, toast } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { RESEARCH_ICON_PATHS } from './icons.js';
import { researchText as rt } from './labels.js';
import { reviewCellDraftKey } from './review-cell-drafts.js';
import {
  canHumanVerify,
  decisionLabel,
  evidenceLinkInfo,
  humanStatusInfo,
  quoteStatusInfo
} from './review-cell-status.js';
import type { InspectorTarget, ReviewTableStore } from './review-table-state.js';
import { ab, BADGE_TONE, Btn, InspSec, PaperInspectorBody, RT, SrcBadge } from './review-ui.js';

const normDec = (raw?: string): ReviewDecision => {
  const v = raw?.toLowerCase();
  return v === 'yes' || v === 'no' || v === 'maybe' ? v : 'maybe';
};
const quotePage = (kind: string, hasP: boolean, loc: boolean, page?: number | null) => {
  if (hasP && page) {
    return t(`p. ${page}`, `第 ${page} 页`);
  }
  return kind === 'abstract' && loc ? rt.abstractHeading() : '';
};

const I = {
  bg: 'rt-insp-backdrop hidden max-[1220px]:block max-[1220px]:absolute max-[1220px]:inset-0 max-[1220px]:z-12 max-[1220px]:bg-backdrop max-[700px]:fixed max-[700px]:z-24',
  aside:
    'rt-inspector col-start-2 row-start-1 flex flex-col min-w-0 min-h-0 bg-paper border-s border-line overflow-hidden max-[1220px]:absolute max-[1220px]:col-auto max-[1220px]:row-auto max-[1220px]:inset-y-0 max-[1220px]:end-0 max-[1220px]:start-auto max-[1220px]:w-[340px] max-[1220px]:max-w-[calc(100%-24px)] max-[1220px]:z-14 max-[1220px]:shadow-dialog max-[700px]:fixed max-[700px]:inset-x-0 max-[700px]:bottom-0 max-[700px]:top-auto max-[700px]:w-auto max-[700px]:max-w-none max-[700px]:max-h-[75dvh] max-[700px]:z-25 max-[700px]:border-s-0 max-[700px]:border-t max-[700px]:border-line max-[700px]:rounded-t-md',
  head: 'rt-insp-head flex items-start justify-between gap-2 px-3 py-2.5 border-b border-line flex-none',
  title:
    'rt-insp-title text-[15px] font-[650] leading-[1.3] m-0 text-balance [overflow-wrap:anywhere]',
  lbl: 'rt-insp-label text-[11.5px] font-[650] text-muted',
  sel: 'rt-select rt-insp-dec min-h-8 px-2 py-1 border border-border-strong rounded-sm bg-paper text-desk-ink text-xs',
  ta: 'rt-insp-textarea w-full box-border px-[9px] py-[7px] border border-border-strong rounded-sm bg-surface-sunken text-desk-ink font-[inherit] text-[13px] resize-y aria-[invalid=true]:border-danger',
  quote:
    'rt-insp-quote m-0 px-2.5 py-2 border border-line bg-surface-sunken rounded-sm text-[12.5px] leading-[1.55] [overflow-wrap:anywhere]',
  vBtn: 'btn rt-insp-verify-btn min-h-7 px-3 py-1 text-xs motion-safe:transition-colors motion-safe:duration-150',
  draft:
    'rt-draft-badge inline-flex items-center px-2 py-0.5 rounded-pill bg-warn-bg text-warn text-[11.5px] font-semibold'
};

function OverrideForm(p: { target: InspectorTarget; store: ReviewTableStore; locked: boolean }) {
  const { target, store, locked } = p;
  const { doc, colId, isScreening, cell } = target;
  const { drafts } = store;
  const key = reviewCellDraftKey(target.tableId, doc.id, colId);
  const [valErr, setValErr] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setValErr(false), [key]);

  const draft = drafts.getDraft(key);
  const dirty = drafts.isDirty(key);
  const baseVal = isScreening ? normDec(cell?.value) : (cell?.value ?? '');
  const baseR = isScreening ? (cell?.reasoning ?? '') : undefined;
  const curVal = draft ? draft.value : baseVal;
  const curR = draft ? (draft.reasoning ?? '') : (baseR ?? '');
  const errMsg = valErr ? rt.reviewDraftEmptyError() : (draft?.error ?? '');
  const snap = (value: string, reasoning?: string) =>
    isScreening
      ? { value, reasoning: reasoning ?? '', baselineValue: baseVal, baselineReasoning: baseR }
      : { value, baselineValue: baseVal };
  const rec = (value: string, reasoning?: string) => {
    setValErr(false);
    drafts.setDraft(key, snap(value, reasoning));
    store.bumpDraft();
  };
  const onSubmit = async () => {
    if (store.isBusy() || drafts.getDraft(key)?.saving) {
      return;
    }
    const val = isScreening ? curVal : curVal.trim();
    if (!val) {
      setValErr(true);
      taRef.current?.focus({ preventScroll: true });
      return;
    }
    const reason = isScreening ? curR.trim() || undefined : undefined;
    setValErr(false);
    const seq = drafts.beginSave(key, snap(curVal, curR));
    store.bumpDraft();
    try {
      await store.setManualCell(doc.id, colId, val, reason, false);
      toast(t('Saved manual override.', '已保存人工覆写。'));
      drafts.commitSave(
        key,
        seq,
        isScreening ? { value: val, reasoning: reason ?? '' } : { value: val }
      );
      store.refreshView();
      store.bumpDraft();
    } catch (err) {
      drafts.failSave(key, seq, message(err));
      store.bumpDraft();
    }
  };
  const onDiscard = () => {
    setValErr(false);
    drafts.discard(key);
    store.bumpDraft();
  };
  const handleSubmit = (e: Event) => {
    e.preventDefault();
    void onSubmit();
  };
  const errId = errMsg ? 'rtInspErr' : undefined;
  return (
    <form class="rt-insp-edit grid gap-[5px]" onSubmit={handleSubmit}>
      <div class="rt-insp-edit-head flex items-center flex-wrap gap-2">
        <span class={I.lbl}>{t('✎ Manual override', '✎ 人工覆写')}</span>
        {dirty && <span class={I.draft}>{rt.reviewDraftUnsaved()}</span>}
      </div>
      {isScreening ? (
        <>
          <select
            class={I.sel}
            aria-label={t('Screening decision', '筛选结论')}
            aria-describedby={errId}
            value={curVal}
            onChange={e => rec((e.currentTarget as HTMLSelectElement).value, curR)}
          >
            {(['yes', 'maybe', 'no'] as const).map(d => (
              <option key={d} value={d}>
                {decisionLabel(d)}
              </option>
            ))}
          </select>
          <input
            type="text"
            class="search rt-insp-reason-in"
            aria-label={t('Override note', '覆写说明')}
            placeholder={t('Optional note…', '可选说明…')}
            value={curR}
            onInput={e => rec(curVal, (e.currentTarget as HTMLInputElement).value)}
          />
        </>
      ) : (
        <textarea
          ref={taRef}
          class={I.ta}
          rows={3}
          aria-label={t('Manual override value', '人工覆写内容')}
          placeholder={t('Edit extracted value…', '编辑提取内容…')}
          aria-invalid={valErr ? 'true' : undefined}
          aria-describedby={errId}
          value={curVal}
          onInput={e => rec((e.currentTarget as HTMLTextAreaElement).value)}
        />
      )}
      {errMsg && (
        <div class={`rt-insp-error ${RT.err}`} role="alert">
          <span id="rtInspErr" class="rt-insp-err-text flex-1 min-w-0 [overflow-wrap:anywhere]">
            {errMsg}
          </span>
          {!valErr && Boolean(draft?.error) && (
            <Btn
              class={`rt-insp-err-retry ${RT.errBtn}`}
              disabled={locked}
              onClick={() => void onSubmit()}
            >
              {rt.reviewDraftRetry()}
            </Btn>
          )}
        </div>
      )}
      <div class="rt-insp-edit-actions flex items-center flex-wrap gap-2">
        <button type="submit" class="btn primary rt-insp-save" disabled={locked}>
          {t('Save override', '保存覆写')}
        </button>
        {dirty && (
          <Btn class="btn rt-insp-discard" disabled={store.isBusy()} onClick={onDiscard}>
            {rt.reviewDraftDiscard()}
          </Btn>
        )}
      </div>
    </form>
  );
}

function CellInspector(p: { target: InspectorTarget; store: ReviewTableStore }) {
  const { target, store } = p;
  const { doc, colId, isScreening, cell } = target;
  const key = reviewCellDraftKey(target.tableId, doc.id, colId);
  const [verifying, setVerifying] = useState(false);
  const locked = store.isBusy() || Boolean(store.drafts.getDraft(key)?.saving) || verifying;
  const qSt = quoteStatusInfo(cell, doc.kind);
  const hSt = humanStatusInfo(cell);
  const link = evidenceLinkInfo(doc, cell);
  const verifiable = canHumanVerify(cell, doc.kind);
  const hKind = hSt.verified ? 'human-verified' : 'empty';
  const onVerify = async () => {
    if (locked || !verifiable) {
      return;
    }
    setVerifying(true);
    try {
      await store.setManualCell(doc.id, colId, undefined, undefined, true, !isHumanVerified(cell));
    } catch (err) {
      toast(message(err));
    } finally {
      setVerifying(false);
    }
  };
  const onJump = (e: MouseEvent) => {
    if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      store.jumpToPaper(doc.id, link.page, link.quote);
    }
  };
  const onRetry = () =>
    void store.runBatch('extract', 'cell', { docId: doc.id, colId, force: true });
  return (
    <>
      <div class={RT.inspBody}>
        <div class="rt-insp-status flex items-center flex-wrap gap-1.5">
          <span class={`rt-badge is-${qSt.kind} ${RT.badge} ${BADGE_TONE[qSt.kind]}`}>
            {qSt.text}
          </span>
          {cell?.sourceKind === 'abstract' && doc.kind !== 'abstract' && (
            <span class="rt-stale-note text-[11.5px] text-warn">
              {t('From abstract — PDF attached', '源自摘要，已附加 PDF')}
            </span>
          )}
        </div>
        {verifiable && (
          <div class="rt-insp-verify-row flex items-center justify-between flex-wrap gap-2">
            <span class={`rt-badge is-${hKind} ${RT.badge} ${BADGE_TONE[hKind]}`}>{hSt.text}</span>
            <Btn
              class={I.vBtn}
              aria-pressed={ab(hSt.verified)}
              title={hSt.verified ? rt.reviewUnverifyHint() : rt.reviewVerifyAction()}
              disabled={locked}
              onClick={() => void onVerify()}
            >
              {hSt.verified ? rt.reviewUnverifyAction() : rt.reviewVerifyAction()}
            </Btn>
          </div>
        )}
        <section class="rt-insp-sec grid gap-[5px]">
          <div class="rt-insp-sec-head flex items-center justify-between gap-1.5">
            <span class={I.lbl}>{t('Verbatim Quote', '原文引句')}</span>
            <span class="rt-insp-page text-[11.5px] text-purple font-semibold">
              {quotePage(doc.kind, link.hasLocatedPage, link.quoteLocated, cell?.page)}
            </span>
          </div>
          <blockquote class={I.quote}>
            {cell?.quote || t('No verbatim quote captured.', '未捕获原文引句。')}
          </blockquote>
        </section>
        <InspSec label={t('Reasoning', '判断依据')}>
          <p class="rt-insp-reason m-0 text-[13px] leading-[1.5] text-desk-ink [overflow-wrap:anywhere]">
            {cell?.reasoning || t('No reasoning recorded yet.', '暂无判断依据。')}
          </p>
        </InspSec>
        <OverrideForm target={target} store={store} locked={locked} />
      </div>
      <div class={RT.inspFoot}>
        <a class="btn primary rt-insp-jump me-auto no-underline" href={link.href} onClick={onJump}>
          {link.label}
        </a>
        {!isScreening && (
          <Btn class="btn rt-insp-retry" disabled={locked} onClick={onRetry}>
            {t('Retry cell', '重抽此格')}
          </Btn>
        )}
      </div>
    </>
  );
}

export function ReviewTableInspector({ store }: { store: ReviewTableStore }) {
  const absCache = useRef(new Map<string, string | null>());
  const headRef = useRef<HTMLDivElement>(null);
  const target = store.inspectorTarget();
  const paper = target ? null : store.inspectedPaper();
  const doc = target?.doc ?? paper;
  useLayoutEffect(() => void (doc && store.attachFloatBar(headRef.current, doc)), [store, doc]);
  if (!doc) {
    return null;
  }
  const close = () => {
    closeTagPopover();
    store.closeInspector();
  };
  const onKey = (e: KeyboardEvent) => {
    if (
      e.key === 'Escape' &&
      !e.isComposing &&
      !e.defaultPrevented &&
      !document.querySelector('.tp-popover')
    ) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };
  const meta = paper ? [paper.authors, paper.venue, paper.year].filter(Boolean).join(' · ') : '';
  const closeLbl = t('Close panel', '关闭侧栏');
  const aria = target ? t('Evidence Inspector', 'Evidence 证据核验') : rt.paperSummary();
  return (
    <>
      <div class={I.bg} onClick={close} />
      <aside class={I.aside} aria-label={aria} onKeyDown={onKey}>
        <div ref={headRef} class={I.head}>
          <div class="rt-insp-head-text flex-1 min-w-0 grid gap-[5px]">
            <h2 class={I.title}>{doc.paperTitle || doc.title}</h2>
            <div class="rt-insp-sub flex items-center flex-wrap gap-1.5 text-xs text-muted">
              {target && <span class="rt-insp-col">{target.colLabel}</span>}
              {meta && (
                <span class="rt-insp-meta text-xs text-muted [overflow-wrap:anywhere]">{meta}</span>
              )}
              <SrcBadge kind={doc.kind} />
            </div>
          </div>
          <Btn
            class="icon-btn rt-insp-close flex-none min-w-[30px] min-h-[30px] text-muted"
            aria-label={closeLbl}
            title={closeLbl}
            onClick={close}
          >
            <SvgIcon d={RESEARCH_ICON_PATHS.close} size={16} />
          </Btn>
        </div>
        {target ? (
          <CellInspector target={target} store={store} />
        ) : (
          <PaperInspectorBody doc={paper!} store={store} cache={absCache.current} />
        )}
      </aside>
    </>
  );
}
