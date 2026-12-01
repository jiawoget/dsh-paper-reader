import type { ComponentChildren, Ref } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { DocStatus, DocumentInfo } from '../../shared/types.js';
import { abstractOnlyLabel } from '../abstract-attach.js';
import { docHref, handleDocLinkClick } from '../library-url-state.js';
import { researchText } from '../research/labels.js';
import type { PaperFloatBar } from '../research/paper-float-bar.js';
import { TagPicker } from '../tag-picker.js';
import { GLYPH_PATHS, readerLabel as t } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import * as fmt from './library-format.js';
import type { DeletePreviewState, LibraryStore } from './library-store.js';

const MA = `${fmt.MOB_BTN} mobile:h-11`;
const C = {
  item: 'library-device-item grid grid-cols-[auto_minmax(0,1fr)_auto] max-[520px]:grid-cols-[auto_minmax(0,1fr)] items-start gap-1',
  chkWrap: `library-check-wrap inline-flex items-center justify-center min-w-6 min-h-6 ${fmt.MOB_BTN} mt-3 max-[520px]:mt-2 cursor-pointer rounded-sm`,
  chk: 'library-check w-4 h-4 mobile:w-6 mobile:h-6 m-0 accent-accent-solid cursor-pointer',
  tags: 'library-row-tags px-2 pb-2 pl-9 max-[520px]:px-1 max-[520px]:pb-1 min-w-0',
  dot: "library-res-dot inline-flex items-center gap-1 px-2 py-1 rounded-pill bg-lavender text-purple text-xs font-[650] leading-[1.2] whitespace-nowrap before:content-[''] before:w-1.5 before:h-1.5 before:rounded-full before:bg-current before:flex-none",
  acts: 'library-item-actions flex items-center gap-[3px] flex-none mt-2 max-[520px]:col-span-full max-[520px]:justify-end max-[520px]:flex-wrap max-[520px]:gap-1 max-[520px]:mt-0 max-[520px]:pb-2',
  ico: `icon-btn min-w-8 h-8 ${MA} text-muted hover:text-purple`,
  star: `icon-btn min-w-8 h-8 ${MA} text-muted hover:text-purple library-star aria-pressed:text-purple [&[aria-pressed=true]_svg]:fill-current`,
  del: 'library-delete-panel col-span-full grid gap-2 mt-1 mb-2 px-4 py-3 rounded-md bg-surface-sunken',
  err: 'library-rename-error m-0 text-xs leading-[1.4] text-danger',
  cur: 'library-current flex-none text-muted text-xs leading-[1.45]'
};

export const Btn = (p: {
  elRef?: Ref<HTMLButtonElement>;
  cls: string;
  off?: boolean;
  busy?: boolean;
  on?: () => void;
  lbl?: string;
  pressed?: 'true' | 'false';
  type?: 'button' | 'submit';
  icon?: string;
  children?: ComponentChildren;
}) => (
  <button
    ref={p.elRef}
    type={p.type ?? 'button'}
    class={p.cls}
    aria-pressed={p.pressed}
    aria-busy={p.busy ? 'true' : undefined}
    aria-label={p.lbl}
    title={p.lbl}
    disabled={p.off}
    onClick={p.on}
  >
    {p.icon && <SvgIcon d={p.icon} size={14} />}
    {p.children}
  </button>
);
function previewText(st?: DeletePreviewState): string {
  if (!st || st.status === 'loading') {
    return t('Checking linked items…', '正在统计关联数据…');
  }
  return st.status === 'ready' ? fmt.formatDeleteSummary(st.preview) : st.error;
}

function RenameRow({ doc, store }: { doc: DocumentInfo; store: LibraryStore }) {
  const inRef = useRef<HTMLInputElement | null>(null);
  const errRef = useRef<HTMLParagraphElement | null>(null);
  const [draft, setDraft] = useState(doc.title);
  const [err, setErr] = useState('');
  const [errSeq, setErrSeq] = useState(0);
  const { busyKey, run } = fmt.useBusyAction();
  const errId = `library-rename-err-${doc.id}`;
  const lbl = t('Document title', '文档标题');
  const cancel = () =>
    store.patch({ editingDocId: '', focusRestore: { id: doc.id, kind: 'rename' } });
  useLayoutEffect(() => {
    inRef.current?.focus();
    inRef.current?.select();
  }, []);
  useLayoutEffect(() => {
    if (err) {
      errRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [err, errSeq]);
  const onSubmit = (e: Event) => {
    e.preventDefault();
    if (!draft.trim()) {
      setErr(t('Title cannot be empty.', '文档标题不能为空。'));
      setErrSeq(n => n + 1);
      inRef.current?.focus();
      return;
    }
    setErr('');
    run('save', () => store.renameDoc(doc.id, draft.trim()));
  };
  const onIn = (e: Event) => {
    const v = (e.currentTarget as HTMLInputElement).value;
    setDraft(v);
    if (err && v.trim()) {
      setErr('');
    }
  };
  const errA = err ? { 'aria-invalid': 'true' as const, 'aria-describedby': errId } : {};
  const renRow = 'library-rename-row flex items-center gap-2 max-[520px]:flex-wrap';
  const inCls = 'search flex-1 aria-[invalid=true]:border-danger';
  return (
    <form
      class="library-rename grid gap-1 px-1 py-2"
      noValidate
      onSubmit={onSubmit}
      onKeyDown={e => fmt.onEsc(e, cancel)}
    >
      <div class={renRow}>
        <input
          ref={inRef}
          class={inCls}
          name="documentTitle"
          autoComplete="off"
          maxLength={250}
          required
          value={draft}
          aria-label={lbl}
          placeholder={lbl}
          {...errA}
          onInput={onIn}
        />
        <Btn type="submit" cls={`btn primary ${fmt.MOB_BTN}`} off={Boolean(busyKey)}>
          {t('Save', '保存')}
        </Btn>
        <Btn cls={`btn ${fmt.MOB_BTN}`} on={cancel}>
          {t('Cancel', '取消')}
        </Btn>
      </div>
      <p ref={errRef} id={errId} class={C.err} role="alert" hidden={!err}>
        {err}
      </p>
    </form>
  );
}

function DeleteConfirmPanel({
  doc,
  store,
  tag
}: {
  doc: DocumentInfo;
  store: LibraryStore;
  tag?: string;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const { busyKey, run } = fmt.useBusyAction();
  const cancel = () =>
    store.patch({ confirmingDocId: '', focusRestore: { id: doc.id, kind: 'delete' } });
  useLayoutEffect(() => {
    boxRef.current?.scrollIntoView({ block: 'nearest' });
    cancelRef.current?.focus({ preventScroll: true });
  }, []);
  const trashLbl = t('Move to Trash', '移入回收站');
  const busy = Boolean(busyKey);
  const onUntag = () => tag && run('u', () => store.removeActiveTag(doc.id, tag));
  const onDel = () => run('d', () => store.deleteSingle(doc.id));
  return (
    <div
      ref={boxRef}
      class={C.del}
      role="region"
      aria-label={t('Confirm document removal', '确认移除文档')}
      onKeyDown={e => fmt.onEsc(e, cancel)}
    >
      <p class="library-delete-impact m-0 text-[13px] text-desk-ink tabular-nums">
        {previewText(store.deletePreviews.value[doc.id])}
      </p>
      <div class="library-delete-actions flex items-center flex-wrap gap-2">
        {tag && (
          <Btn cls={`btn library-untag-btn ${fmt.MOB_BTN}`} off={busy} on={onUntag}>
            {t(`Remove from "${tag}"`, `仅从「${tag}」移出`)}
          </Btn>
        )}
        <Btn cls={fmt.DANGER_BTN} lbl={trashLbl} off={busy} on={onDel}>
          {trashLbl}
        </Btn>
        <Btn elRef={cancelRef} cls={`btn ${fmt.MOB_BTN}`} on={cancel}>
          {researchText.resourceCancel()}
        </Btn>
      </div>
    </div>
  );
}

export function DocumentRow({
  doc,
  store,
  floatBar,
  edition
}: {
  doc: DocumentInfo;
  store: LibraryStore;
  floatBar: PaperFloatBar;
  edition: readonly [number, number];
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const renRef = useRef<HTMLButtonElement | null>(null);
  const delRef = useRef<HTMLButtonElement | null>(null);
  const openBusy = useRef(false);
  const { busyKey, run } = fmt.useBusyAction();
  const u = store.ui.value;
  const editing = u.editingDocId === doc.id;
  const confirming = u.confirmingDocId === doc.id;

  useEffect(() => {
    if (!editing && !confirming && wrapRef.current) {
      floatBar.attach(wrapRef.current, { doc, inLibrary: true });
    }
  }, [editing, confirming, doc, floatBar]);
  useLayoutEffect(() => {
    if (editing || confirming || u.focusRestore?.id !== doc.id) {
      return;
    }
    const kind = u.focusRestore.kind;
    store.patch({ focusRestore: null });
    (kind === 'rename' ? renRef.current : delRef.current)?.focus({ preventScroll: true });
  }, [editing, confirming, u.focusRestore, doc.id, store]);

  if (editing) {
    return <RenameRow doc={doc} store={store} />;
  }
  const isCurrent = doc.id === store.app.doc.id;
  const pending = store.pendingCounts.value[doc.id] ?? 0;
  const details = fmt.formatDocDetails(doc, edition[0], edition[1]);
  const starred = Boolean(doc.meta?.starred);
  const curStatus: DocStatus = doc.meta?.status ?? 'unread';
  const statusLbl = t(
    `Reading status: ${fmt.statusText(curStatus)}`,
    `阅读状态：${fmt.statusText(curStatus)}`
  );
  const tagF = store.filters.value.tag.toLocaleLowerCase();
  const activeTag = tagF
    ? (doc.meta?.tags ?? []).find(x => x.toLocaleLowerCase() === tagF)
    : undefined;
  const badgeTip = pending > 0 ? researchText.resourcePendingBadge(pending) : '';
  const busy = Boolean(busyKey);
  const starLbl = starred ? t('Remove star', '取消星标') : t('Star document', '标星文档');
  const renLbl = t('Rename document', '重命名文档');
  const delLbl = t('Delete document', '删除文档');
  const onChk = (e: MouseEvent) => {
    e.stopPropagation();
    store.toggleSelect(doc.id, (e.currentTarget as HTMLInputElement).checked, e.shiftKey);
  };
  const onOpen = (e: MouseEvent) => handleDocLinkClick(e, () => store.openDoc(doc), openBusy);
  const onStar = () => run('s', () => store.triageDoc(doc, 'star'));
  const onSt = () => run('t', () => store.triageDoc(doc, 'status'));
  const onRen = () => store.patch({ confirmingDocId: '', editingDocId: doc.id });
  const onDel = () => store.startConfirmDelete(doc.id);
  const aiOn = store.app.state?.settings.aiMode !== 'unconfigured';

  return (
    <div
      ref={wrapRef}
      class={C.item}
      data-doc-id={doc.id}
      data-paper-float={confirming ? undefined : '1'}
    >
      <label class={C.chkWrap}>
        <input
          type="checkbox"
          class={C.chk}
          data-doc-id={doc.id}
          checked={store.selectedIds.value.has(doc.id)}
          aria-label={researchText.selectPaper()}
          onClick={onChk}
        />
      </label>
      <div class="library-doc-main grid gap-1 min-w-0">
        <a
          class={`doc-row ${fmt.DOC_BTN}`}
          href={docHref(doc.id)}
          aria-current={isCurrent ? 'true' : undefined}
          onClick={onOpen}
        >
          <SvgIcon d={fmt.docIconPath(doc)} size={18} />
          <span class="library-row-text">
            <span class="library-row-heading flex items-center flex-wrap gap-1.5">
              <strong>{doc.title}</strong>
              {doc.kind === 'abstract' && (
                <span class="library-kind-badge inline-flex items-center px-2 py-0.5 rounded-pill text-xs font-semibold leading-[1.4] bg-warn-bg text-warn border border-warn-border">
                  {abstractOnlyLabel()}
                </span>
              )}
              {pending > 0 && (
                <span class={C.dot} aria-label={badgeTip} title={badgeTip}>
                  {pending}
                </span>
              )}
            </span>
            <small title={details.title}>{details.text}</small>
          </span>
          {isCurrent && <small class={C.cur}>{t('Open', '正在阅读')}</small>}
        </a>
        <div class={C.tags}>
          <TagPicker
            doc={doc}
            compact
            getTaxonomy={store.getTaxonomy}
            aiConfigured={aiOn}
            onMetaUpdated={m => store.onTagMeta(doc.id, m)}
          />
        </div>
      </div>
      {confirming ? (
        <DeleteConfirmPanel doc={doc} store={store} tag={activeTag} />
      ) : (
        <div class={C.acts}>
          <Btn
            cls={C.star}
            icon={GLYPH_PATHS.star}
            lbl={starLbl}
            pressed={starred ? 'true' : 'false'}
            off={busy}
            on={onStar}
          />
          <button
            type="button"
            class={`btn library-status-btn min-h-7 py-0.5 px-2 data-[status=done]:text-success data-[status=done]:border-success ${MA}`}
            data-status={curStatus}
            aria-label={statusLbl}
            title={statusLbl}
            disabled={busy}
            onClick={onSt}
          >
            {fmt.statusText(curStatus)}
          </button>
          {!doc.isSample && (
            <>
              <Btn elRef={renRef} cls={C.ico} icon={GLYPH_PATHS.edit} lbl={renLbl} on={onRen} />
              <Btn elRef={delRef} cls={C.ico} icon={GLYPH_PATHS.trash} lbl={delLbl} on={onDel} />
            </>
          )}
        </div>
      )}
    </div>
  );
}
