import { getErrorCode } from '../shared/errors.js';
import { targetsSimplifiedChinese } from '../shared/languages.js';
import {
  LOCAL_MODEL_INSTALL_COMMAND,
  type LocalTranslationDiagnostic,
  type Settings
} from '../shared/types.js';
import { mountInfoTip } from './ui-kit/Popover.js';
import { copyText, el, readerLabel as label, toast } from './ui.js';

const DEFAULT_MODEL_DIR = '.runtime/mt-weights/opus-mt-en-zh';

interface LocalDiagnosticHandlers {
  onRetry: () => void;
  onSwitchOnline: () => void;
}
let tripped: { key: string; diagnostic: LocalTranslationDiagnostic } | undefined;

const settingsKey = (s: Settings): string =>
  `${s.aiMode}|${s.baseUrl}|${s.model}|${Number(s.hasApiKey)}|${Number(Boolean(s.localTranslationAvailable))}`;
const isLocalDiagnostic = (value: unknown): value is LocalTranslationDiagnostic => {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    (v.kind === 'missing_weights' || v.kind === 'load_failed') &&
    typeof v.modelDir === 'string' &&
    typeof v.installCommand === 'string' &&
    typeof v.detail === 'string'
  );
};

export const syncLocalTranslationSettings = (s: Settings): void => {
  if (tripped && tripped.key !== settingsKey(s)) {
    tripped = undefined;
  }
};
export const clearLocalTranslationFailure = (): void => {
  tripped = undefined;
};

export function activeLocalDiagnostic(
  settings: Settings,
  target: string,
  retryLocal = false
): LocalTranslationDiagnostic | undefined {
  if (!targetsSimplifiedChinese(target)) {
    return undefined;
  }
  if (!retryLocal && tripped && tripped.key === settingsKey(settings)) {
    return tripped.diagnostic;
  }
  if (settings.aiMode !== 'unconfigured') {
    return undefined;
  }
  const serverDiag = settings.localTranslationDiagnostic;
  return retryLocal && serverDiag?.kind === 'load_failed' && settings.localTranslationAvailable
    ? undefined
    : serverDiag;
}

function diagnosticFromError(
  error: unknown,
  settings: Settings
): LocalTranslationDiagnostic | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'diagnostic' in error &&
    isLocalDiagnostic(error.diagnostic)
  ) {
    return error.diagnostic;
  }
  const code = getErrorCode(error);
  if (code !== 'LOCAL_TRANSLATION_MISSING_WEIGHTS' && code !== 'LOCAL_TRANSLATION_LOAD_FAILED') {
    return undefined;
  }
  return {
    kind: code === 'LOCAL_TRANSLATION_MISSING_WEIGHTS' ? 'missing_weights' : 'load_failed',
    modelDir: settings.localTranslationDiagnostic?.modelDir || DEFAULT_MODEL_DIR,
    installCommand: LOCAL_MODEL_INSTALL_COMMAND,
    detail: error instanceof Error ? error.message : ''
  };
}

export function recordLocalTranslationError(
  error: unknown,
  settings: Settings,
  target: string
): LocalTranslationDiagnostic | undefined {
  if (!targetsSimplifiedChinese(target)) {
    return undefined;
  }
  const diagnostic = diagnosticFromError(error, settings);
  if (diagnostic) {
    tripped = { key: settingsKey(settings), diagnostic };
  }
  return diagnostic;
}

export const localDiagnosticTitle = (): string =>
  label('Local translation model unavailable', '本地离线翻译模型未就绪');
export const localDiagnosticActions = (
  handlers: LocalDiagnosticHandlers
): { label: string; run: () => void }[] => [
  { label: label('Switch to online LLM', '切换在线模型'), run: handlers.onSwitchOnline },
  { label: label('Retry translation', '重试翻译'), run: handlers.onRetry }
];

export function renderTranslationDiagnostic(
  diag: LocalTranslationDiagnostic,
  handlers: LocalDiagnosticHandlers
): HTMLElement {
  const root = el('div', 'tr-diag');
  root.dataset.diagnosticKind = diag.kind;
  const head = el('div', 'tr-diag-head');
  const dot = el('span', 'tr-diag-dot');
  dot.setAttribute('aria-hidden', 'true');
  const detail =
    diag.kind === 'missing_weights'
      ? label(
          'Offline EN→ZH weights were not found at this path. Install via CLI or switch to an online LLM.',
          '未在该路径找到离线英译中权重。请通过命令行安装，或切换在线模型。'
        )
      : label(
          'The local translation model could not load. Verify the weights and CPU runtime, or switch to an online LLM.',
          '本地翻译模型加载失败。请检查模型权重与本地运行环境，或切换在线模型。'
        );
  head.append(
    dot,
    el('strong', 'tr-diag-title', localDiagnosticTitle()),
    mountInfoTip(detail, label('Model details', '模型详情'))
  );

  const meta = el('dl', 'tr-diag-meta');
  const mkRow = (term: string, field: string, value: string, extra?: HTMLElement) => {
    const row = el('div', 'tr-diag-row');
    const code = el('code', 'tr-diag-code', value);
    const dd = el('dd', extra ? 'tr-diag-cmd' : '');
    code.dataset.field = field;
    dd.append(code, ...(extra ? [extra] : []));
    row.append(el('dt', '', term), dd);
    return row;
  };
  const copyTextLabel = label('Copy command', '复制命令');
  const copyBtn = el('button', 'btn tr-diag-copy', copyTextLabel);
  copyBtn.type = 'button';
  copyBtn.ariaLabel = label('Copy install command', '复制安装命令');
  let copyTimer = 0;
  copyBtn.addEventListener('click', async () => {
    if (!(await copyText(diag.installCommand))) {
      toast(
        label(
          'Clipboard unavailable. Select and copy the command.',
          '剪贴板不可用，请手动选中命令复制。'
        )
      );
      return;
    }
    copyBtn.textContent = label('Copied', '已复制');
    clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      copyBtn.textContent = copyTextLabel;
    }, 2000);
  });
  meta.append(
    mkRow(label('Weights', '模型路径'), 'modelDir', diag.modelDir),
    mkRow(label('Install', '安装命令'), 'installCommand', diag.installCommand, copyBtn)
  );

  const actions = el('div', 'tr-diag-actions');
  for (const [index, item] of localDiagnosticActions(handlers).entries()) {
    const btn = el('button', index === 0 ? 'btn primary' : 'btn', item.label);
    btn.type = 'button';
    btn.addEventListener('click', item.run);
    actions.append(btn);
  }
  root.append(head, meta, actions);
  return root;
}
