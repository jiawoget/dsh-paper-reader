import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { selectionEvidenceNotice } from '../../shared/chat-grounding.js';
import { AnswerNotebookButton } from '../chat/answer-notebook-action.js';
import {
  ChatAnswerRow,
  ChatComposer,
  ChatNotice,
  StoppedReplyNote
} from '../chat/chat-primitives.js';
import { ChatPromptBar, ChatStreamingRow } from '../chat/markdown-body.js';
import { useStickToBottom } from '../chat/use-chat-stream.js';
import { questionConnected } from '../question-model.js';
import { chatSource, isScreenshotAnchor } from '../selection-context.js';
import { settingsDialog } from '../settings-dialog.js';
import {
  byId,
  GLYPH_PATHS,
  isZhLocale,
  message,
  readerLabel as label,
  toast,
  type ReaderPort
} from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import {
  AnswerQuoteBar,
  ChatModelBar,
  ComposerPrefix,
  composerPlaceholder,
  SourcePreview,
  UserTurn
} from './chat-parts.js';
import type { SelectionChatStore } from './chat-store.js';
import { SelectionNoteActionButton, SelectionNotesView } from './notes-view.js';

const A_CLS = {
  row: 'chat-turn assistant',
  speaker: 'speaker',
  body: 'selection-answer selection-prose',
  actions: 'selection-reply-actions mt-1.5'
};

function ChatTurnList({
  store,
  app,
  onEditNote
}: {
  store: SelectionChatStore;
  app: ReaderPort;
  onEditNote?: () => void;
}) {
  void store.rev.value;
  void store.notes.rev.value;
  const { turns, stopped, pending, stream } = store.state;
  const aiSpeaker = label('AI', 'AI 回答');
  const jump = (p: number) => void app.navigate(app.doc.id, p).catch(e => toast(message(e)));
  const hasEarlier = store.earlierSources().length > 0;
  const activeQuote = store.selected ?? store.draftExcerpt;
  return (
    <>
      {turns.map((turn, index) => {
        if (turn.role === 'user') {
          return (
            <Fragment key={`u-${index}`}>
              <UserTurn
                store={store}
                text={turn.content}
                quote={turn.quote?.text}
                source={turn.source}
                hasEarlier={hasEarlier}
              />
            </Fragment>
          );
        }
        const src = turn.source ?? chatSource(store.item);
        const meta = selectionEvidenceNotice({
          scope: turn.evidenceScope,
          source: src,
          isCrop: isScreenshotAnchor(src.anchor),
          isWeb: app.doc.kind === 'web',
          zh: isZhLocale()
        });
        const liveExcerpt = store.selected?.turn === index ? store.selected.text : undefined;
        return (
          <Fragment key={turn.requestId ?? `a-${index}`}>
            <ChatAnswerRow
              cls={A_CLS}
              speaker={aiSpeaker}
              content={turn.content}
              maxPage={app.pageCount}
              replyId={turn.requestId}
              turnIndex={index}
              onJumpPage={jump}
              beforeActions={
                meta ? (
                  <small class="chat-evidence-meta block mt-1 text-muted text-xs">{meta}</small>
                ) : null
              }
              actions={
                <>
                  <AnswerNotebookButton
                    app={app}
                    source={src}
                    answer={turn.content}
                    requestId={turn.requestId!}
                    excerpt={liveExcerpt}
                    notebookRevision={app.notebook?.revision}
                  />
                  {activeQuote?.turn === index && (
                    <AnswerQuoteBar store={store} quote={activeQuote} onEditNote={onEditNote} />
                  )}
                </>
              }
              onDelete={turn.requestId ? () => store.deleteTurn(turn.requestId!) : undefined}
            />
          </Fragment>
        );
      })}
      {stopped && !pending && (
        <>
          <UserTurn
            store={store}
            text={stopped.request.prompt}
            quote={stopped.request.quote?.text}
            source={stopped.request.item ? chatSource(stopped.request.item) : undefined}
            hasEarlier={hasEarlier}
          />
          <StoppedReplyNote
            rowClass={A_CLS.row}
            speakerClass="speaker"
            speaker={aiSpeaker}
            answer={stopped.answer}
            maxPage={app.pageCount}
            onJumpPage={jump}
            onRetry={() =>
              void store.ask({
                ...stopped.request,
                requestId: crypto.randomUUID(),
                payload: undefined
              })
            }
            onDelete={() => store.deleteStopped()}
          />
        </>
      )}
      {pending && (
        <>
          <UserTurn
            store={store}
            text={pending.prompt}
            quote={pending.quote?.text}
            source={pending.item ? chatSource(pending.item) : undefined}
            hasEarlier={hasEarlier}
          />
          <ChatStreamingRow
            rowClass={A_CLS.row}
            speakerClass="speaker"
            speaker={aiSpeaker}
            text={stream.renderedText.value}
            waitingText={label('Waiting for a reply…', '正在回答…')}
            maxPage={app.pageCount}
            onJumpPage={jump}
          />
        </>
      )}
    </>
  );
}

export function SelectionChatView(p: {
  store: SelectionChatStore;
  onClose: () => void;
  onEditNote?: () => void;
}) {
  const { store } = p;
  void store.rev.value;
  void store.notes.rev.value;
  const headingRef = useRef<HTMLElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { app, state } = store;
  const open = store.openState;
  const onScroll = useStickToBottom(logRef, open && !store.selected, [
    state.turns.length,
    state.pending?.requestId,
    state.stopped?.request.requestId,
    state.stream.renderedText.value
  ]);
  useLayoutEffect(() => store.setDomRefs(logRef.current, inputRef.current));
  useEffect(() => {
    const heading = headingRef.current;
    if (!heading) {
      return;
    }
    const ac = new AbortController();
    app.attachDiscussionPosition?.(heading, ac.signal);
    return () => {
      ac.abort();
      heading.querySelector('#discussionPosition')?.remove();
    };
  }, [app, store]);

  const connected = questionConnected(app.state.settings);
  const isCrop = store.item.hit.regionText !== undefined;
  const draft = store.draft();
  const connect = () => {
    byId<HTMLDialogElement>('dialog').addEventListener('close', () => store.refresh(), {
      once: true
    });
    settingsDialog(app);
  };
  return (
    <aside
      id="passage-chat"
      class="selection-chat"
      aria-label={label('Selection chat', '选段讨论')}
      hidden={!open}
    >
      <header ref={headingRef} class="chat-heading">
        <h3>{label('Reading discussion', '阅读讨论')}</h3>
        <button
          type="button"
          class="icon-btn chat-close"
          aria-label={label('Close chat', '收起讨论')}
          onClick={() => {
            store.hide();
            p.onClose();
          }}
        >
          <SvgIcon d={GLYPH_PATHS.close} size={14} />
        </button>
      </header>
      <div class="chat-contents">
        <SourcePreview store={store} />
        {isCrop ? (
          <div class="region-personal-note">
            <SelectionNoteActionButton store={store.notes} />
            <SelectionNotesView store={store.notes} />
          </div>
        ) : (
          <button
            type="button"
            class="text-btn chat-write-note"
            onClick={() => {
              p.onEditNote?.();
              void store.notes.show();
            }}
          >
            {label('Write note', '记笔记')}
          </button>
        )}
        <ChatPromptBar
          scope="selection"
          customPrompts={app.state.settings.customPrompts}
          visible={open && !state.turns.length && !state.pending && !state.stopped}
          disabled={Boolean(state.pending || !connected)}
          onPick={prompt => store.ask({ mode: 'followup', prompt })}
        />
        <div
          ref={logRef}
          class="selection-chat-log"
          role="log"
          aria-label={label('Selection chat history', '选段讨论记录')}
          aria-live="polite"
          tabIndex={0}
          onPointerDown={() => store.onLogPointerDown()}
          onKeyUp={() => store.captureSelection()}
          onScroll={onScroll}
        >
          {open && <ChatTurnList store={store} app={app} onEditNote={p.onEditNote} />}
        </div>
        <ChatNotice
          className="chat-notice"
          disconnected={!connected}
          disconnectedText={label(
            'Connect a model to chat about this selection.',
            '连接模型后即可提问。'
          )}
          error={connected ? state.failure?.error : undefined}
          onRetry={state.failure ? () => store.ask(state.failure!.request) : undefined}
          onConnect={!connected || !state.failure?.request.savingNotes ? connect : undefined}
        />
        <ChatModelBar store={store} connected={connected} />
        <ChatComposer
          formClass="chat-composer"
          rowClass="chat-input-row"
          rows={2}
          autoGrow={false}
          touchDragSend={isCrop}
          value={draft.text}
          ariaLabel={label('Message about this selection', '针对此选段提问')}
          placeholder={composerPlaceholder(store)}
          pending={Boolean(state.pending)}
          canSend={Boolean(connected && draft.text.trim())}
          inputRef={inputRef}
          beforeRow={<ComposerPrefix store={store} />}
          onFocusIn={() => store.clearSelection()}
          onInput={v => store.setDraftText(v)}
          onSubmit={() =>
            void store.ask({
              mode: 'followup',
              prompt: draft.text.trim(),
              draftKey: state.activeDraft,
              quote: draft.quote
            })
          }
          onStop={() => store.abort()}
        />
      </div>
    </aside>
  );
}
