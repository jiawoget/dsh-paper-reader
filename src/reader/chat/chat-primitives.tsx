import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ChatRequest } from '../../shared/types.js';
import {
  activateAfterTouchDrag,
  GLYPH_PATHS,
  message,
  readerLabel as label,
  toast,
  type ReaderPort
} from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { AnswerTools, MarkdownBody, QuestionSourceChip } from './markdown-body.js';
export { CopyAnswerButton, StoppedReplyNote } from './markdown-body.js';

const MOB_BTN = 'mobile:min-h-11 mobile:min-w-11 mobile:justify-center';
const NOTICE_BTN = `text-btn min-h-6 px-0.5 py-0 ${MOB_BTN}`;
const CLEAR_BTN = `text-btn ${MOB_BTN}`;

const PAPER_Q = {
  rowClass: 'paper-chat-question',
  speakerClass: 'paper-chat-speaker',
  headerClass: 'paper-chat-origin flex items-center gap-[7px]',
  quoteClass: 'paper-chat-quote'
} as const;

export function PaperQuestionRow(p: { app: ReaderPort; turn: ChatRequest; passage: boolean }) {
  return (
    <ChatQuestionRow
      {...PAPER_Q}
      text={p.turn.question}
      quote={p.turn.answerQuote}
      source={p.turn.source ? <QuestionSourceChip {...p} /> : null}
    />
  );
}

export function ChatNotice(p: {
  className?: string;
  disconnected: boolean;
  disconnectedText: string;
  error?: string;
  onRetry?: () => unknown;
  onConnect?: () => unknown;
}) {
  if (!p.error && !p.disconnected) {
    return <div class={p.className} hidden />;
  }
  return (
    <div class={p.className} role={p.error ? 'alert' : 'status'}>
      <span>{p.error || p.disconnectedText}</span>
      {p.error && p.onRetry && (
        <button type="button" class={NOTICE_BTN} onClick={() => void p.onRetry?.()}>
          {label('Retry', '重试')}
        </button>
      )}
      {p.onConnect && (
        <button type="button" class={NOTICE_BTN} onClick={() => void p.onConnect?.()}>
          {label('Connections', '连接设置')}
        </button>
      )}
    </div>
  );
}

export function ClearChatButton(p: {
  visible: boolean;
  busy: boolean;
  resetKey?: number;
  onClear: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const clearRef = useRef<HTMLButtonElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);
  useEffect(() => setConfirming(false), [p.visible, p.resetKey]);
  useLayoutEffect(() => {
    if (confirming) {
      confirmRef.current?.focus({ preventScroll: true });
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      clearRef.current?.focus({ preventScroll: true });
    }
  }, [confirming]);
  const off = p.busy || clearing;
  const toggle = (next: boolean) => {
    restoreFocusRef.current = !next;
    setConfirming(next);
  };
  const confirm = async () => {
    setClearing(true);
    try {
      await p.onClear();
      setConfirming(false);
    } catch (err) {
      toast(message(err));
    } finally {
      setClearing(false);
    }
  };
  return (
    <div
      class="chat-clear-group"
      hidden={!p.visible}
      onKeyDown={e => {
        if (e.key === 'Escape' && confirming && !off) {
          e.stopPropagation();
          toggle(false);
        }
      }}
      onFocusOut={e => {
        const host = e.currentTarget as HTMLElement;
        const next = e.relatedTarget as Node | null;
        if (confirming && !clearing && !(next && host.contains(next))) {
          queueMicrotask(() => {
            if (!host.contains(document.activeElement)) {
              setConfirming(false);
            }
          });
        }
      }}
    >
      <button
        ref={clearRef}
        type="button"
        class={`${CLEAR_BTN} chat-clear-btn`}
        hidden={confirming}
        disabled={off}
        onClick={() => toggle(true)}
      >
        {label('Clear chat', '清空对话')}
      </button>
      <button
        ref={confirmRef}
        type="button"
        class={`${CLEAR_BTN} chat-delete-btn`}
        hidden={!confirming}
        disabled={off}
        onClick={() => void confirm()}
      >
        {label('Confirm clear', '确认清空')}
      </button>
      <button
        type="button"
        class={CLEAR_BTN}
        hidden={!confirming}
        disabled={off}
        onClick={() => toggle(false)}
      >
        {label('Cancel', '取消')}
      </button>
    </div>
  );
}

export function ChatComposer(p: {
  formClass: string;
  rowClass: string;
  textareaClass?: string;
  value: string;
  placeholder: string;
  ariaLabel: string;
  ariaDescribedBy?: string;
  rows?: number;
  pending: boolean;
  canSend: boolean;
  stopIcon?: boolean;
  touchDragSend?: boolean;
  autoGrow?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  beforeRow?: ComponentChildren;
  onFocusIn?: () => void;
  onInput: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
}) {
  const formRef = useRef<HTMLFormElement | null>(null);
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const sendRef = useRef<HTMLButtonElement | null>(null);
  const areaRef = p.inputRef ?? localRef;
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (el && p.autoGrow !== false) {
      el.style.height = '';
      if (p.value && el.scrollHeight > el.clientHeight) {
        el.style.height = `${el.scrollHeight}px`;
      }
    }
  }, [p.value, p.autoGrow]);
  useEffect(() => {
    if (p.touchDragSend && sendRef.current) {
      activateAfterTouchDrag(sendRef.current);
    }
  }, [p.touchDragSend]);
  const onSubmit = (e: Event) => {
    e.preventDefault();
    if (!p.pending && p.canSend) {
      p.onSubmit();
    }
  };
  return (
    <form ref={formRef} class={p.formClass} onSubmit={onSubmit} onFocusIn={p.onFocusIn}>
      {p.beforeRow}
      <div class={p.rowClass}>
        <textarea
          ref={areaRef}
          class={p.textareaClass}
          rows={p.rows ?? 1}
          maxLength={16_000}
          aria-label={p.ariaLabel}
          aria-describedby={p.ariaDescribedBy}
          placeholder={p.placeholder}
          value={p.value}
          onInput={e => p.onInput((e.currentTarget as HTMLTextAreaElement).value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              if (!p.pending && p.canSend) {
                formRef.current?.requestSubmit();
              }
            }
          }}
        />
        <button
          ref={sendRef}
          type="submit"
          class="btn primary"
          hidden={p.pending}
          disabled={p.pending || !p.canSend}
        >
          {label('Send', '发送')}
        </button>
        <button type="button" class="btn chat-stop" hidden={!p.pending} onClick={p.onStop}>
          {p.stopIcon && <SvgIcon d={GLYPH_PATHS.close} size={14} />}
          {label('Stop', '停止')}
        </button>
      </div>
    </form>
  );
}

export function ChatQuestionRow(p: {
  rowClass: string;
  speakerClass: string;
  headerClass?: string;
  quoteClass?: string;
  textClass?: string;
  text: string;
  quote?: string;
  source?: ComponentChildren;
}) {
  const spk = <span class={p.speakerClass}>{label('You', '我')}</span>;
  return (
    <div class={p.rowClass}>
      {p.headerClass ? (
        <div class={p.headerClass}>
          {spk}
          {p.source}
        </div>
      ) : (
        spk
      )}
      {p.quote && <blockquote class={p.quoteClass}>{p.quote}</blockquote>}
      {!p.headerClass && p.source}
      <p class={p.textClass} dir="auto">
        {p.text}
      </p>
    </div>
  );
}

export function ChatAnswerRow(p: {
  cls: { row: string; speaker: string; body: string; actions: string };
  speaker?: string;
  content: string;
  maxPage?: number;
  exchangeId?: string;
  replyId?: string;
  turnIndex?: number;
  beforeActions?: ComponentChildren;
  actions?: ComponentChildren;
  onJumpPage?: (page: number) => void;
  onDelete?: () => unknown;
}) {
  return (
    <div class={p.cls.row}>
      <span class={p.cls.speaker}>{p.speaker ?? 'AI'}</span>
      <MarkdownBody
        className={p.cls.body}
        text={p.content}
        maxPage={p.maxPage}
        exchangeId={p.exchangeId}
        replyId={p.replyId}
        turnIndex={p.turnIndex}
        tabIndex={-1}
        onJumpPage={p.onJumpPage}
      />
      {p.beforeActions}
      <div class={p.cls.actions}>
        {p.actions}
        <AnswerTools text={p.content} onDelete={p.onDelete} />
      </div>
    </div>
  );
}
