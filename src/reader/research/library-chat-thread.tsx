import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { resolveSaveCandidates, type ChatTurn } from '../../shared/library-chat-branches.js';
import type { LibraryChatPreset, LibraryCitationRef } from '../../shared/research-types.js';
import { abstractOnlyLabel } from '../abstract-attach.js';
import { ChatQuestionRow, CopyAnswerButton } from '../chat/chat-primitives.js';
import { MarkdownBody } from '../chat/markdown-body.js';
import { el, readerLabel as t, undoLabel } from '../ui.js';
import { InfoTip } from '../ui-kit/Popover.js';
import { researchText } from './labels.js';
import { MAX_SCOPE } from './library-chat-scope.js';
import type { LibraryChatStore } from './library-chat-store.js';

export interface PopoverState {
  ref: LibraryCitationRef;
  anchor: { left: number; top: number; bottom: number };
}
const PRESETS: readonly [LibraryChatPreset, () => string][] = [
  ['compare_methods', () => t('Compare methods', '对比研究方法')],
  ['innovation_gaps', () => t('Innovation gaps', '挖掘创新空白')],
  ['limitations_open_problems', () => t('Limitations & Open Problems', '局限与开放问题')],
  ['cross_paper_disagreements', () => t('Cross-paper disagreements', '识别跨篇分歧')]
];
export const LC = {
  userTurn:
    'lc-turn is-user grid gap-2 max-w-[780px] w-full mx-auto px-5 py-4 rounded-md border-0 bg-surface-sunken',
  asstTurn:
    'lc-turn is-assistant grid gap-2 max-w-[780px] w-full mx-auto px-5 py-4 rounded-none border-0 border-b border-line bg-paper',
  speaker: 'lc-speaker text-xs font-[650] text-muted',
  userText: 'lc-user-text text-sm leading-[1.55] whitespace-pre-wrap [overflow-wrap:anywhere]',
  pill: 'flex-none rounded-pill font-semibold text-purple border-[var(--quote-border)] bg-lavender hover:bg-lavender-strong motion-safe:transition-colors motion-safe:duration-150',
  turnScope:
    'lc-turn-scope inline-flex items-center px-2 min-h-5 rounded-pill text-[11px] font-semibold bg-surface-sunken text-muted border border-line',
  turnCap:
    'lc-turn-cap inline-flex items-center px-2 min-h-5 rounded-pill text-[11px] font-semibold bg-warn-bg text-warn border border-warn-border',
  stopped:
    'lc-stopped-bar text-xs text-warn bg-warn-bg border border-warn-border rounded-sm px-[9px] py-1 justify-self-start',
  actions: 'lc-turn-actions flex items-center flex-wrap gap-2 pt-1.5 border-0 border-t border-line',
  select:
    'lc-save-target min-h-7 max-w-[240px] max-[700px]:max-w-full max-[700px]:w-full px-2 py-1 border border-line rounded-sm bg-surface-sunken text-desk-ink text-xs mobile:min-h-11 mobile:min-w-11 mobile:px-3 mobile:py-2',
  saved: 'bg-success-bg text-success border-success opacity-100',
  popover:
    'lc-popover fixed z-[32] w-[min(360px,calc(100vw-16px))] px-3 py-2.5 border border-line rounded-md bg-surface-popover shadow-popover grid gap-1.5 pointer-events-none'
};

const citeBadge = (ref: LibraryCitationRef) =>
  ref.kind === 'abstract' ? abstractOnlyLabel() : researchText.pageBadge(ref.page ?? 1);

function matchCitation(item: string, refs: readonly LibraryCitationRef[]) {
  const low = item.toLowerCase();
  return refs.find(ref => {
    const surname = ref.authorLabel
      .replace(/\bet\s+al\.?/i, '')
      .trim()
      .toLowerCase();
    if (!surname || !low.includes(surname) || !low.includes(ref.year.toLowerCase())) {
      return false;
    }
    if (ref.kind === 'abstract') {
      return /\babstract\b/i.test(item);
    }
    return (
      ref.page !== undefined &&
      /\b(?:pp?\.?|pages?)\b/i.test(item) &&
      new RegExp(`(?:^|[\\s,;p.\\-])${ref.page}(?:$|[^\\d])`).test(item)
    );
  });
}

const CITE_BASE =
  'lc-cite inline-flex items-center min-w-6 min-h-6 px-1.5 py-px mx-px rounded-sm text-xs font-semibold hover:underline focus-visible:underline motion-safe:transition-colors motion-safe:duration-150';
const citeCls = (kind: string) =>
  `${CITE_BASE} ${kind === 'abstract' ? 'bg-warn-bg text-warn border border-warn-border' : 'bg-lavender text-purple hover:bg-lavender-strong focus-visible:bg-lavender-strong'}`;

function makeCiteBtn(turnId: string, ref: LibraryCitationRef, text: string): HTMLButtonElement {
  const btn = el('button', citeCls(ref.kind), text);
  btn.type = 'button';
  Object.assign(btn.dataset, { turnId, citeKey: ref.key, kind: ref.kind });
  btn.ariaLabel = `${ref.title}, ${citeBadge(ref)}`;
  return btn;
}

function replaceTextCitations(
  node: Text,
  turnId: string,
  citations: readonly LibraryCitationRef[],
  matched: Set<string>
): void {
  const text = node.textContent ?? '';
  const frag = document.createDocumentFragment();
  let last = 0;
  let changed = false;
  for (const m of text.matchAll(/\(([^()]{4,260})\)/g)) {
    const idx = m.index ?? 0;
    const parts = m[1].split(/(\s*;\s*)/);
    const hits = parts.map((p, i) =>
      i % 2 === 0 ? matchCitation(p.trim(), citations) : undefined
    );
    if (!hits.some(Boolean)) {
      continue;
    }
    changed = true;
    if (idx > last) {
      frag.append(text.slice(last, idx));
    }
    const pushHit = (ref: LibraryCitationRef, labelText: string) => {
      matched.add(ref.key);
      frag.append(makeCiteBtn(turnId, ref, labelText));
    };
    if (parts.length === 1 && hits[0]) {
      pushHit(hits[0], m[0]);
    } else {
      frag.append('(');
      parts.forEach((p, i) => (hits[i] ? pushHit(hits[i]!, p) : frag.append(p)));
      frag.append(')');
    }
    last = idx + m[0].length;
  }
  if (changed) {
    if (last < text.length) {
      frag.append(text.slice(last));
    }
    node.replaceWith(frag);
  }
}

function enrichCitations(
  body: HTMLElement,
  turnId: string,
  citations: readonly LibraryCitationRef[]
) {
  if (!citations.length) {
    return [];
  }
  const matched = new Set<string>();
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (
      n.textContent?.includes('(') &&
      n.parentElement &&
      !n.parentElement.closest('code,pre,button,a,.katex')
    ) {
      nodes.push(n as Text);
    }
  }
  for (const node of nodes) {
    replaceTextCitations(node, turnId, citations, matched);
  }
  return citations.filter(c => !matched.has(c.key));
}

export function LibraryChatWelcome({ store }: { store: LibraryChatStore }) {
  void store.rev.value;
  const disabled = store.pending || !store.selectedDocs().length;
  const tip = t(
    'Compare methods, surface limitations, spot disagreements, and inspect verifiable inline citations across selected papers.',
    '基于本地文献卡片与全文索引综合分析研究方法、局限与跨篇分歧，每条引文均可悬停核验并直跳原文。'
  );
  return (
    <div class="lc-welcome max-w-[560px] m-auto px-4 py-6 text-center grid justify-items-center gap-4">
      <div class="lc-welcome-head inline-flex items-center gap-2">
        <h2 class="lc-welcome-title text-balance text-desk-ink m-0">
          {t('Ask across your local library', '跨文献库综合提问')}
        </h2>
        <InfoTip text={tip} />
      </div>
      <div class="lc-presets flex flex-wrap justify-center gap-2 mt-2">
        {PRESETS.map(([id, getLabel]) => (
          <button
            key={id}
            type="button"
            class={`btn lc-preset-chip px-4 py-2 ${LC.pill}`}
            data-preset={id}
            disabled={disabled}
            onClick={() => void store.runChat(getLabel(), id)}
          >
            {getLabel()}
          </button>
        ))}
      </div>
    </div>
  );
}

export function LibraryChatTurn({ store, turn }: { store: LibraryChatStore; turn: ChatTurn }) {
  void store.rev.value;
  const [unmatched, setUnmatched] = useState<LibraryCitationRef[]>([]);
  const candidates = resolveSaveCandidates(turn, store.allDocs(), store.selectedDocs());
  const busy = store.savingTurns.has(turn.id);
  const selected = candidates.some(d => d.id === turn.targetDocId)
    ? turn.targetDocId!
    : (candidates[0]?.id ?? '');
  const sourceTip = turn.sources
    .map(s => (s.kind === 'abstract' ? `${s.title} (${abstractOnlyLabel()})` : s.title))
    .join('\n');
  const saveCls = turn.savedNote ? `btn lc-save-note is-saved ${LC.saved}` : 'btn lc-save-note';
  const onPickTarget = (e: Event) => {
    turn.targetDocId = (e.currentTarget as HTMLSelectElement).value;
    store.bump();
  };
  const absCount = turn.usedAbstractOnlyIds.length;
  return (
    <>
      <ChatQuestionRow
        rowClass={LC.userTurn}
        speakerClass={LC.speaker}
        textClass={LC.userText}
        text={turn.question}
      />
      <div class={turn.stopped ? `${LC.asstTurn} is-stopped` : LC.asstTurn}>
        <div class="lc-turn-head flex items-center flex-wrap gap-2">
          <span class={LC.speaker}>{t('Library Chat', '文献库对话')}</span>
          {turn.sources.length > 0 && (
            <span class={LC.turnScope} title={sourceTip}>
              {researchText.lcTurnScope(turn.sources.length)}
            </span>
          )}
          {absCount > 0 && (
            <span class="abstract-badge">
              {t(`${absCount} Abstract only`, `含 ${absCount} 篇仅摘要`)}
            </span>
          )}
          {turn.truncatedCount > 0 && (
            <span class={LC.turnCap}>
              {researchText.lcTurnCapped(MAX_SCOPE, turn.truncatedCount)}
            </span>
          )}
        </div>
        <MarkdownBody
          className="lc-answer-body"
          text={turn.answer}
          skipCitations
          enhance={n => setUnmatched(enrichCitations(n, turn.id, turn.citations))}
        />
        {unmatched.length > 0 && (
          <div class="lc-sources-strip flex flex-wrap gap-1.5 pt-1.5 border-0 border-t border-dashed border-line">
            {unmatched.map(ref => (
              <button
                key={ref.key}
                type="button"
                class={citeCls(ref.kind)}
                data-turn-id={turn.id}
                data-cite-key={ref.key}
                data-kind={ref.kind}
                aria-label={`${ref.title}, ${citeBadge(ref)}`}
              >
                {`(${ref.authorLabel}, ${ref.year}, ${citeBadge(ref)})`}
              </button>
            ))}
          </div>
        )}
        {turn.stopped && (
          <div class={LC.stopped} role="status">
            {t('Stopped · partial response', '已停止 · 保留已生成内容')}
          </div>
        )}
        <div class={LC.actions}>
          {!turn.savedNote && candidates.length > 1 && (
            <select
              class={LC.select}
              aria-label={researchText.lcSaveTargetLabel()}
              disabled={busy}
              value={selected}
              onChange={onPickTarget}
            >
              {candidates.map(d => (
                <option key={d.id} value={d.id}>
                  {(d.paperTitle || d.title) +
                    (d.kind === 'abstract' ? ` (${abstractOnlyLabel()})` : '')}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            class={saveCls}
            disabled={busy || Boolean(turn.savedNote)}
            data-saved={turn.savedNote ? 'true' : undefined}
            onClick={() => void store.saveToNotes(turn)}
          >
            {turn.savedNote ? t('✓ Saved', '✓ 已存入') : t('Save to Notes', '存入笔记')}
          </button>
          {turn.savedNote && (
            <button
              type="button"
              class="text-btn lc-undo-note"
              disabled={busy}
              onClick={() => void store.undoNote(turn)}
            >
              {undoLabel()}
            </button>
          )}
          <CopyAnswerButton text={turn.answer} className="lc-copy-btn" />
          {turn.stopped && (
            <button
              type="button"
              class="text-btn lc-retry-btn"
              onClick={() => void store.runChat(turn.question, turn.preset)}
            >
              {t('Retry', '重试')}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export function LibraryChatPopover({ pop }: { pop: PopoverState | null }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!pop || !node) {
      return;
    }
    const pw = node.offsetWidth || Math.min(360, innerWidth - 16);
    const ph = node.offsetHeight || 160;
    const { anchor } = pop;
    node.style.left = `${Math.max(8, Math.min(anchor.left, innerWidth - pw - 8))}px`;
    node.style.top = `${anchor.top >= ph + 12 ? anchor.top - ph - 8 : Math.max(8, Math.min(anchor.bottom + 8, innerHeight - ph - 8))}px`;
  }, [pop]);
  if (!pop) {
    return <div class={LC.popover} role="tooltip" hidden />;
  }
  const badge =
    pop.ref.kind === 'abstract' ? (
      <span class="abstract-badge">{abstractOnlyLabel()}</span>
    ) : (
      <span class="lc-pop-page flex-none px-[7px] py-0.5 rounded-pill bg-lavender text-purple text-xs font-semibold whitespace-nowrap">
        {researchText.pageBadge(pop.ref.page ?? 1)}
      </span>
    );
  return (
    <div ref={ref} class={LC.popover} role="tooltip">
      <div class="lc-pop-head flex items-start justify-between gap-2">
        <strong class="lc-pop-title text-[13px] font-[650] leading-[1.35] [overflow-wrap:anywhere]">
          {pop.ref.title}
        </strong>
        {badge}
      </div>
      <blockquote class="lc-pop-quote text-[12.5px] leading-normal ps-2 border-0 border-s-2 border-[var(--quote-border)] [overflow-wrap:anywhere] max-h-[140px] overflow-auto">
        {pop.ref.quote}
      </blockquote>
      <div class="lc-pop-hint text-[11.5px] text-muted">
        {t('Click to open in Reader', '点击跳转原文精读')}
      </div>
    </div>
  );
}
