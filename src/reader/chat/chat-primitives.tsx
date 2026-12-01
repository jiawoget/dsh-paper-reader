import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ChatRequest } from '../../shared/types.js';
import { copyText, message, readerLabel as label, toast, type ReaderPort } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { MarkdownBody, QuestionSourceChip } from './markdown-body.js';

const CLOSE_PATH = 'm6 6 12 12M18 6 6 18';
const MOB_BTN = 'mobile:min-h-11 mobile:min-w-11 mobile:justify-center';
const NOTICE_BTN = `text-btn min-h-6 px-0.5 py-0 ${MOB_BTN}`;
const CLEAR_BTN = `text-btn ${MOB_BTN}`;

function keepSelection(event: MouseEvent): void {
  if (event.target instanceof Element && event.target.closest('button')) {
    event.preventDefault();
  }
}

export function CopyAnswerButton({ text, className }: { text: string; className?: string }) {
  const onCopy = () =>
    void copyText(text).then(ok =>
      toast(
        ok
          ? label('Copied to clipboard.', '已复制到剪贴板。')
          : label('Copy was blocked by this browser.', '浏览器阻止了复制。')
      )
    );
  return (
    <button type="button" class={className ? `text-btn ${className}` : 'text-btn'} onClick={onCopy}>
      {label('Copy', '复制')}
    </button>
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
  const err = Boolean(p.error);
  if (!err && !p.disconnected) {
    return <div class={p.className} hidden />;
  }
  return (
    <div class={p.className} role={err ? 'alert' : 'status'}>
      <span>{err ? p.error : p.disconnectedText}</span>
      {err && p.onRetry && (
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
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && confirming && !off) {
      e.stopPropagation();
      toggle(false);
    }
  };
  const onFocusOut = (e: FocusEvent) => {
    const host = e.currentTarget as HTMLElement;
    const next = e.relatedTarget as Node | null;
    if (!confirming || clearing || (next && host.contains(next))) {
      return;
    }
    queueMicrotask(() => {
      if (!host.contains(document.activeElement)) {
        setConfirming(false);
      }
    });
  };
  return (
    <div class="chat-clear-group" hidden={!p.visible} onKeyDown={onKeyDown} onFocusOut={onFocusOut}>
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
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  beforeRow?: ComponentChildren;
  onInput: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
}) {
  const formRef = useRef<HTMLFormElement | null>(null);
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const areaRef = p.inputRef ?? localRef;
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (el) {
      el.style.height = '';
      if (p.value && el.scrollHeight > el.clientHeight) {
        el.style.height = `${el.scrollHeight}px`;
      }
    }
  }, [p.value]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!p.pending && p.canSend) {
        formRef.current?.requestSubmit();
      }
    }
  };
  const onSubmit = (e: Event) => {
    e.preventDefault();
    if (!p.pending && p.canSend) {
      p.onSubmit();
    }
  };
  return (
    <form ref={formRef} class={p.formClass} onSubmit={onSubmit}>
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
          onKeyDown={onKeyDown}
        />
        <button
          type="submit"
          class="btn primary"
          hidden={p.pending}
          disabled={p.pending || !p.canSend}
        >
          {label('Send', '发送')}
        </button>
        <button type="button" class="btn chat-stop" hidden={!p.pending} onClick={p.onStop}>
          {p.stopIcon && <SvgIcon d={CLOSE_PATH} size={14} />}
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

const PAPER_Q = {
  rowClass: 'paper-chat-question',
  speakerClass: 'paper-chat-speaker',
  headerClass: 'paper-chat-origin flex items-center gap-[7px]',
  quoteClass: 'paper-chat-quote'
} as const;

export function PaperQuestionRow(p: { app: ReaderPort; turn: ChatRequest; passage: boolean }) {
  const src = p.turn.source ? <QuestionSourceChip {...p} /> : null;
  return (
    <ChatQuestionRow {...PAPER_Q} text={p.turn.question} quote={p.turn.answerQuote} source={src} />
  );
}

function AnswerTools({ text, onDelete }: { text: string; onDelete?: () => unknown }) {
  return (
    <div class="chat-answer-tools" onMouseDown={keepSelection}>
      <CopyAnswerButton text={text} />
      {onDelete && (
        <button
          type="button"
          class="text-btn chat-delete-btn"
          onClick={() => void Promise.resolve(onDelete()).catch(err => toast(message(err)))}
        >
          {label('Delete', '删除')}
        </button>
      )}
    </div>
  );
}

export function ChatAnswerRow(p: {
  cls: { row: string; speaker: string; body: string; actions: string };
  content: string;
  maxPage?: number;
  exchangeId?: string;
  beforeActions?: ComponentChildren;
  actions?: ComponentChildren;
  onJumpPage?: (page: number) => void;
  onDelete?: () => unknown;
}) {
  return (
    <div class={p.cls.row}>
      <span class={p.cls.speaker}>AI</span>
      <MarkdownBody
        className={p.cls.body}
        text={p.content}
        maxPage={p.maxPage}
        exchangeId={p.exchangeId}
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

export function StoppedReplyNote(p: {
  rowClass: string;
  speakerClass: string;
  answer: string;
  maxPage?: number;
  onJumpPage?: (page: number) => void;
  onRetry: () => unknown;
  onDelete: () => unknown;
}) {
  return (
    <div class={`${p.rowClass} is-stopped`}>
      <span class={p.speakerClass}>AI</span>
      <MarkdownBody
        className="chat-stopped-body"
        text={p.answer}
        maxPage={p.maxPage}
        onJumpPage={p.onJumpPage}
      />
      <div class="chat-stopped-bar" role="status">
        <span class="chat-stopped-label">{label('Generation stopped', '已停止生成')}</span>
        <button type="button" class="text-btn" onClick={() => void p.onRetry()}>
          {label('Retry', '重试')}
        </button>
        <AnswerTools text={p.answer} onDelete={p.onDelete} />
      </div>
    </div>
  );
}
