import {
  DEFAULT_TARGET_LANGUAGE,
  targetLanguageBcp47,
  targetLanguageLabel,
  targetsSimplifiedChinese
} from '../../shared/languages.js';
import type { ChatSource } from '../../shared/types.js';
import { ChatQuestionRow, ClearChatButton } from '../chat/chat-primitives.js';
import type { AnswerQuote } from '../discussion-drafts.js';
import { compactReader } from '../reading-desk.js';
import { QuestionModelPicker } from '../question-model.js';
import { chatSource, materialKey } from '../selection-context.js';
import { GLYPH_PATHS, message, readerLabel as label, toast } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { shortSummary } from './chat-payload.js';
import type { SelectionChatStore } from './chat-store.js';

export function composerPlaceholder(store: SelectionChatStore): string {
  if (store.draft().quote) {
    return label('Ask about the quoted reply…', '针对引用的回答继续提问…');
  }
  return store.item.hit.regionText === undefined
    ? label('Ask about this selection…', '针对此选段提问…')
    : label('Ask about this screenshot…', '针对这张截图提问…');
}

function SourceLink({ store, source }: { store: SelectionChatStore; source: ChatSource }) {
  return (
    <button
      type="button"
      class="text-btn material-source inline-block overflow-hidden text-ellipsis whitespace-nowrap underline underline-offset-2"
      title={`${label('View in paper', '查看原处')} · ${source.label}`}
      onClick={() => void store.openSource(source).catch(e => toast(message(e)))}
    >
      {store.sourceCaption(source)}
    </button>
  );
}

export function SourcePreview({ store }: { store: SelectionChatStore }) {
  const { hit, source, selection } = store.item;
  if (hit.regionText !== undefined && hit.image) {
    return (
      <button
        type="button"
        class="discussion-region-source flex items-center self-start gap-2.5 max-w-full p-0.5 text-desk-ink text-start"
        onClick={() =>
          void store.app.openNotebookSource(new URL(source.sourceUrl)).catch(e => toast(message(e)))
        }
      >
        <img
          src={hit.image}
          width={104}
          height={64}
          loading="lazy"
          class="w-[104px] h-16 object-contain border border-line rounded-sm bg-paper"
          alt={
            store.app.doc.kind === 'pdf'
              ? label('Selected PDF area', '框选的 PDF 区域')
              : label('Selected article area', '框选的阅读区域')
          }
        />
        <span class="grid gap-0.5">
          <span>{source.label}</span>
          <span class="discussion-region-link text-purple underline underline-offset-[3px]">
            {label('View in paper', '查看原处')}
          </span>
        </span>
      </button>
    );
  }
  const side =
    hit.side === 'translation' ? label('Translation', '译文') : label('Original', '原文');
  const place =
    store.app.doc.kind === 'web'
      ? source.label || label('Article', '文章')
      : label(`Page ${source.page}`, `第 ${source.page} 页`);
  return (
    <details
      class="discussion-source text-muted text-[13px]"
      open={!matchMedia(compactReader).matches}
    >
      <summary class="w-fit min-h-6 py-0.5 cursor-pointer text-purple">
        {`${side} · ${place}`}
      </summary>
      <blockquote dir="auto">{selection}</blockquote>
    </details>
  );
}

export function UserTurn(p: {
  store: SelectionChatStore;
  text: string;
  quote?: string;
  source?: ChatSource;
  hasEarlier: boolean;
}) {
  return (
    <ChatQuestionRow
      rowClass="chat-turn user"
      speakerClass="speaker"
      quoteClass="answer-quote line-clamp-2 overflow-hidden wrap-anywhere whitespace-pre-line mt-[3px] mb-[7px] ps-[7px] border-0 border-s-2 border-solid border-s-[var(--quote-border)] text-muted text-xs"
      text={p.text}
      quote={p.quote}
      source={p.source && p.hasEarlier ? <SourceLink store={p.store} source={p.source} /> : null}
    />
  );
}

export function AnswerQuoteBar({
  store,
  quote,
  onEditNote
}: {
  store: SelectionChatStore;
  quote: AnswerQuote;
  onEditNote: () => void;
}) {
  const keepSel = (e: Event) => {
    if (e.target instanceof Element && e.target.closest('button')) {
      e.preventDefault();
    }
  };
  return (
    <div
      class="answer-selection"
      role="group"
      aria-label={label('Selected answer text', '选中的回答文本')}
      aria-description={quote.text}
      onPointerDown={keepSel}
      onMouseDown={keepSel}
    >
      {store.notes.acceptsExcerpt && (
        <button
          type="button"
          class="text-btn"
          disabled={store.notes.saving}
          onClick={() => store.insertQuoteIntoNote(quote, onEditNote)}
        >
          {label('Insert into note', '插入手写草稿')}
        </button>
      )}
      <button type="button" class="text-btn" onClick={() => store.useQuote(quote)}>
        {label('Ask follow-up', '针对选句追问')}
      </button>
    </div>
  );
}

function translateStarter(
  isCrop: boolean,
  side: string,
  target: string,
  targetName: string
): { caption: string; prompt: string } | undefined {
  if (isCrop) {
    return undefined;
  }
  if (side === 'translation') {
    return targetLanguageBcp47(target) !== 'en'
      ? {
          caption: label('Translate to English', '翻译为英文'),
          prompt: label('Translate this selection into English.', '将此选段翻译为英文。')
        }
      : undefined;
  }
  return !targetsSimplifiedChinese(target)
    ? {
        caption: label(`Translate to ${targetName}`, `翻译为${targetName}`),
        prompt: label(
          `Translate this selection into ${targetName}.`,
          `将此选段翻译为${targetName}。`
        )
      }
    : undefined;
}

export function ChatModelBar({
  store,
  connected
}: {
  store: SelectionChatStore;
  connected: boolean;
}) {
  const { app, item, state } = store;
  const off = Boolean(state.pending || !connected);
  const isCrop = item.hit.regionText !== undefined;
  const target = app.state.settings.targetLanguage || DEFAULT_TARGET_LANGUAGE;
  const targetName = label(targetLanguageLabel(target, false), targetLanguageLabel(target, true));
  const translateAction = translateStarter(isCrop, item.hit.side, target, targetName);
  const isolated = Boolean(state.isolated);
  const starterCls = 'chat-starter mobile:min-w-11 mobile:min-h-11 mobile:px-2 mobile:py-1';
  return (
    <div class="chat-model-bar flex items-center flex-wrap gap-1.5 flex-none min-w-0">
      <div class="chat-starters">
        <button
          type="button"
          class={`${starterCls} selection-explain-action`}
          disabled={off}
          onClick={() => void store.ask({ mode: 'explain', prompt: store.explainPrompt() })}
        >
          {label('Explain', '解释')}
        </button>
        {translateAction && (
          <button
            type="button"
            class={starterCls}
            disabled={off}
            onClick={() => void store.ask({ mode: 'translate', prompt: translateAction.prompt })}
          >
            {translateAction.caption}
          </button>
        )}
      </div>
      <button
        type="button"
        class={`${starterCls} chat-scope-toggle`}
        aria-pressed={isolated ? 'true' : 'false'}
        disabled={Boolean(state.pending)}
        title={
          isCrop
            ? label(
                'Ask using only this crop without prior thread history',
                '仅基于当前截图提问，不带入之前的对话历史'
              )
            : label(
                'Ask using only this selection without prior thread history',
                '仅基于当前选段提问，不带入之前的对话历史'
              )
        }
        onClick={() => store.toggleIsolated()}
      >
        {isCrop ? label('This crop only', '仅看此图') : label('Isolated turn', '不带历史')}
      </button>
      <ClearChatButton
        visible={Boolean(state.turns.length || state.stopped)}
        busy={Boolean(state.pending)}
        resetKey={store.clearReset}
        onClear={() => store.clearThread()}
      />
      <QuestionModelPicker app={app} />
    </div>
  );
}

export function ComposerPrefix({ store }: { store: SelectionChatStore }) {
  const { state, app, item } = store;
  const { activeDraft, drafts } = state;
  const draft = store.draft();
  const choices = [...drafts].filter(
    ([key, other]) => key === 'paper' || key === activeDraft || other.text.trim()
  );
  const current = chatSource(item);
  const previous = state.isolated ? [] : store.earlierSources(current);
  const following = state.turns.length > 0 || Boolean(state.pending);
  const canAddShot = Boolean(app.view?.beginRegion && following);
  const unasked =
    previous.length > 0 &&
    !state.turns.some(t => t.source && materialKey(t.source) === materialKey(current));
  const last = state.turns.at(-1)?.source;
  const returnTo =
    store.previous ?? (last && unasked ? { source: last, thread: store.thread } : undefined);
  const showRemove = Boolean(returnTo && (!last || materialKey(last) !== materialKey(current)));
  return (
    <>
      {choices.length > 1 && (
        <select
          class="chat-drafts max-w-full min-w-0 px-1.5 py-[3px] border border-border-strong rounded-sm bg-paper text-desk-ink text-xs"
          aria-label={label('Question drafts', '提问草稿')}
          value={activeDraft}
          onChange={e => store.setActiveDraft((e.currentTarget as HTMLSelectElement).value)}
        >
          {choices.map(([key, other]) => {
            const num = Math.floor((other.quote?.turn ?? 0) / 2) + 1;
            const title = other.quote
              ? `${label(`Answer ${num}`, `第 ${num} 条回答`)} · ${shortSummary(other.quote.text)}`
              : label('Paper selection', '当前选段');
            const suffix =
              key !== activeDraft && other.text.trim() ? label(' (draft)', '（草稿）') : '';
            return (
              <option key={key} value={key}>
                {title + suffix}
              </option>
            );
          })}
        </select>
      )}
      {draft.quote && (
        <blockquote class="answer-quote line-clamp-2 overflow-hidden wrap-anywhere whitespace-pre-line mt-[3px] mb-[7px] ps-[7px] border-0 border-s-2 border-solid border-s-[var(--quote-border)] text-muted text-xs">
          {draft.quote.text}
        </blockquote>
      )}
      {(canAddShot || previous.length > 0) && (
        <div class="followup-material flex items-center flex-wrap gap-x-2 gap-y-0.5 text-muted text-xs">
          {previous.length > 0 && (
            <>
              <span>{label('Using', '参考')}</span>
              {[...previous, current].map(src => (
                <SourceLink key={materialKey(src)} store={store} source={src} />
              ))}
              {showRemove && (
                <button
                  type="button"
                  class="material-remove inline-flex items-center justify-center gap-[5px] min-w-[26px]"
                  aria-label={label('Remove this material', '移除刚加入的材料')}
                  title={label('Remove this material', '移除刚加入的材料')}
                  onClick={() => void app.resumeDiscussion(returnTo!).catch(e => toast(message(e)))}
                >
                  <SvgIcon d={GLYPH_PATHS.close} size={13} />
                </button>
              )}
            </>
          )}
          {canAddShot && (
            <button
              type="button"
              class="text-btn add-discussion-material inline-flex items-center gap-[5px] ms-auto"
              onClick={() => app.addDiscussionScreenshot()}
            >
              <SvgIcon d={GLYPH_PATHS.capture} size={15} />
              {unasked
                ? label('Replace with a screenshot', '重新框选')
                : label('Add a screenshot', '再截一张')}
            </button>
          )}
        </div>
      )}
    </>
  );
}
