import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { ChatComposer, ChatQuestionRow } from '../chat/chat-primitives.js';
import { ChatStreamingRow, DomSlot } from '../chat/markdown-body.js';
import { useStickToBottom } from '../chat/use-chat-stream.js';
import { message, readerLabel as t, toast } from '../ui.js';
import { mountIsland } from '../ui-kit/mount.js';
import { researchText } from './labels.js';
import { LibraryChatScopePane } from './library-chat-scope-pane.js';
import { MAX_SCOPE } from './library-chat-scope.js';
import { LibraryChatStore } from './library-chat-store.js';
import {
  LC,
  LibraryChatPopover,
  LibraryChatTurn,
  LibraryChatWelcome,
  type PopoverState
} from './library-chat-thread.js';
import type { ResearchViewModule } from './state.js';

const V = {
  view: 'lc-view grid grid-cols-[minmax(0,1fr)] min-[1221px]:data-[scope-open=true]:grid-cols-[minmax(0,1fr)_320px] flex-1 min-h-0 h-full relative overflow-hidden mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-h-11 mobile:[&_:is(button,a[href],select,input:not([type=checkbox]),textarea)]:min-w-11',
  pane: 'lc-chat-pane col-start-1 row-start-1 flex flex-col min-w-0 min-h-0 bg-paper',
  head: 'lc-head flex items-center gap-3 px-5 py-3 border-0 border-b border-line bg-paper flex-none min-w-0 max-[700px]:px-2 max-[700px]:py-0.5 max-[700px]:gap-1.5',
  pill: `btn lc-scope-pill min-h-7 px-2.5 py-[3px] text-xs whitespace-nowrap max-[700px]:flex-1 max-[700px]:min-w-0 max-[700px]:justify-start max-[700px]:whitespace-normal max-[700px]:text-start max-[700px]:leading-tight max-[700px]:px-2.5 max-[700px]:py-1.5 ${LC.pill}`,
  scopeTog:
    'btn lc-scope-toggle max-[700px]:hidden aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] aria-expanded:font-semibold',
  branchBar:
    'lc-branch-bar flex items-center gap-2 px-5 py-2 max-[700px]:px-2 max-[700px]:py-1 border-0 border-b border-line bg-paper overflow-x-auto flex-none',
  branchBtn:
    'btn lc-branch-btn flex-none min-h-7 max-w-[240px] px-3 py-1 rounded-pill text-xs whitespace-nowrap overflow-hidden text-ellipsis mobile:min-h-11 mobile:min-w-11 mobile:px-3 mobile:py-2 aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold aria-pressed:opacity-100 motion-safe:transition-colors motion-safe:duration-150',
  cap: 'lc-cap-banner px-3.5 py-1.5 text-xs leading-[1.4] flex-none border-0 border-b border-warn-border bg-warn-bg text-warn',
  err: 'lc-error-banner px-3.5 py-1.5 text-xs leading-[1.4] flex-none border-0 border-b border-danger-border bg-danger-bg text-danger',
  log: 'lc-log flex-1 min-h-0 overflow-auto overscroll-contain py-6 px-[clamp(16px,3%,32px)] flex flex-col gap-5',
  emptyScope:
    'lc-empty-scope flex items-center justify-between flex-wrap gap-1.5 px-2.5 py-1.5 rounded-sm bg-warn-bg border border-warn-border text-warn text-xs max-w-[780px] w-full mx-auto',
  compBar:
    'lc-composer-bar flex items-center justify-end gap-2 max-w-[780px] w-full mx-auto [&_.question-model-trigger]:max-w-full [&_.question-model-trigger]:min-w-0 [&_.question-model-trigger]:min-h-7 [&_.question-model-trigger]:px-2 [&_.question-model-trigger]:py-1 [&_.question-model-trigger]:rounded-sm',
  comp: 'lc-composer flex-none px-3.5 py-2.5 max-[700px]:px-2 max-[700px]:py-1.5 border-0 border-t border-line bg-paper grid gap-1.5',
  compRow:
    'lc-composer-row flex items-end gap-2 max-w-[780px] w-full mx-auto [&_.btn]:flex-none [&_.btn]:min-h-[38px] [&_.btn]:px-3.5 [&_.chat-stop]:font-semibold',
  input:
    'lc-input flex-1 min-w-0 min-h-11 max-h-[140px] px-2.5 py-2 border border-border-strong rounded-sm bg-surface-sunken resize-y leading-[1.45]'
};
const citeOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest<HTMLButtonElement>('.lc-cite') : null;

function LibraryChatBranchBar({ store }: { store: LibraryChatStore }) {
  void store.rev.value;
  const saved = store.branchStore.listSavedBranches();
  const activeKey = store.branchStore.getActiveKey();
  const sel = store.selectedDocs();
  if (saved.length < 2 && !(saved.length === 1 && saved[0].key !== activeKey)) {
    return (
      <div class={V.branchBar} role="group" aria-label={researchText.lcBranchesLabel()} hidden />
    );
  }
  const byId = new Map(store.allDocs().map(d => [d.id, d.paperTitle || d.title]));
  const hasActive = saved.some(b => b.key === activeKey);
  const selIds = sel.map(d => d.id);
  const allSets = [
    ...(sel.length && !hasActive ? [selIds] : []),
    ...saved.map(b => b.scopeDocIds)
  ].map(ids => new Set(ids));
  const lead = (ids: readonly string[], titles: ReadonlyMap<string, string>) => {
    const pick = ids.find(id => allSets.some(s => !s.has(id))) ?? ids[0];
    const raw = (pick ? (titles.get(pick) ?? byId.get(pick)) : '') ?? '';
    return raw.length > 16 ? `${raw.slice(0, 15).trimEnd()}…` : raw;
  };
  const items = saved.map(b => {
    const titles = new Map(b.turns[0]?.sources.map(s => [s.docId, s.title]) ?? []);
    return {
      key: b.key,
      lbl: researchText.lcBranchChip(
        lead(b.scopeDocIds, titles),
        b.scopeDocIds.length,
        b.turns.length
      ),
      full:
        b.turns[0]?.sources.map(s => s.title).join(', ') ||
        b.scopeDocIds.map(id => byId.get(id) ?? id).join(', '),
      active: b.key === activeKey,
      onClick: () => store.activateBranch(b)
    };
  });
  if (sel.length && !hasActive) {
    items.unshift({
      key: '__draft__',
      lbl: researchText.lcBranchChip(lead(selIds, byId), sel.length, 0),
      full: sel.map(d => d.paperTitle || d.title).join(', '),
      active: true,
      onClick: () => undefined
    });
  }
  return (
    <div class={V.branchBar} role="group" aria-label={researchText.lcBranchesLabel()}>
      {items.map(it => (
        <button
          key={it.key}
          type="button"
          class={V.branchBtn}
          aria-pressed={it.active ? 'true' : 'false'}
          disabled={store.pending || it.active}
          title={it.full}
          aria-label={`${it.lbl}: ${it.full}`}
          onClick={it.onClick}
        >
          {it.lbl}
        </button>
      ))}
    </div>
  );
}

function LibraryChatApp({ store }: { store: LibraryChatStore }) {
  const rev = store.rev.value;
  const rendered = store.stream.renderedText.value;
  const [pop, setPop] = useState<PopoverState | null>(null);
  const popRef = useRef<PopoverState | null>(null);
  popRef.current = pop;
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const logRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const onStickScroll = useStickToBottom(logRef, store.pending, [rendered]);

  const hidePop = () => {
    clearTimeout(hideTimer.current);
    hideTimer.current = undefined;
    const had = Boolean(popRef.current);
    if (had) {
      setPop(null);
    }
    return had;
  };
  const showPop = (btn: HTMLButtonElement) => {
    const ref = store.findCitation(btn.dataset.turnId, btn.dataset.citeKey);
    if (!ref) {
      return;
    }
    clearTimeout(hideTimer.current);
    const r = btn.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, innerWidth - Math.min(360, innerWidth - 16) - 8));
    const top = r.top >= 192 ? r.top - 188 : Math.max(8, Math.min(r.bottom + 8, innerHeight - 188));
    setPop({ ref, left, top });
  };
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  useLayoutEffect(() => store.setDomRefs(logRef.current, toggleRef.current, hidePop));

  const all = store.allDocs();
  const sel = store.selectedDocs();
  const absCount = sel.filter(d => d.kind === 'abstract').length;
  const open = Boolean(store.scope?.open);
  const turns = store.activeTurns();
  const pillText =
    t(`${sel.length} / ${all.length} papers`, `已选 ${sel.length} / ${all.length} 篇`) +
    (absCount ? t(` (${absCount} Abstract only)`, `（含 ${absCount} 篇仅摘要）`) : '');
  const capText =
    sel.length > MAX_SCOPE
      ? t(
          `${sel.length} papers selected — analyzing the first ${MAX_SCOPE} papers. Narrow the scope panel to prioritize specific papers.`,
          `已选 ${sel.length} 篇文献——将优先分析前 ${MAX_SCOPE} 篇，可在右侧范围面板进一步筛选。`
        )
      : '';
  const onLogEvent = (e: Event) => {
    const b = citeOf(e.target);
    if (!b) {
      return;
    }
    if (e.type === 'click') {
      store.openCitation(b.dataset.turnId, b.dataset.citeKey);
    } else if (e.type === 'mouseover' || e.type === 'focusin') {
      showPop(b);
    } else {
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setPop(null), 140);
    }
  };
  const onCloseScope = () => {
    store.setScopeOpen(false);
    toggleRef.current?.focus({ preventScroll: true });
  };
  return (
    <section
      class={V.view}
      data-scope-open={String(open)}
      aria-label={t('Library Chat', '文献库对话')}
    >
      <div class={V.pane}>
        <header class={V.head}>
          <h1 class="lc-title whitespace-nowrap flex-none m-0 max-[700px]:hidden">
            {t('Library Chat', '文献库对话')}
          </h1>
          <button
            type="button"
            class={V.pill}
            aria-label={t('Selected paper scope', '已选文献范围')}
            aria-expanded={open ? 'true' : 'false'}
            onClick={() => store.setScopeOpen(!open)}
          >
            {pillText}
          </button>
          <div class="lc-head-actions ms-auto flex items-center gap-1.5 flex-none">
            <button
              type="button"
              class="text-btn lc-clear-btn"
              hidden={!turns.length || store.pending}
              onClick={() => store.clearActive()}
            >
              {t('Clear', '清空')}
            </button>
            <button
              ref={toggleRef}
              type="button"
              class={V.scopeTog}
              aria-expanded={open ? 'true' : 'false'}
              onClick={() => store.setScopeOpen(!open)}
            >
              {t('Scope', '文献范围')}
            </button>
          </div>
        </header>
        <LibraryChatBranchBar store={store} />
        <div class={V.cap} role="status" hidden={!capText}>
          {capText}
        </div>
        <div class={V.err} role="alert" hidden={!store.errorText}>
          {store.errorText}
        </div>
        <div
          ref={logRef}
          class={V.log}
          role="log"
          aria-live="polite"
          tabIndex={0}
          onScroll={() => {
            hidePop();
            onStickScroll();
          }}
          onMouseOver={onLogEvent}
          onFocusIn={onLogEvent}
          onMouseOut={onLogEvent}
          onFocusOut={onLogEvent}
          onClick={onLogEvent}
        >
          {!turns.length && !store.pending ? (
            <LibraryChatWelcome store={store} />
          ) : (
            <>
              {turns.map(turn => (
                <LibraryChatTurn key={turn.id} store={store} turn={turn} />
              ))}
              {store.pending && (
                <>
                  <ChatQuestionRow
                    rowClass={LC.userTurn}
                    speakerClass={LC.speaker}
                    textClass={LC.userText}
                    text={store.activeQuestion}
                  />
                  <ChatStreamingRow
                    rowClass={LC.asstTurn}
                    speakerClass={LC.speaker}
                    speaker={t('Library Chat', '文献库对话')}
                    text={rendered}
                    waitingText={t('Synthesizing across selected papers…', '正在综合分析已选文献…')}
                    skipCitations
                  />
                </>
              )}
            </>
          )}
        </div>
        <ChatComposer
          formClass={V.comp}
          rowClass={V.compRow}
          textareaClass={V.input}
          rows={2}
          value={store.draft}
          ariaLabel={t('Ask across selected papers', '向已选文献提问')}
          placeholder={t(
            'Ask across selected papers… (Enter to send, Shift+Enter for newline)',
            '针对已选文献提问…（Enter 发送，Shift+Enter 换行）'
          )}
          pending={store.pending}
          canSend={store.canSubmit()}
          stopIcon
          onInput={v => {
            store.draft = v;
            store.bump();
          }}
          onSubmit={() => void store.runChat(store.draft)}
          onStop={() => store.stream.abort()}
          beforeRow={
            <>
              <div class={V.emptyScope} hidden={sel.length > 0 || !all.length}>
                <span>
                  {t(
                    'Select at least one paper in Paper Scope to ask questions.',
                    '请先在文献范围中勾选至少 1 篇文献再提问。'
                  )}
                </span>
                <button type="button" class="text-btn" onClick={() => store.setScopeOpen(true)}>
                  {t('Open Scope', '打开范围')}
                </button>
              </div>
              {store.modelPicker && (
                <div class={V.compBar}>
                  <DomSlot node={store.modelPicker.button} />
                </div>
              )}
            </>
          }
        />
      </div>
      {store.scope && (
        <LibraryChatScopePane
          scope={store.scope}
          rev={rev}
          onClose={onCloseScope}
          onOpenDoc={docId =>
            void store.shell?.inspectInReader({ docId, page: 1 }).catch(e => toast(message(e)))
          }
          onAttachRow={(row, doc) =>
            store.shell?.paperFloatBar?.attach(row, { doc, inLibrary: true })
          }
        />
      )}
      <LibraryChatPopover pop={pop} />
    </section>
  );
}

export function createLibraryChatView(): ResearchViewModule {
  const store = new LibraryChatStore();
  let dispose: (() => void) | undefined;
  return {
    id: 'library-chat',
    mount(host, ctx, initialState) {
      store.mount(ctx, initialState);
      dispose = mountIsland(host, <LibraryChatApp store={store} />);
    },
    unmount() {
      dispose?.();
      dispose = undefined;
      store.unmount();
    },
    saveState: () => store.saveState(),
    handleEscape: () => store.handleEscape(),
    onDocumentMutated: (id, del) => store.onDocumentMutated(id, del)
  };
}
