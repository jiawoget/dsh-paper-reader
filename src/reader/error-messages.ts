import { AppError, getErrorCode, type ErrorCode } from '../shared/errors.js';
import type { ZoteroStatus } from '../shared/types.js';

type ZhErrorMapper = string | ((error: AppError) => string);

const isZh = (): boolean => /^zh(?:-|$)/i.test(navigator.language);
const pick = (english: string, chinese: string): string => (isZh() ? chinese : english);

const ZH_ERROR_BY_CODE: Partial<Record<ErrorCode, ZhErrorMapper>> = {
  LLM_NOT_CONFIGURED: '请先连接 AI 模型。',
  LLM_AUTH_FAILED: '模型服务拒绝访问，请检查 API 密钥与权限。',
  LLM_RATE_LIMITED: '模型服务请求过于频繁，请稍后重试。',
  LLM_TIMEOUT: '模型响应超时，请稍后重试。',
  LOCAL_TRANSLATION_MISSING_WEIGHTS: '未找到本地离线翻译模型权重，请安装或切换在线模型。',
  LOCAL_TRANSLATION_LOAD_FAILED: '本地翻译模型加载失败，请检查权重或切换在线模型。',
  TRANSLATION_INCOMPLETE: '本页译文未覆盖全部段落，请点击重试继续。',
  TRANSLATION_QUALITY_FAILED: '译文质量校验未通过，请重试本页翻译。',
  OUTLINE_INVALID: '模型未能生成可定位到原文的目录。请重试。',
  ZOTERO_DESKTOP_OFFLINE: '请在这台电脑上打开 Zotero，再重新测试连接。',
  ZOTERO_LOCAL_API_DISABLED:
    '请在 Zotero 的「设置 → 高级」中启用本机 API 并允许其他应用通信，再重试。',
  ZOTERO_NOT_CONFIGURED: '请在连接设置中填写 Zotero 资料库 ID，或切换为本机 Zotero。',
  ZOTERO_AUTH_REQUIRED: '此资料库需要具有读取权限的 Zotero API 密钥。请在连接设置中填写。',
  ZOTERO_WRITE_FORBIDDEN: '请在连接设置中填写具有写入权限的 Zotero API 密钥以保存条目。',
  ZOTERO_AUTH_DECLINED: 'Zotero 拒绝了本次修改。准备好授权后再点击保存。',
  ZOTERO_AUTH_FAILED: 'Zotero 认证失败，请检查连接设置中的 API 密钥。',
  ZOTERO_CONFLICT: '当前打开的 Zotero 资料库已切换。请测试连接后重新查找条目。',
  OBSIDIAN_NOT_CONFIGURED: '请先在连接设置中配置 Obsidian 笔记库路径。',
  OBSIDIAN_PATH_INVALID: 'Obsidian 笔记库路径无效，请检查连接设置。',
  RESOURCE_INVALID_URL: '请输入有效的 http 或 https 网页地址。',
  RESOURCE_TARGET_REQUIRED: '请输入链接或选择一个本地文档。',
  RESOURCE_FORBIDDEN_ORIGIN: '这个地址需要从浏览器打开。请在原网页上使用阅读器扩展。',
  RESOURCE_HTTP_ERROR: error => {
    const http = typeof error.data?.httpStatus === 'number' ? error.data.httpStatus : undefined;
    return http
      ? `网站返回 HTTP ${http}。可以打开原网页，再用浏览器扩展阅读。`
      : '网站返回错误状态。可以打开原网页，再用浏览器扩展阅读。';
  },
  RESOURCE_UNREACHABLE: '未能读取正文。请打开原网页，再用浏览器扩展阅读。',
  RESOURCE_UNREADABLE: '未能读取正文。请打开原网页，再用浏览器扩展阅读。',
  RESOURCE_TOO_LARGE: '这篇文章超过了阅读器可以打开的大小。',
  PDF_INVALID: '请选择有效的 PDF 文件（不超过 80 MB）。',
  DOC_NOT_FOUND: '未找到该文档。',
  DOC_PROTECTED: '内置示例论文不支持此操作。',
  DOC_ALREADY_IN_LIBRARY: '该文档已在你的资料库中。',
  REQUEST_ABORTED: '请求已取消。',
  PROVIDER_TIMEOUT: '外部服务响应超时，请稍后重试。',
  PROVIDER_UNREACHABLE: '无法连接到外部服务，请稍后重试。'
};

const ZH_INPUT_ERRORS: Record<string, string> = {
  'Enter a target language.': '请输入翻译目标语言。',
  'Target language must be a non-empty string.': '请输入有效的翻译目标语言。',
  'Target language must be at most 64 characters.': '翻译目标语言最多 64 个字符。',
  'Target language contains invalid control characters.': '翻译目标语言包含无效控制字符。',
  'Glossary contains invalid control characters.': '术语表包含无效控制字符。',
  'Custom prompts contain invalid control characters.': '自定义提示词包含无效控制字符。',
  'Enter a valid 4-digit year.': '请输入有效的 4 位年份。',
  'Enter a valid DOI.': '请输入有效的 DOI。',
  'Only abstract-only records can attach a PDF.': '仅「仅摘要」文献支持附加 PDF。',
  'Import at most 500 references at once.': '单次最多导入 500 条文献引文。'
};

const ZOTERO_CONNECTED_ZH: Record<string, string> = {
  'Desktop library connected · filing authorized': '已连接本机 Zotero · 已授权写入',
  'Desktop library connected · confirm changes in Zotero':
    '已连接本机 Zotero · 写入时需在 Zotero 确认',
  'Desktop library connected · read and link items': '已连接本机 Zotero · 仅读取与关联',
  'Public web library connected · read and link items': '已连接公开网页资料库 · 仅读取与关联',
  'Web library connected · read and write': '已连接网页资料库 · 可读取和写入',
  'Web library connected · read only': '已连接网页资料库 · 仅只读',
  'Web library connected · filing permission checked on save':
    '已连接网页资料库 · 保存时校验写入权限',
  'Could not connect to Zotero.': '无法连接 Zotero。'
};

const ZOTERO_BROWSE_PROBLEM: Partial<Record<ErrorCode, readonly [string, string]>> = {
  ZOTERO_DESKTOP_OFFLINE: [
    'Open Zotero on this computer, then reconnect.',
    '请在这台电脑上打开 Zotero 后重新连接。'
  ],
  ZOTERO_LOCAL_API_DISABLED: [
    'In Zotero Settings → Advanced, allow other applications to communicate with Zotero, then reconnect.',
    '请在 Zotero 的「设置 → 高级」中允许其他应用与 Zotero 通信后重新连接。'
  ],
  ZOTERO_AUTH_REQUIRED: [
    'This library needs a Zotero key with read access. Add it in Connection settings.',
    '此资料库需要读取权限。请在「连接设置」中填写 Zotero 密钥。'
  ],
  ZOTERO_CONFLICT: [
    'The Zotero library has changed. Refresh to browse it.',
    'Zotero 资料库已切换。请刷新后重新选择文献。'
  ]
};

const ZOTERO_CONNECTION_CODES: ReadonlySet<ErrorCode> = new Set([
  'ZOTERO_DESKTOP_OFFLINE',
  'ZOTERO_LOCAL_API_DISABLED',
  'ZOTERO_NOT_CONFIGURED',
  'ZOTERO_AUTH_REQUIRED',
  'ZOTERO_AUTH_FAILED',
  'PROVIDER_TIMEOUT',
  'PROVIDER_UNREACHABLE'
]);

function zhForCode(code: ErrorCode, error?: unknown): string | undefined {
  const entry = ZH_ERROR_BY_CODE[code];
  return typeof entry === 'function'
    ? entry(error instanceof AppError ? error : new AppError(0, '', { code }))
    : entry;
}

export function message(error: unknown): string {
  if (!(error instanceof Error)) {
    return pick('The request failed.', '请求失败。');
  }
  if (!isZh()) {
    return error.message;
  }
  const code = getErrorCode(error);
  const mapped = code && zhForCode(code, error);
  if (mapped) {
    return mapped;
  }
  if (error.name === 'AbortError') {
    return '请求已取消。';
  }
  if (
    error instanceof TypeError &&
    /^(?:Failed to fetch|Load failed|NetworkError)/i.test(error.message)
  ) {
    return '网络连接失败，请检查服务是否运行。';
  }
  return Object.hasOwn(ZH_INPUT_ERRORS, error.message)
    ? ZH_INPUT_ERRORS[error.message]
    : error.message;
}

export function zoteroStatusText(status: Pick<ZoteroStatus, 'detail' | 'code'>): string {
  const zh =
    (status.code && zhForCode(status.code)) ||
    (Object.hasOwn(ZOTERO_CONNECTED_ZH, status.detail) ? ZOTERO_CONNECTED_ZH[status.detail] : '');
  return zh ? pick(status.detail, zh) : status.detail;
}

export function zoteroBrowseProblem(error: unknown): string {
  const code = getErrorCode(error);
  const copy = code && ZOTERO_BROWSE_PROBLEM[code];
  if (copy) {
    return pick(copy[0], copy[1]);
  }
  if (
    typeof error === 'object' &&
    error !== null &&
    'detail' in error &&
    typeof error.detail === 'string'
  ) {
    return zoteroStatusText(error as Pick<ZoteroStatus, 'detail' | 'code'>);
  }
  return message(error);
}

export function isZoteroConnectionError(error: unknown): boolean {
  const code = getErrorCode(error);
  return code !== undefined && ZOTERO_CONNECTION_CODES.has(code);
}
