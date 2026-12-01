import { useRef } from 'preact/hooks';
import type { DeepSearchHardFilters } from '../../shared/deep-search-types.js';
import { readerLabel as t } from '../ui.js';
import { DS as C } from './deep-search-card.js';
import type { DeepSearchStore } from './deep-search-state.js';

const STARTER = () =>
  t(
    'How do serving engines eliminate KV-cache memory fragmentation in autoregressive generation?',
    '大语言模型推理引擎如何消除自回归生成中的 KV 缓存显存碎片？'
  );
const Q_PH = () =>
  t(
    'e.g., How do serving systems eliminate KV-cache memory fragmentation in autoregressive generation?',
    '例如：大语言模型推理系统如何消除自回归生成中的 KV 缓存显存碎片？'
  );
const EXTRA_PH = () =>
  t(
    'Optional extra constraints (e.g., exclude surveys, focus on recent benchmarks)…',
    '可选补充要求（如排除综述、聚焦最新评测）…'
  );
const FILTERS: readonly (readonly [keyof DeepSearchHardFilters, () => string])[] = [
  ['excludeSurveys', () => t('Exclude surveys', '排除综述')],
  ['peerReviewedOnly', () => t('Peer-reviewed only', '仅同行评审')]
];
const L = {
  area: 'ds-query-input w-full box-border px-4 py-3 border border-border-strong rounded-md text-desk-ink resize-y',
  sel: 'ds-rounds-select min-h-8 mobile:min-h-11 px-2 py-1 border border-border-strong rounded-sm bg-paper text-desk-ink text-[12.5px]'
};

export function DeepSearchScoping({ store }: { store: DeepSearchStore }) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const s = store.ui.value;
  const empty = !s.query.trim();
  const example = STARTER();

  const setAnswer = (k: string, val?: string) => {
    const answers = { ...s.answers };
    if (val) {
      answers[k] = val;
    } else {
      delete answers[k];
    }
    store.patch({ answers });
  };
  const onQuery = (e: Event) =>
    store.patch({ query: (e.currentTarget as HTMLTextAreaElement).value });
  const onRounds = (e: Event) =>
    store.patch({ rounds: Number((e.currentTarget as HTMLSelectElement).value) === 3 ? 3 : 2 });
  const onExtra = (e: Event) => {
    const v = (e.currentTarget as HTMLInputElement).value;
    setAnswer('_extra', v.trim() ? v : undefined);
  };
  const onExample = () => {
    store.patch({ query: example });
    areaRef.current?.focus();
  };
  const onSubmit = (e: Event) => {
    e.preventDefault();
    void store.runClarify();
  };
  const onSkip = () => void store.startSearch(true);
  const onStart = () => void store.startSearch(false);
  const onReset = () => store.patch({ questions: [], answers: {} });

  return (
    <div class={`ds-scoping ${C.wrap}`}>
      <form class={`ds-scope-form ${C.card}`} onSubmit={onSubmit}>
        <textarea
          ref={areaRef}
          class={L.area}
          rows={4}
          maxLength={1000}
          value={s.query}
          aria-label={t('Research question', '研究问题')}
          placeholder={Q_PH()}
          onInput={onQuery}
        />
        <div class={`ds-filter-row ${C.row}`}>
          {FILTERS.map(([key, label]) => {
            const on = Boolean(s.hardFilters[key]);
            const tog = () => store.patch({ hardFilters: { ...s.hardFilters, [key]: !on } });
            return (
              <button
                key={key}
                type="button"
                class={`ds-filter-chip ${C.chip}`}
                data-filter={key}
                aria-pressed={on ? 'true' : 'false'}
                onClick={tog}
              >
                {label()}
              </button>
            );
          })}
        </div>
        <div class={`ds-scope-controls ${C.row}`}>
          <label class="ds-rounds-wrap inline-flex items-center gap-1.5 me-auto text-[12.5px] text-muted">
            <span class="ds-rounds-lbl">{t('Depth', '深度')}</span>
            <select
              class={L.sel}
              aria-label={t('Search depth rounds', '深搜轮次')}
              value={String(s.rounds)}
              onChange={onRounds}
            >
              <option value="2">{t('2 rounds (Standard)', '2 轮（标准）')}</option>
              <option value="3">{t('3 rounds (Thorough)', '3 轮（深入）')}</option>
            </select>
          </label>
          <button type="submit" class="btn primary ds-clarify-btn" disabled={empty || s.clarifying}>
            {t('Clarify', 'Clarify 澄清范围')}
          </button>
          <button type="button" class="btn ds-skip-btn" disabled={empty} onClick={onSkip}>
            {t('Skip clarification', '跳过澄清直接搜')}
          </button>
        </div>
      </form>
      {empty && !s.questions.length && !s.clarifying && (
        <div class="ds-examples grid gap-2">
          <span class="ds-examples-lbl text-muted">{t('Try an example', '示例问题')}</span>
          <button
            type="button"
            class="btn ds-example-chip rounded-sm whitespace-normal"
            onClick={onExample}
          >
            {example}
          </button>
        </div>
      )}
      {(s.clarifying || s.questions.length > 0) && (
        <section
          class={`ds-clarify-panel ${C.card}`}
          aria-label={t('Clarifying questions', 'Clarify 澄清问题')}
        >
          {s.clarifying ? (
            <p class="ds-clarify-loading m-0 text-muted text-[13px]">
              {t('Generating 2–4 focused clarifying questions…', '正在生成 2–4 个聚焦澄清问题…')}
            </p>
          ) : (
            <>
              <h2 class="ds-clarify-title text-balance">
                {t('Refine search scope', '确认检索范围')}
              </h2>
              {s.questions.map((q, i) => (
                <div
                  key={q.id}
                  class={`ds-q-card grid gap-1.5 ${i ? 'pt-2 border-t border-line' : 'pt-0 border-t-0'}`}
                >
                  <p class="ds-q-text m-0 text-[13.5px] font-semibold">{q.question}</p>
                  <div class={`ds-q-options ${C.row}`}>
                    {q.options.map(opt => {
                      const on = s.answers[q.id] === opt;
                      const tog = () => setAnswer(q.id, on ? undefined : opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          class={`ds-opt-chip ${C.chip}`}
                          aria-pressed={on ? 'true' : 'false'}
                          onClick={tog}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <input
                type="text"
                class="search ds-refine-input min-h-9 mobile:min-h-11 px-2.5 py-1.5"
                maxLength={400}
                value={s.answers._extra ?? ''}
                aria-label={t('Additional scope constraints', '补充检索要求')}
                placeholder={EXTRA_PH()}
                onInput={onExtra}
              />
              <div class={`ds-clarify-actions ${C.row}`}>
                <button type="button" class="btn primary ds-start-btn" onClick={onStart}>
                  {t('Start Deep Search', '开始深度检索')}
                </button>
                <button type="button" class="btn ds-reset-q-btn" onClick={onReset}>
                  {t('Edit question', '重新澄清')}
                </button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
