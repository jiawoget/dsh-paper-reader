import { errorFromEnvelope, getErrorCode, type ErrorCode } from '../shared/errors.js';
import {
  captureArtifactKind,
  type CaptureArtifactKind,
  type CaptureReceipt,
  type OpenDocument,
  type Operations
} from '../shared/types.js';

const allowedHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
const defaultOrigin = 'http://127.0.0.1:29812';

export function extChinese(): boolean {
  return typeof navigator !== 'undefined' && /^zh(?:-|$)/i.test(navigator.language || '');
}

export function extLabel(english: string, chinese: string): string {
  return extChinese() ? chinese : english;
}

export function localOrigin(value: string = defaultOrigin): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(
      extLabel(
        'Enter the full address of your local DSH, such as ' + defaultOrigin,
        '请输入本机 DSH 的完整地址，例如 ' + defaultOrigin
      )
    );
  }
  if (
    !allowedHosts.has(url.hostname) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      extLabel(
        'Enter an HTTP or HTTPS origin on localhost, 127.0.0.1, or [::1].',
        '请输入 localhost、127.0.0.1 或 [::1] 的 HTTP/HTTPS 地址。'
      )
    );
  }
  return url.origin;
}

export async function getOrigin(): Promise<string> {
  const stored = await chrome.storage.local.get('serviceOrigin');
  return localOrigin(typeof stored.serviceOrigin === 'string' ? stored.serviceOrigin : undefined);
}

export function readerAddress(
  origin: string,
  doc: string,
  anchor: string,
  page: number | null = 1
): string {
  const url = new URL('/api/paper-reader/app/index.html', localOrigin(origin));
  url.searchParams.set('doc', doc);
  if (page !== null) {
    url.searchParams.set('page', String(page));
  }
  if (anchor) {
    url.searchParams.set('anchor', anchor);
  }
  return url.href;
}

export const extensionActions = [
  'ai',
  'ai.models',
  'ai.selectModel',
  'history.add',
  'web.import',
  'web.open',
  'vocab.save',
  'note.save'
] as const;
export type ExtensionAction = (typeof extensionActions)[number];
export type TabCommand =
  'status' | 'enable' | 'disable' | 'translate' | 'capture' | 'save' | 'receipt';
export interface TabReply {
  enabled: boolean;
  receipt?: CaptureReceipt;
}
const directArxivPath =
  /^\/(?:abs|pdf)\/(?:\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?\/\d{7})(?:v\d+)?(?:\.pdf)?\/?$/i;
export function isDirectPaperUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return false;
  }
  return (
    /\.pdf$/i.test(url.pathname) ||
    (/(?:^|\.)arxiv\.org$/i.test(url.hostname) && directArxivPath.test(url.pathname))
  );
}
type ActionRequest = {
  [K in ExtensionAction]: { type: 'action'; op: K; payload: Operations[K][0] };
}[ExtensionAction];
export type WorkerRequest =
  | ActionRequest
  | { type: 'tab'; tabId: number; command: TabCommand; tabUrl?: string }
  | { type: 'reader'; doc: string; anchor: string; page?: number | null }
  | { type: 'receipt'; receipt: CaptureReceipt };
export type Envelope<T> = { ok: true; data: T } | { ok: false; error: string; code?: ErrorCode };

export async function askWorker<T>(message: WorkerRequest): Promise<T> {
  const reply: Envelope<T> | undefined = await chrome.runtime.sendMessage(message);
  if (!reply) {
    throw new Error(
      extLabel(
        'The extension did not respond. Reopen its menu and try again.',
        '扩展没有响应，请重新打开扩展菜单重试。'
      )
    );
  }
  if (!reply.ok) {
    throw errorFromEnvelope(0, reply.error, reply);
  }
  return reply.data;
}

export function action<K extends ExtensionAction>(
  op: K,
  payload: Operations[K][0]
): Promise<Operations[K][1]> {
  return askWorker<Operations[K][1]>({ type: 'action', op, payload } as ActionRequest);
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorReply(error: unknown): Envelope<never> {
  const code = getErrorCode(error);
  return { ok: false, error: errorText(error), ...(code ? { code } : {}) };
}

const KIND_TEXT: Record<CaptureArtifactKind, [string, string]> = {
  html: ['HTML', 'HTML'],
  pdf: ['PDF', 'PDF'],
  abstract: ['Abstract', '摘要']
};
const ACTION_TEXT: Record<'open' | 'retry' | 'saving' | 'opening', [string, string]> = {
  open: ['Open', '打开'],
  retry: ['Retry', '重试'],
  saving: ['Saving…', '正在保存…'],
  opening: ['Opening…', '正在打开…']
};
export function buildCaptureReceipt(
  opened: OpenDocument,
  origin: string,
  fallbackTitle: string
): CaptureReceipt {
  const doc = opened.doc;
  const page = opened.page ?? doc.defaultPage ?? 1;
  const anchor = opened.anchor ?? '';
  return {
    status: opened.duplicate ? 'duplicate' : 'saved',
    title: doc.paperTitle || doc.title || fallbackTitle,
    artifactKind: opened.artifactKind ?? captureArtifactKind(doc),
    docId: doc.id,
    page,
    anchor,
    openUrl: readerAddress(origin, doc.id, anchor, page)
  };
}
export const buildErrorReceipt = (
  error: unknown,
  title: string,
  artifactKind: CaptureArtifactKind = 'html'
): CaptureReceipt => {
  const code = getErrorCode(error);
  return {
    status: 'retryable_error',
    title,
    artifactKind,
    error: errorText(error),
    ...(code ? { code } : {})
  };
};
export const artifactKindLabel = (
  kind: CaptureArtifactKind,
  pick: (en: string, zh: string) => string = extLabel
): string => pick(...KIND_TEXT[kind]);
export const receiptActionLabel = (
  receipt: CaptureReceipt,
  pick: (en: string, zh: string) => string = extLabel,
  busy?: boolean | 'saving' | 'opening'
): string => {
  if (busy === 'saving' || busy === 'opening') {
    return pick(...ACTION_TEXT[busy]);
  }
  if (receipt.status === 'retryable_error') {
    return pick(...ACTION_TEXT[busy ? 'saving' : 'retry']);
  }
  return pick(...ACTION_TEXT[busy ? 'opening' : 'open']);
};
export const receiptStatusLabel = (
  receipt: CaptureReceipt,
  pick: (en: string, zh: string) => string = extLabel
): string => {
  if (receipt.status === 'saved') {
    return pick('Saved', '已保存');
  }
  if (receipt.status === 'duplicate') {
    return pick('Already in library', '文库中已有');
  }
  if (receipt.code === 'PROVIDER_UNREACHABLE') {
    return pick('Save failed — host offline', '保存失败 — 本机服务未连接');
  }
  return pick('Save failed', '保存失败');
};
