import { useLayoutEffect, useMemo, useRef } from 'preact/hooks';
import { readerLabel as t } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { mountIsland } from '../ui-kit/mount.js';
import { infoTip } from './icons.js';
import { researchText as rt } from './labels.js';
import { ReviewExtractSubBar, ReviewMatrixGrid } from './review-matrix-grid.js';
import { ReviewScreeningList, ReviewScreeningSubBar } from './review-screening-list.js';
import { ReviewTableInspector } from './review-table-inspector.js';
import { ReviewTableStore } from './review-table-state.js';
import { ab, Btn, DomSlot, RT } from './review-ui.js';
import type { ResearchViewModule } from './state.js';

const STEPS = [
  ['screening', rt.screeningStep, rt.screeningTip],
  ['extraction', rt.extractionStep, rt.extractionTip]
] as const;
const FMTS = [
  ['markdown', rt.exportMd],
  ['csv', rt.exportCsv]
] as const;
const EXP =
  'aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] aria-expanded:font-semibold';
const V = {
  view: 'rt-view mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-h-11 mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-w-11',
  steps:
    'rt-steps inline-flex items-center gap-1 p-1 border border-line rounded-sm bg-surface-sunken max-[700px]:flex-1 max-[700px]:min-w-0 max-[700px]:p-0 max-[700px]:border-0 max-[700px]:bg-transparent max-[700px]:overflow-visible',
  stepBtn: `btn rt-step-btn flex-none min-h-7 px-3 py-1 border-transparent bg-transparent text-[13px] whitespace-nowrap max-[700px]:px-2 max-[700px]:text-xs motion-safe:transition-colors motion-safe:duration-150 ${RT.pressed}`,
  toolsBtn: `btn rt-tools-toggle hidden max-[700px]:inline-flex max-[700px]:flex-none max-[700px]:px-2 ${EXP}`,
  expTog: `btn rt-export-toggle min-w-8 px-2 py-1 border-s-0 rounded-s-none ${EXP}`,
  expMenu:
    'rt-export-menu absolute end-0 top-[calc(100%+4px)] z-30 min-w-[164px] p-1 border border-line rounded-md bg-surface-popover shadow-popover grid gap-1 max-[700px]:start-0 max-[700px]:end-auto',
  expItem:
    'rt-export-item flex items-center w-full min-h-8 px-3 py-1 rounded-sm text-desk-ink text-[13px] text-start whitespace-nowrap hover:bg-lavender hover:text-purple focus-visible:bg-lavender focus-visible:text-purple motion-safe:transition-colors motion-safe:duration-150',
  subbar:
    'rt-subbar px-3 py-2 border-t border-line bg-surface-sunken grid gap-2 max-[700px]:px-2 max-[700px]:py-0 max-[700px]:gap-1',
  prog: 'rt-progress flex-none px-3 py-1 border-b border-line bg-surface-sunken text-xs text-muted empty:hidden',
  body: 'rt-body-scroll flex-1 min-w-0 min-h-0 overflow-auto overscroll-contain flex flex-col',
  content:
    'rt-content flex-1 min-w-0 min-h-0 overflow-y-auto flex flex-col max-[700px]:flex-[1_0_auto] max-[700px]:overflow-visible'
};

function ReviewTableApp({ store }: { store: ReviewTableStore }) {
  const s = store.ui.value;
  const topRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tips = useMemo(() => STEPS.map(([, lbl, tip]) => infoTip(tip(), lbl())), []);
  useLayoutEffect(() => {
    const [top, body, content] = [topRef.current, bodyRef.current, contentRef.current];
    store.topEl = top ?? undefined;
    store.bodyEl = body ?? undefined;
    store.contentEl = content ?? undefined;
    if (content) {
      store.triage?.bindHost(content);
    }
    const ps = store.pendingScroll;
    if (ps && s.table && body) {
      store.pendingScroll = null;
      body.scrollTop = ps.top;
      const tw = body.querySelector('.rt-table-wrap');
      if (tw) {
        tw.scrollLeft = ps.left;
      }
    }
    return () => void (store.topEl = store.bodyEl = store.contentEl = undefined);
  }, [store, s.table, s.step]);

  const curIds = store.activeIds();
  const inspOpen = Boolean(store.inspectorTarget() || store.inspectedPaper());
  const expDis = store.isBusy() || !curIds.length;
  const expTip = curIds.length ? '' : store.emptyScopeMsg();
  const menuLbl = rt.exportMenu();
  const headCls = `rt-head flex items-center flex-wrap gap-2 px-3 py-2 max-[700px]:px-2 max-[700px]:py-0 max-[700px]:gap-1${s.toolsOpen ? '' : ' max-[700px]:flex-nowrap'}`;
  const toolsCls = `rt-head-tools ms-auto flex items-center flex-wrap gap-2 ${s.toolsOpen ? 'max-[700px]:w-full max-[700px]:pt-1 max-[700px]:border-t max-[700px]:border-line' : 'max-[700px]:hidden'}`;
  const splitCls = `rt-split grid min-h-0 overflow-hidden relative grid-cols-[minmax(0,1fr)]${inspOpen ? ' min-[1221px]:grid-cols-[minmax(0,1fr)_370px]' : ''}`;
  const togTools = () => store.patch({ toolsOpen: !s.toolsOpen, exportMenuOpen: false });
  const togMenu = (e: MouseEvent) => {
    e.stopPropagation();
    store.patch({ exportMenuOpen: !s.exportMenuOpen });
  };
  return (
    <section class={V.view}>
      <header ref={topRef} class="rt-top" data-tools-open={s.toolsOpen ? 'true' : undefined}>
        <div class={headCls}>
          <div class={V.steps} role="group" aria-label={t('Review steps', '筛选与提取步骤')}>
            {STEPS.map(([id, lbl], i) => (
              <div key={id} class="rt-step-item inline-flex items-center gap-1 max-[700px]:gap-0">
                <Btn
                  class={V.stepBtn}
                  data-step={id}
                  aria-pressed={ab(s.step === id)}
                  onClick={() => store.switchStep(id)}
                >
                  {lbl()}
                </Btn>
                <DomSlot node={tips[i]} />
              </div>
            ))}
          </div>
          <Btn class={V.toolsBtn} aria-expanded={ab(s.toolsOpen)} onClick={togTools}>
            {t('Tools', '工具')}
          </Btn>
          <div class={toolsCls}>
            <div class="rt-export-wrap relative inline-flex items-stretch">
              <Btn
                class="btn rt-export-btn rounded-e-none"
                disabled={expDis}
                title={expTip}
                onClick={() => store.doExport('markdown')}
              >
                {rt.exportLabel()}
              </Btn>
              <Btn
                class={V.expTog}
                aria-label={menuLbl}
                title={menuLbl}
                aria-haspopup="menu"
                aria-expanded={ab(s.exportMenuOpen)}
                disabled={expDis}
                onClick={togMenu}
              >
                <SvgIcon d="M6 9l6 6 6-6" size={14} />
              </Btn>
              <div class={V.expMenu} role="menu" hidden={!s.exportMenuOpen}>
                {FMTS.map(([fmt, lbl]) => (
                  <Btn
                    key={fmt}
                    class={V.expItem}
                    role="menuitem"
                    data-format={fmt}
                    onClick={() => store.doExport(fmt)}
                  >
                    {lbl()}
                  </Btn>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div class={V.subbar}>
          {s.step === 'screening' ? (
            <ReviewScreeningSubBar store={store} />
          ) : (
            <ReviewExtractSubBar store={store} />
          )}
        </div>
        <DomSlot node={store.designUndo?.stripEl ?? null} />
      </header>
      <div class={splitCls} data-inspector-open={String(inspOpen)}>
        <div class="rt-main-pane col-start-1 row-start-1 flex flex-col min-w-0 min-h-0 bg-paper">
          <div ref={bodyRef} class={V.body}>
            <div class={V.prog} role="status">
              {s.statusMsg}
            </div>
            <DomSlot node={store.triage?.barEl ?? null} />
            <DomSlot node={store.triage?.bulkEl ?? null} />
            <div ref={contentRef} class={V.content}>
              {s.step === 'screening' ? (
                <ReviewScreeningList store={store} />
              ) : (
                <ReviewMatrixGrid store={store} />
              )}
            </div>
            <DomSlot node={store.triage?.pagerEl ?? null} />
          </div>
        </div>
        <ReviewTableInspector store={store} />
      </div>
      <DomSlot node={store.colPicker?.root ?? null} />
    </section>
  );
}

export function createReviewTableView(): ResearchViewModule {
  const store = new ReviewTableStore();
  let dispose: (() => void) | undefined;
  return {
    id: 'review-table',
    saveState: () => store.saveState(),
    handleEscape: () => store.handleEscape(),
    onDocumentMutated: (id, del) => store.onDocumentMutated(id, del),
    mount(host, ctx, initialState) {
      const done = store.mount(ctx, initialState);
      dispose = mountIsland(host, <ReviewTableApp store={store} />);
      return done;
    },
    unmount() {
      dispose?.();
      dispose = undefined;
      store.unmount();
    }
  };
}
