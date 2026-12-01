import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ChatExchange, ChatRequest, ChatSource } from '../../shared/types.js';
import { answerMarkdown } from '../answer-markdown.js';
import { promptsForScope, type PromptScope } from '../chat-prompts.js';
import { enhanceCitationProse } from '../citation-registry.js';
import { sourceChip } from '../notes-panel.js';
import { screenshotFigureLabel } from '../pdf/region-geometry.js';
import { isScreenshotAnchor, materialKey } from '../selection-context.js';
import {
  activateAfterTouchDrag,
  copyText,
  isZhLocale,
  message,
  readerLabel as label,
  toast,
  type ReaderPort
} from '../ui.js';

export function DomSlot({ node }: { node: Node | null }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const host = ref.current;
    if (!host) {
      return;
    }
    host.replaceChildren(...(node ? [node] : []));
    return () => host.replaceChildren();
  }, [node]);
  return <span ref={ref} class="contents" />;
}

export interface MarkdownBodyProps {
  text: string;
  maxPage?: number;
  className?: string;
  exchangeId?: string;
  replyId?: string;
  turnIndex?: number;
  tabIndex?: number;
  onJumpPage?: (page: number) => void;
  enhance?: (node: HTMLElement) => void;
  skipCitations?: boolean;
}

export function MarkdownBody(p: MarkdownBodyProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const enhanceRef = useRef(p.enhance);
  enhanceRef.current = p.enhance;
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) {
      return;
    }
    node.innerHTML = answerMarkdown(p.text, p.maxPage ?? 0);
    if (!p.skipCitations) {
      enhanceCitationProse(node);
    }
    enhanceRef.current?.(node);
  }, [p.text, p.maxPage, p.skipCitations]);
  const onClick = p.onJumpPage
    ? (e: MouseEvent) => {
        const chip =
          e.target instanceof Element
            ? e.target.closest<HTMLButtonElement>('.page-cite-chip[data-page]')
            : null;
        const page = Number(chip?.dataset.page);
        if (chip && Number.isInteger(page) && page >= 1) {
          p.onJumpPage?.(page);
        }
      }
    : undefined;
  return (
    <div
      ref={ref}
      class={p.className}
      dir="auto"
      tabIndex={p.tabIndex}
      data-exchange-id={p.exchangeId}
      data-reply-id={p.replyId}
      data-turn={p.turnIndex !== undefined ? String(p.turnIndex) : undefined}
      onClick={onClick}
    />
  );
}

export function keepSelection(event: Event): void {
  if (event.target instanceof Element && event.target.closest('button')) {
    event.preventDefault();
  }
}

export function CopyAnswerButton({ text, className }: { text: string; className?: string }) {
  return (
    <button
      type="button"
      class={className ? `text-btn ${className}` : 'text-btn'}
      onClick={() =>
        void copyText(text).then(ok =>
          toast(
            ok
              ? label('Copied to clipboard.', '已复制到剪贴板。')
              : label('Copy was blocked by this browser.', '浏览器阻止了复制。')
          )
        )
      }
    >
      {label('Copy', '复制')}
    </button>
  );
}

export function AnswerTools({ text, onDelete }: { text: string; onDelete?: () => unknown }) {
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

export function StoppedReplyNote(p: {
  rowClass: string;
  speakerClass: string;
  speaker?: string;
  answer: string;
  maxPage?: number;
  onJumpPage?: (page: number) => void;
  onRetry: () => unknown;
  onDelete: () => unknown;
}) {
  return (
    <div class={`${p.rowClass} is-stopped`}>
      <span class={p.speakerClass}>{p.speaker ?? 'AI'}</span>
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

export function ChatStreamingRow(p: {
  rowClass: string;
  speakerClass: string;
  speaker: string;
  text: string;
  waitingText: string;
  maxPage?: number;
  onJumpPage?: (page: number) => void;
  skipCitations?: boolean;
}) {
  return (
    <div class={`${p.rowClass} is-streaming`}>
      <span class={p.speakerClass}>{p.speaker}</span>
      {p.text ? (
        <MarkdownBody
          className="chat-stream-body"
          text={p.text}
          maxPage={p.maxPage}
          onJumpPage={p.onJumpPage}
          skipCitations={p.skipCitations}
        />
      ) : (
        <div class="chat-stream-body" dir="auto">
          <p class="chat-stream-wait">{p.waitingText}</p>
        </div>
      )}
    </div>
  );
}

export function QuestionSourceChip({
  app,
  turn,
  passage
}: {
  app: ReaderPort;
  turn: ChatRequest;
  passage: boolean;
}) {
  const src = turn.source;
  const chip = useMemo(() => {
    if (!src) {
      return null;
    }
    const base = passage
      ? label('Selection chat', '选段讨论')
      : label('Selected passage', '所选原文');
    const kind = isScreenshotAnchor(src.anchor)
      ? (screenshotFigureLabel(src.label) ?? label('Screenshot', '截图'))
      : base;
    const url = new URL(src.sourceUrl);
    if (passage) {
      url.searchParams.set('reply', turn.requestId);
    }
    const ctx = src.side === 'translation' ? src.selected : undefined;
    const node = sourceChip(
      app,
      { ...src, sourceUrl: url.href, label: kind, context: ctx },
      src.original
    );
    node.title = src.selected;
    return node;
  }, [app, src, turn.requestId, passage]);
  return chip ? <DomSlot node={chip} /> : null;
}

export function ChatPromptBar(p: {
  scope: PromptScope;
  customPrompts?: string;
  visible: boolean;
  disabled: boolean;
  onPick: (prompt: string) => void | Promise<void>;
}) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const items = p.visible ? promptsForScope(p.scope, p.customPrompts, isZhLocale()) : [];
  useEffect(() => {
    for (const btn of barRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? []) {
      activateAfterTouchDrag(btn);
    }
  }, [p.visible, p.customPrompts, p.scope]);
  if (!p.visible) {
    return null;
  }
  const pick = (prompt: string) => {
    if (!p.disabled) {
      void Promise.resolve(p.onPick(prompt)).catch(e => toast(message(e)));
    }
  };
  return (
    <div
      ref={barRef}
      class="chat-prompt-bar"
      role="group"
      aria-label={label('Research prompts', '学术提示词')}
    >
      {items.map(item => (
        <button
          key={item.id}
          type="button"
          class={item.custom ? 'chat-prompt-chip is-custom' : 'chat-prompt-chip'}
          data-prompt-id={item.id}
          title={item.prompt}
          disabled={p.disabled}
          onClick={() => pick(item.prompt)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function noteOriginFor(ex: ChatExchange) {
  if (ex.thread !== 'paper' && ex.source) {
    return ex.source;
  }
  const url = new URL('index.html', location.href);
  url.searchParams.set('doc', ex.docId);
  url.searchParams.set('discussion', ex.requestId);
  return { docId: ex.docId, sourceUrl: url.href };
}

export function resumeCaption(source: ChatSource, count: number): string {
  if (count > 1) {
    return label('Continue this discussion', '继续这次讨论');
  }
  return isScreenshotAnchor(source.anchor)
    ? label('Continue with this screenshot', '继续问这张截图')
    : label('Continue with this passage', '继续问这段原文');
}

export function threadMaterialCounts(exchanges: readonly ChatExchange[]): Map<string, number> {
  const sets = new Map<string, Set<string>>();
  for (const { thread, source } of exchanges) {
    if (source && thread !== 'paper') {
      sets.set(thread, (sets.get(thread) ?? new Set<string>()).add(materialKey(source)));
    }
  }
  return new Map([...sets].map(([k, v]) => [k, v.size]));
}

function paperArchiveLookups(
  history: ReaderPort['state']['history'],
  docId: string,
  exchanges: readonly ChatExchange[]
) {
  return history.filter(
    r =>
      r.docId === docId &&
      r.meaning.trim() &&
      !exchanges.some(t => t.source?.anchor === r.anchor && t.answer === r.meaning)
  );
}

export function PaperChatLookups({
  app,
  docId,
  exchanges,
  summaryClass
}: {
  app: ReaderPort;
  docId: string;
  exchanges: readonly ChatExchange[];
  summaryClass: string;
}) {
  const [open, setOpen] = useState(false);
  const archive = paperArchiveLookups(app.state.history, docId, exchanges);
  if (!archive.length) {
    return null;
  }
  const onToggle = (e: Event) => {
    if ((e.currentTarget as HTMLDetailsElement).open) {
      setOpen(true);
    }
  };
  return (
    <details class="paper-chat-lookups text-xs text-muted mb-2" onToggle={onToggle}>
      <summary class={summaryClass}>
        {label(`Previous lookups (${archive.length})`, `历史查询（${archive.length}）`)}
      </summary>
      {open &&
        archive.map(r => (
          <div key={r.id} class="py-1">
            <DomSlot node={sourceChip(app, r, r.text)} />
            <strong class="ml-1.5">{r.text}</strong>
            <p class="my-px">{r.meaning}</p>
          </div>
        ))}
    </details>
  );
}
