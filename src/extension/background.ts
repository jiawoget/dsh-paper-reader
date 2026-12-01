import {
  buildCaptureReceipt,
  buildErrorReceipt,
  errorReply,
  errorText,
  extensionActions,
  getOrigin,
  isDirectPaperUrl,
  readerAddress,
  receiptStatusLabel,
  type Envelope,
  type ExtensionAction,
  type TabCommand,
  type TabReply,
  type WorkerRequest
} from './protocol.js';
import { errorFromEnvelope, type ErrorCode } from '../shared/errors.js';
import type { CaptureReceipt, OpenDocument } from '../shared/types.js';

const badgeTimers = new Map<number, ReturnType<typeof setTimeout>>();
const badgeSeq = new Map<number, number>();
const tabReceipts = new Map<number, CaptureReceipt>();
const nextBadgeSeq = (tabId: number): number => {
  const seq = (badgeSeq.get(tabId) ?? 0) + 1;
  badgeSeq.set(tabId, seq);
  return seq;
};
const clearBadgeTimer = (tabId: number): void => {
  const prior = badgeTimers.get(tabId);
  if (prior !== undefined) {
    clearTimeout(prior);
    badgeTimers.delete(tabId);
  }
};
async function resetBadge(tabId: number): Promise<void> {
  const seq = nextBadgeSeq(tabId);
  clearBadgeTimer(tabId);
  await chrome.action?.setBadgeText?.({ tabId, text: '' }).catch(() => {});
  if (badgeSeq.get(tabId) === seq) {
    await chrome.action?.setTitle?.({ tabId, title: 'DSH Paper Reader' }).catch(() => {});
  }
}
async function applyReceiptBadge(tabId: number, receipt: CaptureReceipt): Promise<void> {
  const seq = nextBadgeSeq(tabId);
  const failed = receipt.status === 'retryable_error';
  tabReceipts.set(tabId, receipt);
  clearBadgeTimer(tabId);
  await chrome.action
    ?.setBadgeBackgroundColor?.({
      tabId,
      color: failed ? '#9c2b2b' : receipt.status === 'duplicate' ? '#0066cc' : '#1f7a4c'
    })
    .catch(() => {});
  if (badgeSeq.get(tabId) !== seq) {
    return;
  }
  await chrome.action?.setBadgeText?.({ tabId, text: failed ? '!' : '✓' }).catch(() => {});
  if (badgeSeq.get(tabId) !== seq) {
    return;
  }
  await chrome.action
    ?.setTitle?.({
      tabId,
      title: (failed && receipt.error) || receiptStatusLabel(receipt, bgLabel)
    })
    .catch(() => {});
  if (!failed && badgeSeq.get(tabId) === seq) {
    badgeTimers.set(
      tabId,
      setTimeout(() => {
        badgeTimers.delete(tabId);
        if (badgeSeq.get(tabId) === seq) {
          void resetBadge(tabId);
        }
      }, 3000)
    );
  }
}

const bgChinese = (): boolean =>
  /^zh(?:-|$)/i.test(
    (typeof navigator !== 'undefined' && navigator.language) || chrome.i18n?.getUILanguage?.() || ''
  );
const bgLabel = (english: string, chinese: string): string => (bgChinese() ? chinese : english);

// Chrome serializes this function when it runs in the chosen DSH tab's isolated world.
// Keep the request destination and request shape inside the function.
async function postToReader(
  origin: string,
  op: string,
  payload: unknown,
  fromTab: boolean,
  chinese: boolean
): Promise<Envelope<unknown>> {
  const t = (en: string, zh: string) => (chinese ? zh : en);
  if (fromTab && location.origin !== origin) {
    return {
      ok: false,
      error: t(
        'The DSH tab navigated away. Reopen your local DSH and try again.',
        'DSH 标签页已跳转，请重新打开本机 DSH 后重试。'
      )
    };
  }
  try {
    const response = await fetch(origin + '/api/paper-reader/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: fromTab ? 'same-origin' : 'include',
      redirect: 'error',
      body: JSON.stringify({ op, payload })
    });
    const json = response.headers.get('content-type')?.includes('json');
    const data: unknown = json ? await response.json() : null;
    const reason = data && typeof data === 'object' && 'error' in data ? data.error : null;
    const code =
      data && typeof data === 'object' && 'code' in data && typeof data.code === 'string'
        ? (data.code as ErrorCode)
        : undefined;
    if (response.status === 401 || response.status === 403) {
      // An authenticated reader can relay a provider credential failure as 403.
      if (
        op === 'ai' &&
        typeof reason === 'string' &&
        (code === 'LLM_AUTH_FAILED' || /\b(?:API key|model service)\b/i.test(reason))
      ) {
        return { ok: false, error: reason, ...(code ? { code } : {}) };
      }
      return {
        ok: false,
        error: t(
          'Choose Open DSH in the extension menu, sign in, and try again.',
          '请在扩展菜单中点击「打开 DSH」，登录后重试。'
        )
      };
    }
    if (!json) {
      return {
        ok: false,
        error: t(
          'DSH did not return reader data. Check the local address, sign-in status, and reader patch.',
          'DSH 未返回阅读器数据。请检查本机地址、登录状态与插件配置。'
        )
      };
    }
    if (!response.ok || reason) {
      return {
        ok: false,
        error:
          typeof reason === 'string'
            ? reason
            : t(
                'DSH request failed (HTTP ' + response.status + ').',
                'DSH 请求失败（HTTP ' + response.status + '）。'
              ),
        ...(code ? { code } : {})
      };
    }
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      error: t(
        'Could not reach your local DSH. Start the service and check the address in Connection settings.',
        '无法连接本机 DSH。请启动服务并在连接设置中检查地址。'
      )
    };
  }
}

async function serviceAction(op: ExtensionAction, payload: unknown): Promise<unknown> {
  if (!extensionActions.includes(op)) {
    throw new Error(
      bgLabel('This operation is unavailable in the extension.', '扩展中不支持此操作。')
    );
  }
  const origin = await getOrigin();
  const chinese = bgChinese();
  const url = new URL(origin);
  const tabs = await chrome.tabs.query({ url: url.protocol + '//' + url.hostname + '/*' });
  const localTab = tabs.find(
    tab => tab.id !== undefined && tab.url && new URL(tab.url).origin === origin && !tab.discarded
  );
  let reply: Envelope<unknown> | null;
  if (localTab?.id !== undefined) {
    const result = await chrome.scripting
      .executeScript({
        target: { tabId: localTab.id },
        world: 'ISOLATED',
        func: postToReader,
        args: [origin, op, payload, true, chinese]
      })
      .catch(() => null);
    reply = result?.[0]?.result || null;
  } else {
    reply = await postToReader(origin, op, payload, false, chinese);
  }
  if (!reply) {
    throw new Error(
      bgLabel(
        'The local DSH tab was closed. Reopen it and try again.',
        '本机 DSH 标签页已关闭，请重新打开后重试。'
      )
    );
  }
  if (!reply.ok) {
    throw errorFromEnvelope(0, reply.error, reply);
  }
  return reply.data;
}

async function commandTab(
  tabId: number,
  command: TabCommand,
  frameId = 0,
  tabUrl?: string
): Promise<TabReply> {
  const message = { channel: 'paper-reader-page', command };
  if (command === 'status') {
    const receipt = tabReceipts.get(tabId);
    try {
      const reply: Envelope<TabReply> = await chrome.tabs.sendMessage(tabId, message, { frameId });
      if (reply?.ok) {
        return { ...reply.data, ...(receipt ? { receipt } : {}) };
      }
    } catch {}
    return { enabled: false, ...(receipt ? { receipt } : {}) };
  }
  if (command === 'capture' || command === 'save') {
    const tabInfo = await chrome.tabs.get?.(tabId).catch(() => undefined);
    const url = tabUrl ?? tabInfo?.url;
    if (isDirectPaperUrl(url)) {
      if (command === 'capture') {
        const opened = (await serviceAction('web.open', { url })) as OpenDocument;
        if (!opened?.doc?.id) {
          throw new Error(bgLabel('Could not import this document.', '无法导入该文档。'));
        }
        await chrome.tabs.create({
          url: readerAddress(
            await getOrigin(),
            opened.doc.id,
            opened.anchor || '',
            opened.page ?? null
          )
        });
        await resetBadge(tabId);
        return { enabled: false };
      }
      const fallbackTitle =
        (tabInfo?.title || '').trim() ||
        new URL(url!).pathname.split('/').filter(Boolean).pop() ||
        url!;
      let receipt: CaptureReceipt;
      try {
        const opened = (await serviceAction('web.open', { url, dedupe: true })) as OpenDocument;
        if (!opened?.doc?.id) {
          throw new Error(bgLabel('Could not import this document.', '无法导入该文档。'));
        }
        receipt = buildCaptureReceipt(opened, await getOrigin(), fallbackTitle);
      } catch (error) {
        receipt = buildErrorReceipt(
          error,
          fallbackTitle,
          /\.pdf(?:$|[?#])/i.test(url!) ? 'pdf' : 'html'
        );
      }
      await applyReceiptBadge(tabId, receipt);
      await chrome.scripting
        .executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content.js'] })
        .then(() =>
          chrome.tabs.sendMessage(
            tabId,
            { channel: 'paper-reader-page', command: 'receipt', receipt },
            { frameId }
          )
        )
        .catch(() => {});
      return { enabled: false, receipt };
    }
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['content.js']
    });
  } catch {
    throw new Error(
      bgLabel(
        'Open the extension on a regular webpage. Browser settings, extension stores, and restricted frames cannot be read.',
        '请在普通网页上打开扩展。浏览器设置页、扩展商店和受限页面无法读取。'
      )
    );
  }
  const reply: Envelope<TabReply> = await chrome.tabs.sendMessage(tabId, message, { frameId });
  if (!reply?.ok) {
    throw errorFromEnvelope(
      0,
      reply?.error ||
        bgLabel(
          'The webpage did not respond. Refresh it and try again.',
          '当前网页没有响应，请刷新后重试。'
        ),
      reply
    );
  }
  if (command === 'save' && reply.data.receipt) {
    await applyReceiptBadge(tabId, reply.data.receipt);
  } else {
    await resetBadge(tabId);
  }
  return reply.data;
}

async function handle(
  request: WorkerRequest,
  sender: chrome.runtime.MessageSender
): Promise<unknown> {
  if (sender.id !== chrome.runtime.id) {
    throw new Error(bgLabel('Unknown request source.', '未知请求来源。'));
  }
  switch (request.type) {
    case 'tab':
      if (!sender.url?.startsWith(chrome.runtime.getURL('popup.html'))) {
        throw new Error(
          bgLabel(
            'Use the extension menu to act on the current tab.',
            '请通过扩展菜单操作当前标签页。'
          )
        );
      }
      return commandTab(request.tabId, request.command, 0, request.tabUrl);
    case 'action':
      return serviceAction(request.op, request.payload);
    case 'receipt':
      if (sender.tab?.id !== undefined) {
        await applyReceiptBadge(sender.tab.id, request.receipt);
      }
      return {};
    case 'reader':
      if (
        !request.doc ||
        (request.anchor && !/^p-[1-9]\d*$/.test(request.anchor)) ||
        (request.page != null && (!Number.isSafeInteger(request.page) || request.page < 1))
      ) {
        throw new Error(
          bgLabel('The excerpt is missing its article location.', '摘录缺少原文位置。')
        );
      }
      await chrome.tabs.create({
        url: readerAddress(await getOrigin(), request.doc, request.anchor, request.page)
      });
      return {};
    default:
      throw new Error(bgLabel('Unknown extension command.', '未知扩展指令。'));
  }
}

chrome.tabs.onRemoved?.addListener(tabId => {
  badgeSeq.delete(tabId);
  clearBadgeTimer(tabId);
  tabReceipts.delete(tabId);
});
chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    nextBadgeSeq(tabId);
    clearBadgeTimer(tabId);
    tabReceipts.delete(tabId);
  }
});

chrome.runtime.onMessage.addListener(
  (request: WorkerRequest, sender, respond: (value: Envelope<unknown>) => void) => {
    void handle(request, sender).then(
      data => respond({ ok: true, data }),
      err => respond(errorReply(err))
    );
    return true;
  }
);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    const documentUrlPatterns = ['http://*/*', 'https://*/*'];
    const chinese = bgChinese();
    chrome.contextMenus.create({
      id: 'translate-selection',
      title: chinese ? '用 DSH 翻译选区' : 'Translate selection with DSH',
      contexts: ['selection'],
      documentUrlPatterns
    });
    chrome.contextMenus.create({
      id: 'read-this-page',
      title: chinese ? '在阅读器中打开' : 'Open in Paper Reader',
      contexts: ['page', 'selection'],
      documentUrlPatterns
    });
    chrome.contextMenus.create({
      id: 'save-this-page',
      title: chinese ? '静默保存到文库' : 'Save silently to library',
      contexts: ['page', 'selection'],
      documentUrlPatterns
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id === undefined) {
    return;
  }
  const tabId = tab.id;
  const command =
    info.menuItemId === 'translate-selection'
      ? 'translate'
      : info.menuItemId === 'save-this-page'
        ? 'save'
        : 'capture';
  void commandTab(tabId, command, info.frameId ?? 0, tab.url ?? info.pageUrl).catch(async error => {
    clearBadgeTimer(tabId);
    await chrome.action.setBadgeText({ tabId, text: '!' });
    await chrome.action.setTitle({ tabId, title: errorText(error) });
  });
});
