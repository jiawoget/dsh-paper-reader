import { signal } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { QuestionCatalog, QuestionModel, Settings } from '../shared/types.js';
import { moveMenuFocus } from './shell-a11y.js';
import { api, el, message, readerLabel as label, type ReaderPort } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';
import { Popover } from './ui-kit/Popover.js';

const CACHE_KEY = 'reader.question-model.catalog';
const POPOVER_ID = 'questionModelPopover';
const CLS = {
  trigger:
    'text-btn question-model-trigger inline-flex items-center gap-1 min-w-6 min-h-7 px-1.5 py-1 text-xs in-[.paper-chat-attachment]:max-w-[48%] mobile:in-[.paper-chat-attachment]:max-w-full mobile:min-w-11 mobile:min-h-11 mobile:justify-center',
  popover:
    'question-model-popover p-2 w-[min(296px,calc(100vw-16px))] max-h-[min(360px,calc(100dvh-16px))] mobile:max-h-[min(440px,calc(100dvh-24px))] overflow-y-auto text-[13px] open:flex flex-col gap-1.5',
  option:
    'question-model-option flex items-center gap-[7px] w-full min-h-[30px] mobile:min-h-11 px-2 py-[5px] rounded-sm text-start bg-transparent text-desk-ink text-[13px] cursor-pointer transition-colors duration-150 motion-reduce:transition-none enabled:hover:bg-lavender focus-visible:bg-lavender aria-selected:bg-surface-tint aria-selected:text-purple aria-selected:font-semibold disabled:opacity-55 disabled:cursor-default',
  effort:
    'question-model-effort inline-flex items-center justify-center min-h-7 min-w-7 mobile:min-h-11 mobile:min-w-11 px-2.5 py-1 border border-line rounded-pill bg-paper text-desk-ink text-xs cursor-pointer transition-colors duration-150 motion-reduce:transition-none enabled:hover:bg-lavender focus-visible:bg-lavender aria-pressed:border-purple aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:font-semibold disabled:opacity-55 disabled:cursor-default',
  chevron:
    'question-model-chevron flex-none text-muted transition-transform duration-150 motion-reduce:transition-none',
  reload:
    'text-btn question-model-reload self-start min-h-7 mobile:min-h-11 mobile:min-w-11 mobile:justify-center px-1 py-0.5 text-xs',
  group: 'question-model-group px-1.5 pt-1.5 pb-0.5 text-xs font-[650] text-muted',
  efforts: 'question-model-efforts flex flex-col gap-1.5 pt-1.5 border-t border-line',
  status: 'question-model-status m-0 px-1 py-0.5 text-xs text-muted empty:hidden',
  check: 'question-model-check flex-none text-purple'
};

const catalogSig = signal<QuestionCatalog | undefined>(undefined);
const revSig = signal(0);
const activeAnchor = signal<HTMLButtonElement | null>(null);
let prefetched = false;
let inFlight: Promise<QuestionCatalog> | undefined;

const qTitle = () => label('Question model', '问答模型');
const popEl = () => document.getElementById(POPOVER_ID);
const findModel = (cat: QuestionCatalog | undefined, prov?: string, id?: string) => {
  const g = prov ? cat?.groups.find(x => x.id === prov) : undefined;
  const list = g?.models ?? cat?.groups.flatMap(x => x.models);
  return { g, m: id ? list?.find(x => x.id === id) : undefined };
};
const closeAnchor = (a: HTMLButtonElement | null, restore = false) => {
  if (a && activeAnchor.peek() === a) {
    activeAnchor.value = null;
  }
  if (restore && a?.isConnected) {
    a.focus({ preventScroll: true });
  }
};

export const questionConnected = (s: Settings): boolean =>
  Boolean(s.questionModel) || s.aiMode !== 'unconfigured';

export function formatQuestionModelCaption(
  s: Pick<Settings, 'aiMode' | 'hostProvider' | 'hostModel' | 'model' | 'questionModel'>,
  catalog?: QuestionCatalog
): { caption: string; providerName?: string } {
  const q = s.questionModel;
  const prov = q ? q.provider : s.hostProvider;
  const id = q?.model ?? (s.aiMode === 'dsh' ? s.hostModel : undefined);
  if (!id) {
    return { caption: s.aiMode === 'api' && s.model ? s.model : '' };
  }
  const { g, m } = findModel(catalog, prov, id);
  const re = q?.reasoningEffort;
  const eff = re && (m?.reasoning?.efforts.find(e => e.id === re)?.name || re);
  const caption = [m?.name || id, eff].filter(Boolean).join(' · ');
  return { caption, providerName: g?.name || prov };
}

function fetchCatalog(): Promise<QuestionCatalog> {
  return (inFlight ??= api('ai.models', {})
    .then(res => {
      prefetched = true;
      catalogSig.value = res;
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(res));
      } catch {}
      return res;
    })
    .finally(() => {
      inFlight = undefined;
    }));
}

function syncCache(s: Settings): void {
  if (!catalogSig.peek() && typeof localStorage !== 'undefined') {
    try {
      const p = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null') as QuestionCatalog | null;
      if (p && Array.isArray(p.groups) && Array.isArray(p.failures)) {
        catalogSig.value = p;
      }
    } catch {}
  }
  if (!prefetched && !inFlight && (s.aiMode === 'dsh' || s.questionModel)) {
    void fetchCatalog().catch(() => undefined);
  }
}

function onPopoverKey(e: KeyboardEvent): void {
  const root = popEl();
  const list = root?.querySelector('.question-model-list');
  const items = list
    ? [...list.querySelectorAll<HTMLButtonElement>('[role="option"]:enabled')]
    : [];
  const act = document.activeElement;
  if (items.length && (act === root || act === list || items.includes(act as HTMLButtonElement))) {
    moveMenuFocus(items, e);
  }
}

function statusMeta(err: string, bad: boolean, cat?: QuestionCatalog): [string, boolean] {
  if (err) {
    return [err, true];
  }
  if (!cat) {
    return [label('Loading DSH models…', '正在加载 DSH 模型…'), false];
  }
  const empty = cat.groups.every(g => !g.models.length);
  const failed = cat.failures.map(p => p.name || p.id).join(', ');
  if (bad) {
    return [
      label(
        'The saved effort is unavailable. Choose a new effort or use the model default.',
        '已保存的推理强度不可用，可重新选择或使用模型默认值。'
      ),
      Boolean(failed) || empty
    ];
  }
  if (failed) {
    return [`${label('Unavailable providers', '暂不可用的提供商')} · ${failed}`, true];
  }
  return empty
    ? [label('DSH has no models available.', 'DSH 当前没有可用模型。'), true]
    : ['', false];
}

type PickFn = (next: QuestionModel | null, close: boolean) => void;
function renderList(s: Settings, cat: QuestionCatalog | undefined, saving: boolean, pick: PickFn) {
  const sel = s.questionModel;
  const groups = (cat?.groups ?? []).filter(g => g.models.length > 0);
  const def = formatQuestionModelCaption({ ...s, questionModel: undefined }, cat).caption;
  const defText = label('Reader default', '阅读器默认模型') + (def ? ' · ' + def : '');
  const opt = (k: string, t: string, on: boolean, off: boolean, fn?: () => void) => (
    <button
      key={k}
      type="button"
      role="option"
      aria-selected={on ? 'true' : 'false'}
      disabled={off}
      class={CLS.option}
      onClick={fn}
    >
      <SvgIcon d="m4 12 5 5L20 6" size={13} cls={CLS.check + (on ? '' : ' opacity-0')} />
      <span>{t}</span>
    </button>
  );
  const missing = sel && cat && !findModel(cat, sel.provider, sel.model).m;
  return (
    <div role="listbox" aria-label={qTitle()} class="question-model-list flex flex-col gap-0.5">
      {opt('__def__', defText, !sel, saving, () => pick(null, true))}
      {groups.map(g => [
        <div key={`g:${g.id}`} class={CLS.group}>
          {g.name || g.id}
        </div>,
        ...g.models.map(m => {
          const on = Boolean(sel?.provider === g.id && sel.model === m.id);
          const effs = m.reasoning?.efforts;
          const re = on ? effs?.find(e => e.id === sel?.reasoningEffort)?.id : undefined;
          const go = () =>
            pick({ provider: g.id, model: m.id, reasoningEffort: re }, !effs?.length);
          return opt(`${g.id}/${m.id}`, m.name || m.id, on, saving, go);
        })
      ])}
      {missing &&
        opt('__unavail__', `${sel.model} · ${label('unavailable', '不可用')}`, true, true)}
    </div>
  );
}

function QuestionModelPopover({ app, anchor }: { app: ReaderPort; anchor: HTMLButtonElement }) {
  const catalog = catalogSig.value;
  void revSig.value;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const focusRef = useRef<'option' | 'effort' | null>(catalogSig.peek() ? 'option' : null);
  const load = (focus: boolean) => {
    setError('');
    if (focus) {
      focusRef.current = 'option';
    }
    const fb = label('Could not load the DSH model catalog.', '无法加载 DSH 模型列表。');
    void fetchCatalog().catch(e => setError(message(e) || fb));
  };
  useEffect(() => load(!catalogSig.peek()), []);
  useLayoutEffect(() => {
    const mode = focusRef.current;
    if (mode) {
      focusRef.current = null;
      const [boxSel, a, b] =
        mode === 'effort'
          ? ['.question-model-effort-row', '[aria-pressed="true"]', 'button']
          : ['.question-model-list', '[aria-selected="true"]:enabled', '[role="option"]:enabled'];
      const box = popEl()?.querySelector(boxSel);
      (box?.querySelector<HTMLElement>(a) ?? box?.querySelector<HTMLElement>(b))?.focus({
        preventScroll: true
      });
    }
  });
  const apply = async (next: QuestionModel | null, closeAfter: boolean) => {
    if (saving) {
      return;
    }
    setSaving(true);
    setError('');
    try {
      const { questionModel } = await api('ai.selectModel', { questionModel: next });
      app.state.settings.questionModel = questionModel;
      focusRef.current = closeAfter ? null : 'effort';
      revSig.value += 1;
      setSaving(false);
      if (closeAfter) {
        closeAnchor(anchor, true);
      }
      await app.refresh();
    } catch (err) {
      setSaving(false);
      setError(message(err));
    }
  };
  const effLbl = label('Reasoning effort', '推理强度');
  const sel = app.state.settings.questionModel;
  const r = sel ? findModel(catalog, sel.provider, sel.model).m?.reasoning : undefined;
  const efforts = r?.efforts ?? [];
  const valid = !sel?.reasoningEffort || efforts.some(e => e.id === sel.reasoningEffort);
  const bad = Boolean(efforts.length && sel && !valid);
  const defN =
    r?.defaultEffort && (efforts.find(e => e.id === r.defaultEffort)?.name || r.defaultEffort);
  const defEff = label('Model default', '模型默认') + (defN ? ' · ' + defN : '');
  const [statusText, showReload] = statusMeta(error, bad, catalog);
  const effBtn = (id: string | undefined, text: string, active: boolean) => (
    <button
      key={id ?? '__default__'}
      type="button"
      aria-pressed={active ? 'true' : 'false'}
      disabled={saving}
      class={CLS.effort}
      onClick={() => sel && void apply({ ...sel, reasoningEffort: id }, true)}
    >
      {text}
    </button>
  );
  return (
    <Popover
      id={POPOVER_ID}
      open
      anchor={anchor}
      onClose={res => closeAnchor(anchor, res)}
      placement="bottom-end"
      role="dialog"
      ariaLabel={qTitle()}
      className={CLS.popover}
      onKeyDown={onPopoverKey}
    >
      <div class="question-model-head px-1.5 pt-0.5 pb-1.5 border-b border-line text-xs text-muted">
        <strong>{qTitle()}</strong>
      </div>
      {renderList(app.state.settings, catalog, saving, (n, c) => void apply(n, c))}
      {efforts.length > 0 && sel && (
        <div role="group" aria-label={effLbl} class={CLS.efforts}>
          <span class="question-model-efforts-label px-1 text-xs font-[650] text-muted">
            {effLbl}
          </span>
          <div class="question-model-effort-row flex flex-wrap gap-[5px]">
            {effBtn(undefined, defEff, !sel.reasoningEffort || !valid)}
            {efforts.map(e => effBtn(e.id, e.name || e.id, sel.reasoningEffort === e.id))}
          </div>
        </div>
      )}
      <p role="status" class={CLS.status}>
        {statusText}
      </p>
      {showReload && (
        <button type="button" class={CLS.reload} onClick={() => load(true)}>
          {label('Reload models', '重新加载模型')}
        </button>
      )}
    </Popover>
  );
}

export function QuestionModelPicker({ app, className }: { app: ReaderPort; className?: string }) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const suppressRef = useRef(false);
  void revSig.value;
  const btn = btnRef.current;
  const open = activeAnchor.value === btn && btn !== null;
  const r = formatQuestionModelCaption(app.state.settings, catalogSig.value);
  const text = r.caption || label('Choose model', '选择模型');
  const aria = [qTitle(), r.providerName, text].filter(Boolean).join(' · ');
  const setSup = (v: boolean) => {
    suppressRef.current = v;
  };
  const onClick = () => {
    if (suppressRef.current) {
      setSup(false);
      return;
    }
    activeAnchor.value = open ? null : btnRef.current;
  };
  useEffect(() => {
    syncCache(app.state.settings);
    return () => closeAnchor(btnRef.current);
  }, [app]);
  const chevCls = `${CLS.chevron} ${open ? '-rotate-90' : 'rotate-90'}`;
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        class={className ? `${CLS.trigger} ${className}` : CLS.trigger}
        aria-haspopup="dialog"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={open ? POPOVER_ID : undefined}
        aria-label={aria}
        title={aria}
        onPointerDown={() => setSup(Boolean(open && popEl()?.matches(':popover-open')))}
        onKeyDown={() => setSup(false)}
        onPointerCancel={() => setSup(false)}
        onClick={onClick}
      >
        <SvgIcon d="M4 6h16M4 12h16M4 18h16M8 3v6M16 9v6M9 15v6" size={13} />
        <span class="question-model-name flex-[0_1_auto] truncate font-medium">{text}</span>
        <SvgIcon d="m10 6 6 6-6 6" size={12} cls={chevCls} />
      </button>
      {open && btn && <QuestionModelPopover app={app} anchor={btn} />}
    </>
  );
}

export function questionModelButton(app: ReaderPort) {
  const button = el('span', 'contents question-model-slot');
  const destroy = mountIsland(button, <QuestionModelPicker app={app} />);
  return { button, refresh: () => void (revSig.value += 1), destroy };
}
