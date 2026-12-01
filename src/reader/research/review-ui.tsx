import type { ComponentChildren, ComponentProps } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { formatCompactAuthors } from '../../shared/citation-authors.js';
import type { ExtractionCellState } from '../../shared/review-types.js';
import { collectLibraryTags } from '../../shared/tags.js';
import type { DocumentInfo } from '../../shared/types.js';
import { DocResourcesPanel } from '../doc-resources-panel.js';
import { closeTagPopover, mountTagPicker } from '../tag-picker.js';
import { api } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { RESEARCH_ICON_PATHS } from './icons.js';
import { researchText as rt, researchViewName } from './labels.js';
import {
  coverageLabel,
  type CellBadgeInfo,
  type CellBadgeKind,
  type CellDisplayInfo
} from './review-cell-status.js';
import type { ReviewPaperAction, ReviewTableStore } from './review-table-state.js';

export const ab = (v: boolean) => (v ? 'true' : 'false') as 'true' | 'false';
export const Btn = (p: ComponentProps<'button'>) => <button type="button" {...p} />;
export const InspSec = (p: { label: string; children: ComponentChildren }) => (
  <section class="rt-insp-sec grid gap-[5px]">
    <span class="rt-insp-label text-[11.5px] font-[650] text-muted">{p.label}</span>
    {p.children}
  </section>
);
export const BADGE_TONE: Record<CellBadgeKind, string> = {
  'human-verified': 'bg-[var(--cm-lib-bg)] text-[var(--cm-lib-ink)] border border-[var(--cm-lib)]',
  located: 'bg-surface-sunken text-purple border border-[var(--quote-border)]',
  manual: 'bg-lavender text-purple border border-[var(--quote-border)]',
  unverified: 'bg-warn-bg text-warn border border-warn-border',
  error: 'bg-danger-bg text-danger border border-danger-border',
  empty: 'bg-surface-sunken text-muted border border-line'
};
const STATE_TONE: Record<ExtractionCellState, string> = {
  not_run: 'bg-transparent border-dashed border-line text-muted',
  insufficient_source: 'bg-warn-bg text-warn border-warn-border',
  failed: 'bg-danger-bg text-danger border-danger-border',
  not_reported: 'bg-surface-sunken text-muted border-line',
  extracted: 'bg-surface-sunken text-muted border-line'
};
const BADGES_CLS = 'rt-paper-badges flex items-center flex-wrap gap-1 [&_.rt-src-badge]:mt-0';
const ACT_CLS =
  'btn rt-paper-action inline-flex items-center gap-1 min-h-8 px-3 py-1 text-xs motion-safe:transition-colors motion-safe:duration-150';
type AbsState = 'loading' | 'ready' | 'empty' | 'error';
const ACTIONS: readonly [ReviewPaperAction, () => string][] = [
  ['read', rt.readMode],
  ['ask-ai', rt.askAi],
  ['citations', () => researchViewName('citations')],
  ['citation-map', () => researchViewName('citation-map')]
];
const ABS_MSG: Partial<Record<AbsState, () => string>> = {
  loading: rt.abstractLoading,
  empty: rt.noAbstract
};
export const RT = {
  stopBtn: 'btn rt-stop-btn border-danger-border text-danger bg-danger-bg font-semibold',
  pressed:
    'aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold',
  dirtyDot:
    "data-[dirty=true]:before:content-[''] data-[dirty=true]:before:flex-none data-[dirty=true]:before:size-1.5 data-[dirty=true]:before:rounded-pill data-[dirty=true]:before:bg-warn",
  badge:
    'flex-none inline-flex items-center px-1.5 py-px rounded-pill text-[11.5px] font-[650] leading-[1.35] whitespace-nowrap',
  ctrlBar:
    'flex items-center flex-wrap gap-2 max-[700px]:flex-nowrap max-[700px]:overflow-x-auto max-[700px]:[scrollbar-width:none] max-[700px]:[&>*]:flex-none',
  empty: 'rt-empty max-w-[480px] mx-auto my-12 text-center text-muted text-[13px]',
  src: 'rt-src-badge self-start justify-self-start inline-flex items-center mt-1 px-[7px] py-px rounded-pill text-[11px] font-semibold whitespace-nowrap',
  pill: 'inline-flex items-center px-2 py-0.5 rounded-pill text-[11.5px] font-medium leading-[1.35] border',
  pBtn: 'rt-paper-btn group grid gap-1 w-full p-1 rounded-sm text-start text-desk-ink hover:bg-surface-tint focus-visible:bg-surface-tint mobile:content-center motion-safe:transition-colors motion-safe:duration-150',
  pTit: 'rt-paper-title block text-[13px] font-[620] leading-[1.35] [overflow-wrap:anywhere] group-hover:text-purple group-hover:underline group-focus-visible:text-purple group-focus-visible:underline',
  pMeta: 'rt-paper-meta block text-xs text-muted leading-[1.35] [overflow-wrap:anywhere]',
  err: 'flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm bg-danger-bg text-danger text-xs leading-[1.4]',
  errBtn: 'btn flex-none min-h-7 px-2.5 py-0.5 text-xs',
  inspBody:
    'rt-insp-body flex-1 min-h-0 overflow-auto overscroll-contain p-3 grid content-start gap-3',
  inspFoot:
    'rt-insp-foot flex items-center justify-end flex-wrap gap-2 px-3 py-2.5 border-t border-line bg-paper flex-none'
};

export function usePaperRow<T extends HTMLElement>(store: ReviewTableStore, doc: DocumentInfo) {
  const ref = useRef<T>(null);
  const view = store.view.value;
  const checkbox = useMemo(
    () => store.triage?.makeCheckbox(doc.id) ?? null,
    [store.triage, doc.id]
  );
  const relPill = useMemo(
    () => store.triage?.makeRelevancePill(doc.id) ?? null,
    [store.triage, doc.id, view]
  );
  useLayoutEffect(() => store.attachFloatBar(ref.current, doc), [store, doc]);
  return { ref, checkbox, relPill };
}

export function DomSlot({ node }: { node: Node | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const h = ref.current;
    if (!h) {
      return;
    }
    h.replaceChildren(...(node ? [node] : []));
    return () => h.replaceChildren();
  }, [node]);
  return <span ref={ref} class="contents" />;
}

export const SrcBadge = ({ kind }: { kind: DocumentInfo['kind'] }) => {
  const tone =
    kind === 'abstract'
      ? 'is-abstract bg-warn-bg text-warn border border-warn-border'
      : 'is-pdf bg-[var(--cm-lib-bg)] text-[var(--cm-lib-ink)] border border-[var(--cm-lib)]';
  return <span class={`${RT.src} ${tone}`}>{coverageLabel(kind)}</span>;
};

export const PaperBadges = (p: {
  kind: DocumentInfo['kind'];
  pill: Node | null;
  cls?: string;
  children?: ComponentChildren;
}) => (
  <div class={p.cls ?? BADGES_CLS}>
    <SrcBadge kind={p.kind} />
    <DomSlot node={p.pill} />
    {p.children}
  </div>
);

export const MiniCellBadge = ({ badge }: { badge: CellBadgeInfo }) => (
  <span
    class={`rt-cell-badge is-${badge.kind} ${RT.badge} ${BADGE_TONE[badge.kind]}`}
    title={badge.full}
  >
    {badge.short}
  </span>
);

export const CellText = ({ info }: { info: CellDisplayInfo }) =>
  info.isStatePill ? (
    <span class={`rt-state-pill is-${info.state} ${RT.pill} ${STATE_TONE[info.state]}`}>
      {info.text}
    </span>
  ) : (
    <>{info.text}</>
  );

export function PaperBtn(p: {
  doc: DocumentInfo;
  selected: boolean;
  onOpen: (id: string) => void;
}) {
  const { doc, selected, onOpen } = p;
  const meta = [formatCompactAuthors(doc.authors, doc.authorList), doc.year]
    .filter(Boolean)
    .join(' · ');
  const cls = selected ? `${RT.pBtn} is-selected bg-lavender` : RT.pBtn;
  const tit = `${RT.pTit} ${selected ? 'text-purple' : 'text-desk-ink'}`;
  return (
    <Btn
      class={cls}
      data-doc-id={doc.id}
      title={rt.paperSummary()}
      aria-pressed={ab(selected)}
      onClick={() => onOpen(doc.id)}
    >
      <span class={tit}>{doc.paperTitle || doc.title}</span>
      {meta && <span class={RT.pMeta}>{meta}</span>}
    </Btn>
  );
}

function usePaperAbstract(doc: DocumentInfo, cache: Map<string, string | null>) {
  const seqRef = useRef(0);
  const [abs, setAbs] = useState<{ state: AbsState; text: string }>({ state: 'loading', text: '' });
  const load = (force = false) => {
    const [seq, key, inline] = [++seqRef.current, `${doc.id}:${doc.kind}`, doc.abstract?.trim()];
    const commit = (text: string | null) => {
      cache.set(key, text);
      if (text) {
        doc.abstract = text;
      }
      setAbs(text ? { state: 'ready', text } : { state: 'empty', text: '' });
    };
    if (!force && (inline || cache.has(key))) {
      commit(inline || cache.get(key) || null);
      return;
    }
    setAbs({ state: 'loading', text: '' });
    void api('library.abstract', { docId: doc.id }).then(
      res => seq === seqRef.current && commit(res.abstract?.trim() || null),
      () => seq === seqRef.current && setAbs({ state: 'error', text: '' })
    );
  };
  useEffect(() => {
    load(false);
    return () => void ++seqRef.current;
  }, [doc.id, doc.kind]);
  return [abs, () => load(true)] as const;
}

export function PaperInspectorBody(p: {
  doc: DocumentInfo;
  store: ReviewTableStore;
  cache: Map<string, string | null>;
}) {
  const { doc, store, cache } = p;
  const tagsRef = useRef<HTMLDivElement>(null);
  const [abs, retry] = usePaperAbstract(doc, cache);
  useLayoutEffect(() => {
    const h = tagsRef.current;
    if (!h) {
      return;
    }
    closeTagPopover();
    const unmount = mountTagPicker(h, {
      doc,
      compact: true,
      getTaxonomy: () => {
        const u = store.ui.value;
        return collectLibraryTags(u.docs.length ? u.docs : [doc], u.topics);
      },
      aiConfigured: Boolean(store.shell?.aiConfigured?.()),
      onMetaUpdated: next => store.onTagsUpdated(doc.id, next)
    });
    return () => {
      closeTagPopover();
      unmount();
    };
  }, [doc.id, store]);
  const qa = rt.paperQuickActions();
  const muted = abs.state === 'loading' || abs.state === 'empty';
  const absCls = `rt-insp-abstract m-0 text-sm leading-[1.6] [overflow-wrap:anywhere] ${muted ? 'is-muted text-muted' : 'text-desk-ink'}`;
  return (
    <>
      <div class={`${RT.inspBody} rt-insp-paper-body`}>
        <InspSec label={qa}>
          <div
            class="rt-paper-actions flex items-center flex-wrap gap-2"
            role="group"
            aria-label={qa}
          >
            {ACTIONS.map(([k, lbl]) => (
              <Btn
                key={k}
                class={ACT_CLS}
                data-action={k}
                onClick={() => store.runPaperAction(k, doc)}
              >
                <SvgIcon d={RESEARCH_ICON_PATHS[k]} size={18} />
                <span>{lbl()}</span>
              </Btn>
            ))}
          </div>
        </InspSec>
        <InspSec label={rt.tagsHeading()}>
          <div ref={tagsRef} class="rt-insp-tags" />
        </InspSec>
        <div class="rt-insp-res">
          <DocResourcesPanel
            key={doc.id}
            docId={doc.id}
            docs={store.ui.value.docs}
            onOpenDoc={id => store.jumpToPaper(id, 1)}
          />
        </div>
        <InspSec label={rt.abstractHeading()}>
          <p
            class={absCls}
            data-state={abs.state}
            aria-busy={abs.state === 'loading' ? 'true' : undefined}
            hidden={abs.state === 'error'}
          >
            {ABS_MSG[abs.state]?.() ?? abs.text}
          </p>
          <div class={`rt-insp-abs-error ${RT.err}`} role="alert" hidden={abs.state !== 'error'}>
            <span class="rt-insp-err-text flex-1 min-w-0 [overflow-wrap:anywhere]">
              {rt.abstractLoadFailed()}
            </span>
            <Btn class={`rt-insp-abs-retry ${RT.errBtn}`} onClick={retry}>
              {rt.reviewDraftRetry()}
            </Btn>
          </div>
        </InspSec>
      </div>
      <div class={RT.inspFoot}>
        <Btn
          class="btn primary rt-insp-open me-auto no-underline"
          onClick={() => store.runPaperAction('read', doc)}
        >
          {`${rt.openInReader()} ↗`}
        </Btn>
      </div>
    </>
  );
}
