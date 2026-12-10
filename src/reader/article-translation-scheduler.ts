import { getErrorCode } from '../shared/errors.js';
import { targetsSimplifiedChinese } from '../shared/languages.js';
import type {
  DocumentInfo,
  PageView,
  ReaderBlock,
  Settings,
  TranslationEngine
} from '../shared/types.js';
import { preservesArticleSource } from './article-content.js';
import { api, readerLabel } from './ui.js';

export interface BlockPosition {
  id: string;
  top: number;
  bottom: number;
}
export type BarState = 'hidden' | 'prompt' | 'running' | 'stopped' | 'unavailable' | 'error';
export interface BarSnapshot {
  state: BarState;
  text: string;
  done: number;
  total: number;
  visibleMissing: number;
  autoOnScroll: boolean;
}
export interface ArticleTranslationHost {
  doc: () => DocumentInfo;
  page: () => number;
  view: () => PageView | undefined;
  isPdf: () => boolean;
  isBilingual: () => boolean;
  settings: () => Settings;
  targetLanguage: () => string;
  targetLanguageLabel: () => string;
  onApplied: (
    docId: string,
    page: number,
    translations: Record<string, string>,
    meta?: { engine?: TranslationEngine; cachedPages?: number }
  ) => void;
  openSettings: () => void;
  refreshSettings?: () => Promise<void>;
  translatePage?: (
    req: {
      docId: string;
      page: number;
      targetLanguage: string;
      blocks: { id: string; text: string }[];
      force?: boolean;
    },
    signal: AbortSignal
  ) => Promise<Record<string, string>>;
  measureViewport?: () => { top: number; bottom: number; positions: Map<string, BlockPosition> };
  scheduleFrame?: (fn: () => void) => number;
  cancelFrame?: (id: number) => void;
  onStateChange?: (snapshot: BarSnapshot) => void;
}
export interface TranslationCtx {
  doc: DocumentInfo;
  page: number;
  settings: Settings;
  target: string;
  view: PageView;
  key: string;
}
export interface RunPlan extends TranslationCtx {
  mode: 'all' | 'viewport';
  force: boolean;
  anchorId?: string;
  all: ReaderBlock[];
  completed: Set<string>;
  firstBatch?: ReaderBlock[];
}
export interface ActiveRun {
  key: string;
  ctrl: AbortController;
  paused: boolean;
  reprioritizing: boolean;
  cleanup: () => void;
}

export const AUTO_TRANSLATE_MAX_BLOCKS = 24;
export const AUTO_TRANSLATE_MAX_CHARS = 8000;
export const VIEWPORT_BUFFER_PX = 160;
export const VIEWPORT_BURST_MAX_BLOCKS = 12;
export const VIEWPORT_BURST_MAX_CHARS = 3500;

export const canTranslateDocument = (s: Settings, target: string): boolean =>
  s.aiMode !== 'unconfigured' ||
  Boolean(
    s.localTranslationAvailable && !s.localTranslationDiagnostic && targetsSimplifiedChinese(target)
  );
export const translationBatchBudget = (done: number) =>
  done === 0 ? { maxBlocks: 4, maxChars: 1100 } : { maxBlocks: 8, maxChars: 1800 };

export function isLongTranslationScope(
  blocks: readonly ReaderBlock[],
  maxBlocks = AUTO_TRANSLATE_MAX_BLOCKS,
  maxChars = AUTO_TRANSLATE_MAX_CHARS
): boolean {
  let count = 0;
  let chars = 0;
  for (const b of blocks) {
    const len = b.text.trim().length;
    if (len && (++count > maxBlocks || (chars += len) > maxChars)) {
      return true;
    }
  }
  return false;
}

export const isBlockInWindow = (
  pos: BlockPosition | undefined,
  winTop: number,
  winBottom: number
): boolean => Boolean(pos && pos.bottom > pos.top && pos.bottom > winTop && pos.top < winBottom);

function viewportDistance(pos: BlockPosition | undefined, vp: { top: number; bottom: number }) {
  if (!pos || pos.bottom <= pos.top) {
    return Number.POSITIVE_INFINITY;
  }
  if (pos.bottom > vp.top && pos.top < vp.bottom) {
    return 0;
  }
  return pos.top >= vp.bottom ? pos.top - vp.bottom : (vp.top - pos.bottom) * 1.15;
}

interface BatchOpts {
  force?: boolean;
  translated?: ReadonlySet<string>;
  maxBlocks?: number;
  maxChars?: number;
}

export function selectTranslationBatch(
  blocks: readonly ReaderBlock[],
  positions: ReadonlyMap<string, BlockPosition>,
  vp: { top: number; bottom: number },
  opts?: BatchOpts
): ReaderBlock[] {
  const maxBlocks = opts?.maxBlocks ?? 8;
  const maxChars = opts?.maxChars ?? 1800;
  const items: { block: ReaderBlock; index: number; distance: number }[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (
      block.text.trim() &&
      !opts?.translated?.has(block.id) &&
      (opts?.force || !block.translation)
    ) {
      items.push({ block, index, distance: viewportDistance(positions.get(block.id), vp) });
    }
  }
  items.sort((a, b) => a.distance - b.distance || a.index - b.index);
  const batch: ReaderBlock[] = [];
  let chars = 0;
  for (const { block } of items) {
    if (batch.length >= maxBlocks || (batch.length > 0 && chars + block.text.length > maxChars)) {
      break;
    }
    batch.push(block);
    chars += block.text.length;
  }
  return batch;
}

export function selectViewportBatch(
  blocks: readonly ReaderBlock[],
  positions: ReadonlyMap<string, BlockPosition>,
  vp: { top: number; bottom: number },
  opts?: BatchOpts & { bufferPx?: number; anchorId?: string }
): ReaderBlock[] {
  const buf = opts?.bufferPx ?? VIEWPORT_BUFFER_PX;
  const anchor = opts?.anchorId ? blocks.find(b => b.id === opts.anchorId) : undefined;
  const inScope: ReaderBlock[] = anchor ? [anchor] : [];
  const posMap = anchor
    ? new Map(positions).set(anchor.id, {
        id: anchor.id,
        top: vp.top,
        bottom: Math.max(vp.top + 1, vp.bottom)
      })
    : positions;
  for (const b of blocks) {
    if (
      b.id !== opts?.anchorId &&
      isBlockInWindow(positions.get(b.id), vp.top - buf, vp.bottom + buf)
    ) {
      inScope.push(b);
    }
  }
  return inScope.length
    ? selectTranslationBatch(inScope, posMap, vp, {
        force: opts?.force,
        translated: opts?.translated,
        maxBlocks: opts?.maxBlocks ?? VIEWPORT_BURST_MAX_BLOCKS,
        maxChars: opts?.maxChars ?? VIEWPORT_BURST_MAX_CHARS
      })
    : [];
}

export const scheduleNextFrame = (host: ArticleTranslationHost, fn: () => void): number =>
  host.scheduleFrame?.(fn) ??
  (typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(fn)
    : Number(setTimeout(fn, 0)));

export const cancelNextFrame = (host: ArticleTranslationHost, id: number): void =>
  (
    host.cancelFrame ??
    (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame : clearTimeout)
  )(id);

export const translatableBlocks = (doc: DocumentInfo, view: PageView): ReaderBlock[] =>
  view.blocks.filter(
    b => b.text.trim() && !preservesArticleSource(doc.articleLayout?.[b.id], b.text)
  );

export const countTranslated = (
  all: readonly ReaderBlock[],
  force: boolean,
  completed?: ReadonlySet<string>
): number => (force ? (completed?.size ?? 0) : all.filter(b => Boolean(b.translation)).length);

export const pickVisibleBatch = (
  vp: { top: number; bottom: number; positions: Map<string, BlockPosition> },
  all: readonly ReaderBlock[],
  opts?: { force?: boolean; translated?: ReadonlySet<string>; anchorId?: string }
): ReaderBlock[] => selectViewportBatch(all, vp.positions, vp, opts);

export function createTranslationPlan(
  measureVp: () => { top: number; bottom: number; positions: Map<string, BlockPosition> },
  ctx: TranslationCtx,
  mode: 'all' | 'viewport',
  force: boolean,
  doneOpt?: Set<string>,
  anchorId?: string
): { all: ReaderBlock[]; plan?: RunPlan; emptyViewport?: boolean } {
  const all = translatableBlocks(ctx.doc, ctx.view);
  const vpOpts = {
    ...(anchorId ? { anchorId } : {}),
    ...(force ? { force: true, translated: doneOpt } : {})
  };
  const firstBatch = mode === 'viewport' ? pickVisibleBatch(measureVp(), all, vpOpts) : undefined;
  if (mode === 'viewport' && !firstBatch?.length) {
    return { all, emptyViewport: true };
  }
  const completed = doneOpt
    ? new Set(doneOpt)
    : new Set<string>(force ? [] : all.filter(b => b.translation).map(b => b.id));
  return !all.length || completed.size >= all.length
    ? { all }
    : { all, plan: { ...ctx, mode, force, anchorId, all, completed, firstBatch } };
}

async function runStep(
  host: ArticleTranslationHost,
  plan: RunPlan,
  batch: readonly ReaderBlock[],
  run: ActiveRun,
  active: () => boolean,
  setInFlight: (ids: string[]) => void
): Promise<boolean> {
  const ids = batch.map(b => b.id);
  plan.view.setPendingBlocks?.(new Set(ids));
  run.ctrl = new AbortController();
  run.reprioritizing = false;
  setInFlight(ids);
  const req = {
    docId: plan.doc.id,
    page: plan.page,
    targetLanguage: plan.target,
    blocks: batch.map(({ id, text }) => ({ id, text })),
    ...(plan.force ? { force: true } : {})
  };
  let translations: Record<string, string>;
  let meta: { engine?: TranslationEngine; cachedPages?: number } | undefined;
  try {
    if (host.translatePage) {
      translations = await host.translatePage(req, run.ctrl.signal);
    } else {
      const res = await api('translation.page', req, false, run.ctrl.signal);
      translations = res.translations;
      meta = res;
    }
  } catch (error) {
    if (run.reprioritizing && !run.paused && active()) {
      return true;
    }
    throw error;
  } finally {
    setInFlight([]);
  }
  if (!active()) {
    return false;
  }
  const doneIds = batch.filter(b => translations[b.id]?.trim()).map(b => b.id);
  doneIds.forEach(id => plan.completed.add(id));
  plan.view.setTranslations?.(translations, plan.force);
  host.onApplied(plan.doc.id, plan.page, translations, meta);
  return plan.mode !== 'viewport' && doneIds.length > 0;
}

export const createActiveRun = (key: string): ActiveRun => ({
  key,
  ctrl: new AbortController(),
  paused: false,
  reprioritizing: false,
  cleanup: () => {}
});

async function attemptWithRecovery(
  batch: ReaderBlock[],
  attempt: (blocks: ReaderBlock[]) => Promise<boolean>,
  reject: (id: string) => void,
  active: () => boolean,
  signal: AbortSignal
): Promise<boolean> {
  try {
    return await attempt(batch);
  } catch (error) {
    if (getErrorCode(error) !== 'TRANSLATION_QUALITY_FAILED') {
      throw error;
    }
  }
  if (batch.length === 1) {
    reject(batch[0].id);
    return true;
  }
  for (const block of batch) {
    if (!active()) {
      return false;
    }
    signal.throwIfAborted();
    try {
      await attempt([block]);
    } catch (singleError) {
      if (getErrorCode(singleError) !== 'TRANSLATION_QUALITY_FAILED') {
        throw singleError;
      }
      reject(block.id);
    }
  }
  return true;
}

export async function runTranslationLoop(
  host: ArticleTranslationHost,
  plan: RunPlan,
  run: ActiveRun,
  active: () => boolean,
  measureVp: () => { top: number; bottom: number; positions: Map<string, BlockPosition> },
  onBatch: (n: number) => void,
  bindReprioritize: (getInFlight: () => string[]) => () => void
): Promise<void> {
  let inFlight: string[] = [];
  const failed = new Set<string>();
  const reject = (id: string) => {
    failed.add(id);
    plan.view.markTranslationFailed?.(id);
  };
  if (plan.mode === 'all') {
    run.cleanup = bindReprioritize(() => inFlight);
  }
  while (active()) {
    let batch: ReaderBlock[] = [];
    if (plan.firstBatch) {
      batch = plan.firstBatch;
      plan.firstBatch = undefined;
    } else if (plan.mode !== 'viewport') {
      const vp = measureVp();
      batch = selectTranslationBatch(plan.all, vp.positions, vp, {
        ...translationBatchBudget(plan.completed.size),
        force: plan.force,
        translated: new Set([...plan.completed, ...failed])
      });
    }
    if (!batch.length) {
      break;
    }
    onBatch(batch.length);
    const attempt = (blocks: ReaderBlock[]) =>
      runStep(host, plan, blocks, run, active, ids => (inFlight = ids));
    if (!(await attemptWithRecovery(batch, attempt, reject, active, run.ctrl.signal))) {
      break;
    }
  }
  if (failed.size && active() && !run.paused) {
    throw new Error(
      readerLabel(
        'Untranslated passages: ' + [...failed].join(', '),
        '未翻译段落：' + [...failed].join(', ')
      )
    );
  }
}
