import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { ChatRequest } from '../shared/types.js';
import { paperEvidenceNotice } from '../shared/chat-grounding.js';
import { AnswerNotebookButton } from './chat/answer-notebook-action.js';
import {
  ChatAnswerRow,
  ChatComposer,
  ChatNotice,
  ChatQuestionRow,
  ClearChatButton,
  StoppedReplyNote
} from './chat/chat-primitives.js';
import {
  ChatPromptBar,
  ChatStreamingRow,
  noteOriginFor,
  PaperChatLookups,
  QuestionSourceChip,
  resumeCaption,
  threadMaterialCounts
} from './chat/markdown-body.js';
import { useStickToBottom } from './chat/use-chat-stream.js';
import { bindSplitter } from './desk-gestures.js';
import { paperQuestions } from './discussion-drafts.js';
import { PaperChatStore } from './paper-chat-store.js';
import { questionConnected, QuestionModelPicker } from './question-model.js';
import { settingsDialog } from './settings-dialog.js';
import { isZhLocale, message, readerLabel as label, toast, type ReaderPort } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

const IC = {
  chat: 'M4 4h16v12H9l-5 4zM8 8h8M8 12h5',
  next: 'm10 6 6 6-6 6',
  close: 'm6 6 12 12M18 6 6 18'
};
const Q_CLS = {
  rowClass: 'paper-chat-question',
  speakerClass: 'paper-chat-speaker',
  headerClass: 'paper-chat-origin flex items-center gap-[7px]',
  quoteClass: 'paper-chat-quote'
} as const;
const A_CLS = {
  row: 'paper-chat-reply max-w-[88ch] mb-[11px]',
  speaker: 'paper-chat-speaker',
  body: 'paper-answer selection-prose',
  actions: 'paper-reply-actions flex items-center flex-wrap gap-x-3 gap-y-1'
};
const C = {
  attach:
    'paper-chat-attachment flex items-center flex-wrap gap-x-[7px] gap-y-1 mb-1 min-w-0 text-xs',
  drafts: 'paper-chat-drafts flex-none max-h-[105px] overflow-auto px-3.5 py-1 bg-paper',
  sum: 'cursor-pointer mobile:min-h-11 mobile:py-[13px]',
  rm: 'icon-btn min-w-6 h-6 mobile:min-w-11 mobile:h-11',
  use: 'text-btn mobile:min-h-11 mobile:min-w-11 mobile:justify-center'
};

function TurnQ(p: { app: ReaderPort; turn: ChatRequest; passage: boolean }) {
  const src = p.turn.source ? <QuestionSourceChip {...p} /> : null;
  return (
    <ChatQuestionRow {...Q_CLS} text={p.turn.question} quote={p.turn.answerQuote} source={src} />
  );
}

function PaperChatAttachment({ chat, scope }: { chat: PaperChatStore; scope: string }) {
  void chat.rev.value;
  const st = chat.current();
  const src = st?.source;
  const showClear = Boolean(st && (st.exchanges.some(e => e.thread === 'paper') || st.stopped));
  const rm = label('Remove selected passage', '移除选段');
  const clear = () => chat.updateCurrent({ source: undefined }, true);
  const use = () => chat.updateCurrent({ source: chat.candidate }, true);
  return (
    <div class={C.attach}>
      <span id="paper-chat-scope" role="status" class="flex-none font-semibold text-purple">
        {src ? label('Selected passage', '当前选段') : scope}
      </span>
      <span class="flex-none font-semibold text-purple" hidden={!src}>
        {src ? chat.location(src) : ''}
      </span>
      <q dir="auto" class="truncate text-muted" hidden={!src} title={src?.selected ?? ''}>
        {src?.selected ?? ''}
      </q>
      <button type="button" class={C.rm} hidden={!src} aria-label={rm} title={rm} onClick={clear}>
        <SvgIcon d={IC.close} size={12} />
      </button>
      <button type="button" class={C.use} hidden={Boolean(src || !chat.candidate)} onClick={use}>
        {label('Use selected passage', '带入选段')}
      </button>
      <ClearChatButton
        visible={showClear}
        busy={Boolean(st?.pending)}
        resetKey={chat.clearReset}
        onClear={() => chat.deleteExchange()}
      />
      <QuestionModelPicker app={chat.app} />
    </div>
  );
}

function PaperChatLog({ chat, connected }: { chat: PaperChatStore; connected: boolean }) {
  void chat.rev.value;
  const { doc, excerpt, app } = chat;
  const st = chat.current();
  if (!doc || !st) {
    return null;
  }
  const jump = (p: number) => void app.navigate(app.doc.id, p).catch(e => toast(message(e)));
  const counts = threadMaterialCounts(st.exchanges);
  const empty = !st.exchanges.length && !st.pending && !st.stopped;
  const pick = (question: string) =>
    void chat.send({ docId: doc.id, requestId: crypto.randomUUID(), question, source: st.source });
  return (
    <>
      <PaperChatLookups app={app} docId={doc.id} exchanges={st.exchanges} summaryClass={C.sum} />
      {empty && (
        <>
          <p class="paper-chat-empty">
            {st.loaded
              ? label('Ask a question about this paper.', '向本文提问。')
              : label('Loading chat…', '正在加载问答记录…')}
          </p>
          <ChatPromptBar
            scope="paper"
            customPrompts={app.state.settings.customPrompts}
            visible={st.loaded}
            disabled={Boolean(st.pending || !connected)}
            onPick={pick}
          />
        </>
      )}
      {st.exchanges.map(ex => {
        const ev = paperEvidenceNotice(ex.coverage, Boolean(doc.book), isZhLocale());
        const rowEx = excerpt?.exchangeId === ex.requestId ? excerpt.text : undefined;
        const evNode = ev && (
          <small class="paper-chat-evidence block mt-[3px] text-muted text-xs">{ev}</small>
        );
        const resumeBtn = ex.thread !== 'paper' && ex.source && (
          <button
            type="button"
            class="text-btn resume-discussion"
            onClick={() => void chat.resume({ source: ex.source!, thread: ex.thread })}
          >
            {resumeCaption(ex.source, counts.get(ex.thread) ?? 1)}
          </button>
        );
        const acts = (
          <>
            <AnswerNotebookButton
              app={app}
              source={noteOriginFor(ex)}
              answer={ex.answer}
              requestId={ex.requestId}
              excerpt={rowEx}
              notebookRevision={app.notebook?.revision}
            />
            {resumeBtn}
          </>
        );
        return (
          <div key={ex.requestId} class="contents">
            <TurnQ app={app} turn={ex} passage={ex.thread !== 'paper'} />
            <ChatAnswerRow
              cls={A_CLS}
              content={ex.answer}
              maxPage={app.pageCount}
              exchangeId={ex.requestId}
              onJumpPage={jump}
              beforeActions={evNode}
              actions={acts}
              onDelete={() => chat.deleteExchange(ex.requestId)}
            />
          </div>
        );
      })}
      {st.stopped && !st.pending && (
        <>
          <TurnQ app={app} turn={st.stopped.request} passage={false} />
          <StoppedReplyNote
            rowClass={A_CLS.row}
            speakerClass="paper-chat-speaker"
            answer={st.stopped.answer}
            maxPage={app.pageCount}
            onJumpPage={jump}
            onRetry={() => chat.send({ ...st.stopped!.request, requestId: crypto.randomUUID() })}
            onDelete={() => chat.updateCurrent({ stopped: undefined })}
          />
        </>
      )}
      {st.pending && (
        <>
          <TurnQ app={app} turn={st.pending} passage={false} />
          <ChatStreamingRow
            rowClass={A_CLS.row}
            speakerClass="paper-chat-speaker"
            speaker="AI"
            text={st.stream.renderedText.value}
            waitingText={label('Reading the paper…', '正在阅读论文…')}
            maxPage={app.pageCount}
            onJumpPage={jump}
          />
        </>
      )}
    </>
  );
}

function PaperChatView({ chat }: { chat: PaperChatStore }) {
  void chat.rev.value;
  const { doc, expanded, ratio } = chat;
  const st = chat.current();
  const gripRef = useRef<HTMLDivElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const onScroll = useStickToBottom(logRef, expanded, [
    doc?.id,
    st?.exchanges.length,
    st?.pending?.requestId,
    st?.stopped?.request.requestId,
    st?.stream.renderedText.value
  ]);

  useEffect(() => {
    if (gripRef.current) {
      bindSplitter({
        grip: gripRef.current,
        reversed: () => true,
        step: 36,
        onAdjust: (d, reset) =>
          chat.applyRatio(reset ? 0.36 : chat.ratio - d / Math.max(1, window.innerHeight), false),
        onCommit: () => chat.applyRatio(chat.ratio, true)
      });
    }
  }, [chat]);
  useLayoutEffect(() => chat.setDomRefs(logRef.current, inputRef.current));

  const bk = Boolean(doc?.book);
  const title = bk ? label('Section chat', '本节问答') : label('Paper chat', '全文问答');
  const scope = bk ? label('Current section', '当前小节') : label('Whole paper', '全文');
  const connected = questionConnected(chat.app.state.settings);
  const drafts = expanded && doc ? paperQuestions(doc.id) : [];
  const aria = bk
    ? label('Message about this section', '对这一节提问')
    : label('Message about this paper', '对这篇文章提问');
  const ph = bk
    ? label('Ask about this section…', '对这一节提问…')
    : label('Ask about this paper…', '对这篇文章提问…');
  const retry = () => (st?.retry ? chat.send(st.retry) : doc && chat.reload(doc.id));
  const grip = {
    tabIndex: 0,
    role: 'separator',
    'aria-orientation': 'horizontal',
    'aria-valuemin': 20,
    'aria-valuemax': 72,
    'aria-valuenow': Math.round(ratio * 100),
    'aria-label': label('Resize paper chat', '调整全文问答高度')
  } as const;
  return (
    <>
      <div ref={gripRef} {...grip} class="paper-chat-grip" hidden={!expanded} />
      <button
        type="button"
        class="paper-chat-toggle"
        aria-label={title}
        aria-controls="paper-chat-content"
        aria-expanded={expanded ? 'true' : 'false'}
        disabled={!doc}
        onClick={() => chat.setOpen(!expanded, !expanded)}
      >
        <SvgIcon d={IC.chat} size={16} />
        <strong>{title}</strong>
        <span class="paper-chat-summary">{chat.summaryText()}</span>
        <SvgIcon d={IC.next} size={14} />
      </button>
      <div id="paper-chat-content" class="paper-chat-content" hidden={!expanded}>
        <details class={C.drafts} hidden={!drafts.length}>
          <summary
            class={C.sum}
          >{`${label('Unsent questions', '未发送的追问')} (${drafts.length})`}</summary>
          {drafts.map(entry => {
            const first = entry.drafts.find(([k]) => k === entry.active) ?? entry.drafts[0];
            return (
              <button
                key={entry.thread}
                type="button"
                class="text-btn block max-w-full truncate mobile:min-h-11"
                onClick={() => void chat.resume(entry)}
              >
                {`${chat.location(entry.source)} · ${first[1].text}`}
              </button>
            );
          })}
        </details>
        <div class="paper-chat-transcript flex min-h-0 flex-1 bg-paper">
          <div
            ref={logRef}
            role="log"
            aria-live="polite"
            tabIndex={0}
            class="paper-chat-log"
            aria-label={label('Paper chat history', '全文问答记录')}
            onScroll={onScroll}
          >
            {expanded && <PaperChatLog chat={chat} connected={connected} />}
          </div>
        </div>
        <ChatNotice
          className="paper-chat-notice"
          disconnected={!connected}
          disconnectedText={label(
            'Connect a model to chat about this paper.',
            '请连接模型以使用全文问答。'
          )}
          error={st?.issue}
          onRetry={st?.issue ? retry : undefined}
          onConnect={() => settingsDialog(chat.app)}
        />
        <ChatComposer
          formClass="paper-chat-form"
          rowClass="paper-chat-input flex items-end gap-[7px]"
          value={st?.draft ?? ''}
          ariaLabel={aria}
          ariaDescribedBy="paper-chat-scope"
          placeholder={ph}
          pending={Boolean(st?.pending)}
          canSend={Boolean(st?.draft.trim() && connected)}
          inputRef={inputRef}
          onInput={v => chat.updateCurrent({ draft: v })}
          onSubmit={() => void chat.send()}
          onStop={() => chat.abort()}
          beforeRow={<PaperChatAttachment chat={chat} scope={scope} />}
        />
      </div>
    </>
  );
}

export class PaperChat extends PaperChatStore {
  private readonly unmountIsland: () => void;
  constructor(app: ReaderPort) {
    super(app);
    this.unmountIsland = mountIsland(this.root, <PaperChatView chat={this} />);
  }
  override dispose(): void {
    super.dispose();
    this.unmountIsland();
  }
}
