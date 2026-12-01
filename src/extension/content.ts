import type { CaptureReceipt } from '../shared/types.js';
import { showCard, WebSource, type WebCardDraft } from './card.js';
import { showReceipt, type ReceiptHandle } from './receipt.js';
import { currentPick, type PickedText } from './web-page.js';
import {
  action,
  askWorker,
  buildCaptureReceipt,
  buildErrorReceipt,
  errorText,
  extLabel as t,
  getOrigin,
  isDirectPaperUrl,
  type Envelope,
  type TabCommand,
  type TabReply
} from './protocol.js';

interface PageWorld extends Window {
  dshPaperReaderReady?: boolean;
}
const world = window as PageWorld;

// Reinjecting after the service worker wakes must not install duplicate listeners.
if (!world.dshPaperReaderReady) {
  world.dshPaperReaderReady = true;
  let enabled = false;
  let card: ReturnType<typeof showCard> | undefined;
  let receiptToast: ReceiptHandle | undefined;
  let receiptSeq = 0;
  let scheduled = 0;
  const drafts = new WeakMap<Node, { pick: PickedText; draft: WebCardDraft }[]>();

  function samePick(a: PickedText, b: PickedText): boolean {
    return (
      a.text === b.text &&
      a.context === b.context &&
      a.range.startContainer === b.range.startContainer &&
      a.range.startOffset === b.range.startOffset &&
      a.range.endContainer === b.range.endContainer &&
      a.range.endOffset === b.range.endOffset
    );
  }

  function dismiss(): void {
    const pick = card?.source.pick;
    if (pick && card) {
      const node = pick.range.startContainer;
      const kept = (drafts.get(node) ?? []).filter(entry => !samePick(entry.pick, pick));
      const draft = card.draft();
      if (draft) {
        kept.push({ pick, draft });
      }
      if (kept.length) {
        drafts.set(node, kept);
      } else {
        drafts.delete(node);
      }
    }
    card?.dispose();
    card = undefined;
  }

  function select(): typeof card {
    const pick = currentPick();
    if (!pick) {
      return;
    }
    const previous = card?.source.pick;
    if (card?.busy || (previous && samePick(previous, pick))) {
      return card;
    }
    dismiss();
    const restored = drafts
      .get(pick.range.startContainer)
      ?.find(entry => samePick(entry.pick, pick));
    card = showCard(pick, dismiss, restored?.draft);
    return card;
  }

  function schedule(): void {
    cancelAnimationFrame(scheduled);
    scheduled = requestAnimationFrame(() => {
      if (enabled) {
        select();
      }
    });
  }

  document.addEventListener(
    'pointerdown',
    event => {
      if (
        event.isTrusted &&
        card &&
        !card.busy &&
        !card.editing &&
        !event.composedPath().includes(card.host)
      ) {
        dismiss();
      }
    },
    true
  );
  document.addEventListener(
    'pointerup',
    event => {
      if (
        enabled &&
        event.isTrusted &&
        event.button === 0 &&
        (!card || !event.composedPath().includes(card.host))
      ) {
        schedule();
      }
    },
    true
  );
  document.addEventListener(
    'keydown',
    event => {
      if (!event.isTrusted || event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === 'Escape') {
        dismiss();
        receiptToast?.dispose();
      }
    },
    true
  );
  document.addEventListener(
    'keyup',
    event => {
      if (!event.isTrusted || event.isComposing || event.keyCode === 229) {
        return;
      }
      if (
        enabled &&
        (!card || !event.composedPath().includes(card.host)) &&
        (event.shiftKey || event.key === 'Shift')
      ) {
        schedule();
      }
    },
    true
  );

  function displayReceipt(next: CaptureReceipt): void {
    if (receiptToast?.host.isConnected) {
      receiptToast.update(next);
      return;
    }
    receiptToast = showReceipt(next, {
      onOpen: async item => {
        if (item.docId) {
          await askWorker({
            type: 'reader',
            doc: item.docId,
            anchor: item.anchor ?? '',
            page: item.page ?? null
          });
        }
      },
      onRetry: async () => {
        await savePage(true);
      },
      onClose: () => {
        receiptToast = undefined;
      }
    });
  }
  async function savePage(notifyWorker: boolean): Promise<CaptureReceipt> {
    const seq = ++receiptSeq;
    const title = document.title.trim() || location.hostname;
    let receipt: CaptureReceipt;
    try {
      const opened = isDirectPaperUrl(location.href)
        ? await action('web.open', { url: location.href, dedupe: true })
        : await new WebSource(currentPick()).saveSilent();
      if (!opened?.doc?.id) {
        throw new Error(t('Could not import this document.', '无法导入该文档。'));
      }
      receipt = buildCaptureReceipt(opened, await getOrigin(), title);
    } catch (error) {
      receipt = buildErrorReceipt(
        error,
        title,
        /\.pdf(?:$|[?#])/i.test(location.href) ? 'pdf' : 'html'
      );
    }
    if (seq !== receiptSeq) {
      return receipt;
    }
    displayReceipt(receipt);
    if (notifyWorker) {
      await askWorker({ type: 'receipt', receipt }).catch(() => {});
    }
    return receipt;
  }

  async function handle(command: TabCommand, incomingReceipt?: CaptureReceipt): Promise<TabReply> {
    if (command === 'enable') {
      enabled = true;
      select();
    }
    if (command === 'disable') {
      enabled = false;
      cancelAnimationFrame(scheduled);
      dismiss();
    }
    if (command === 'translate') {
      const open = select();
      if (!open) {
        throw new Error(
          t('Select a word or sentence on the page to translate.', '请先在网页中选中要翻译的词句。')
        );
      }
      await open.translate();
    }
    if (command === 'save') {
      return { enabled, receipt: await savePage(false) };
    }
    if (command === 'receipt' && incomingReceipt) {
      ++receiptSeq;
      displayReceipt(incomingReceipt);
      return { enabled, receipt: incomingReceipt };
    }
    if (command === 'capture') {
      const pick = currentPick();
      const previous = card?.source.pick;
      const same =
        previous &&
        pick &&
        previous.range.startContainer === pick.range.startContainer &&
        previous.range.startOffset === pick.range.startOffset &&
        previous.text === pick.text;
      const source = same && card ? card.source : new WebSource(pick);
      await source.open();
    }
    return { enabled };
  }

  chrome.runtime.onMessage.addListener(
    (
      message: { channel?: string; command: TabCommand; receipt?: CaptureReceipt },
      sender,
      respond: (result: Envelope<unknown>) => void
    ) => {
      if (message.channel !== 'paper-reader-page' || sender.id !== chrome.runtime.id) {
        return;
      }
      void handle(message.command, message.receipt).then(
        data => respond({ ok: true, data }),
        error => respond({ ok: false, error: errorText(error) })
      );
      return true;
    }
  );
}
