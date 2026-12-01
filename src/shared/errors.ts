export const ERROR_CODES = {
  LLM_NOT_CONFIGURED: 'LLM_NOT_CONFIGURED',
  LLM_AUTH_FAILED: 'LLM_AUTH_FAILED',
  LLM_RATE_LIMITED: 'LLM_RATE_LIMITED',
  LLM_TIMEOUT: 'LLM_TIMEOUT',
  LOCAL_TRANSLATION_MISSING_WEIGHTS: 'LOCAL_TRANSLATION_MISSING_WEIGHTS',
  LOCAL_TRANSLATION_LOAD_FAILED: 'LOCAL_TRANSLATION_LOAD_FAILED',
  TRANSLATION_INCOMPLETE: 'TRANSLATION_INCOMPLETE',
  TRANSLATION_QUALITY_FAILED: 'TRANSLATION_QUALITY_FAILED',
  OUTLINE_INVALID: 'OUTLINE_INVALID',
  ZOTERO_DESKTOP_OFFLINE: 'ZOTERO_DESKTOP_OFFLINE',
  ZOTERO_LOCAL_API_DISABLED: 'ZOTERO_LOCAL_API_DISABLED',
  ZOTERO_NOT_CONFIGURED: 'ZOTERO_NOT_CONFIGURED',
  ZOTERO_AUTH_REQUIRED: 'ZOTERO_AUTH_REQUIRED',
  ZOTERO_WRITE_FORBIDDEN: 'ZOTERO_WRITE_FORBIDDEN',
  ZOTERO_AUTH_DECLINED: 'ZOTERO_AUTH_DECLINED',
  ZOTERO_AUTH_FAILED: 'ZOTERO_AUTH_FAILED',
  ZOTERO_CONFLICT: 'ZOTERO_CONFLICT',
  OBSIDIAN_NOT_CONFIGURED: 'OBSIDIAN_NOT_CONFIGURED',
  OBSIDIAN_PATH_INVALID: 'OBSIDIAN_PATH_INVALID',
  RESOURCE_INVALID_URL: 'RESOURCE_INVALID_URL',
  RESOURCE_TARGET_REQUIRED: 'RESOURCE_TARGET_REQUIRED',
  RESOURCE_FORBIDDEN_ORIGIN: 'RESOURCE_FORBIDDEN_ORIGIN',
  RESOURCE_HTTP_ERROR: 'RESOURCE_HTTP_ERROR',
  RESOURCE_UNREACHABLE: 'RESOURCE_UNREACHABLE',
  RESOURCE_UNREADABLE: 'RESOURCE_UNREADABLE',
  RESOURCE_TOO_LARGE: 'RESOURCE_TOO_LARGE',
  PDF_INVALID: 'PDF_INVALID',
  DOC_NOT_FOUND: 'DOC_NOT_FOUND',
  DOC_PROTECTED: 'DOC_PROTECTED',
  DOC_ALREADY_IN_LIBRARY: 'DOC_ALREADY_IN_LIBRARY',
  INVALID_INPUT: 'INVALID_INPUT',
  REQUEST_ABORTED: 'REQUEST_ABORTED',
  PROVIDER_TIMEOUT: 'PROVIDER_TIMEOUT',
  PROVIDER_UNREACHABLE: 'PROVIDER_UNREACHABLE'
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_CODES, value);
}

export function getErrorCode(err: unknown): ErrorCode | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return undefined;
  }
  const code = (err as { code?: unknown }).code;
  return isErrorCode(code) ? code : undefined;
}

export type AppErrorData = Record<string, string | number | boolean>;

export interface AppErrorOptions {
  code?: ErrorCode;
  diagnostic?: unknown;
  data?: AppErrorData;
}

export class AppError extends Error {
  readonly status: number;
  readonly code?: ErrorCode;
  readonly diagnostic?: unknown;
  readonly data?: AppErrorData;

  constructor(status: number, message: string, options?: AppErrorOptions) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = options?.code;
    this.diagnostic = options?.diagnostic;
    this.data = options?.data;
  }
}

function readPrimitiveData(raw: unknown): AppErrorData | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const out: AppErrorData = {};
  let hasEntry = false;
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
      hasEntry = true;
    }
  }
  return hasEntry ? out : undefined;
}

export function errorFromEnvelope(status: number, message: string, payload?: unknown): AppError {
  const obj =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>)
      : undefined;
  const code = obj && isErrorCode(obj.code) ? obj.code : undefined;
  const diagnostic = obj && 'diagnostic' in obj ? obj.diagnostic : undefined;
  const data = obj ? readPrimitiveData(obj.data) : undefined;
  return new AppError(status, message, {
    ...(code ? { code } : {}),
    ...(diagnostic !== undefined ? { diagnostic } : {}),
    ...(data ? { data } : {})
  });
}
