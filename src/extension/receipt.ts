import type { CaptureReceipt } from '../shared/types.js';
import {
  artifactKindLabel,
  extChinese,
  extLabel as t,
  receiptActionLabel,
  receiptStatusLabel
} from './protocol.js';

const svg = (n: number, b: string) =>
  `<svg viewBox="0 0 24 24" width="${n}" height="${n}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${b}</svg>`;
const ICONS: Record<CaptureReceipt['status'], string> = {
  saved: svg(20, '<circle cx="12" cy="12" r="9"/><path d="M8.5 12.2l2.3 2.3 4.7-5"/>'),
  duplicate: svg(
    20,
    '<path d="M6.5 4.5h11a1 1 0 0 1 1 1v14l-6.5-3.5L5.5 19.5v-14a1 1 0 0 1 1-1Z"/><path d="M9.5 10.5l1.7 1.7 3.3-3.4"/>'
  ),
  retryable_error: svg(20, '<circle cx="12" cy="12" r="9"/><path d="M12 8v4.5M12 16h.01"/>')
};
const receiptStyle = `:host{all:initial;color-scheme:light;--bg:#fff;--tint:#f2f4f7;--ink:#1d1d1f;--muted:#5b6070;--border:#e2e5ec;--accent:#0066cc;--accent-solid:#0066cc;--accent-hover:#0052a3;--accent-soft:#edf4fc;--success:#246b48;--danger:#9c2b2b;--shadow:0 4px 16px rgb(0 0 0/10%),0 1px 2px rgb(0 0 0/5%)}
@media (prefers-color-scheme:dark){:host{color-scheme:dark;--bg:#16181f;--tint:#1e212b;--ink:#f0f2f7;--muted:#a3aab8;--border:#2a2e3d;--accent:#58a6ff;--accent-solid:#0757b8;--accent-hover:#0a66d6;--accent-soft:#19283f;--success:#78d9a6;--danger:#f59b94;--shadow:0 6px 20px rgb(0 0 0/40%),0 1px 3px rgb(0 0 0/24%)}}
*{box-sizing:border-box}[hidden]{display:none !important}@keyframes in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.toast{display:grid;gap:8px;padding:16px;border:1px solid var(--border);border-radius:12px;background:var(--bg);color:var(--ink);box-shadow:var(--shadow);font:400 13px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC","Noto Sans SC",system-ui,sans-serif;text-align:left;animation:in 140ms ease-out}
.head{display:flex;align-items:center;gap:8px}.icon{display:inline-flex;flex:none;color:var(--success)}.toast[data-status="duplicate"] .icon{color:var(--accent)}.toast[data-status="retryable_error"] .icon{color:var(--danger)}
.status{flex:1;min-width:0;font-size:14px;font-weight:600}.kind{flex:none;padding:2px 8px;border-radius:8px;background:var(--tint);color:var(--muted);font-size:12px;font-weight:500}
button{font:inherit;cursor:pointer;border:0;background:none;color:inherit}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}button:disabled{opacity:.55;cursor:default}
.close{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;flex:none;border-radius:8px;color:var(--muted)}.close:hover{background:var(--tint);color:var(--ink)}
.title{margin:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}.detail{margin:0;font-size:12px;color:var(--danger);overflow-wrap:anywhere}
.actions{display:flex;justify-content:flex-end}.action{min-height:28px;min-width:64px;padding:4px 12px;border-radius:8px;font-size:12px;font-weight:600;background:var(--accent-soft);color:var(--accent)}
.toast[data-status="retryable_error"] .action{background:var(--accent-solid);color:#fff}.toast[data-status="retryable_error"] .action:hover{background:var(--accent-hover)}
@media (prefers-reduced-motion:reduce){.toast{animation:none;transition:none}}`;

export interface ReceiptHandle {
  host: HTMLDivElement;
  update(next: CaptureReceipt): void;
  dispose(): void;
}

export function showReceipt(
  initial: CaptureReceipt,
  handlers: {
    onOpen: (r: CaptureReceipt) => Promise<void>;
    onRetry: () => Promise<void>;
    onClose: () => void;
  }
): ReceiptHandle {
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'closed' });
  const sheet = new CSSStyleSheet();
  const tpl = document.createElement('template');
  host.dataset.dshCaptureReceipt = '';
  for (const [k, v] of Object.entries({
    all: 'initial',
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    display: 'block',
    'z-index': '2147483647',
    width: 'min(368px, calc(100vw - 32px))'
  })) {
    host.style.setProperty(k, v, 'important');
  }
  sheet.replaceSync(receiptStyle);
  shadow.adoptedStyleSheets = [sheet];
  tpl.innerHTML = `<section class="toast" role="status" aria-live="polite"><div class="head"><span class="icon" aria-hidden="true"></span><strong class="status"></strong><span class="kind"></span><button type="button" class="close" data-do="close">${svg(16, '<path d="M6 6l12 12M18 6L6 18"/>')}</button></div><p class="title"></p><p class="detail" hidden></p><div class="actions"><button type="button" class="action" data-do="primary"></button></div></section>`;
  shadow.append(tpl.content.cloneNode(true));
  const q = <T extends HTMLElement>(s: string) => shadow.querySelector<T>(s)!;
  const toast = q('.toast');
  const primary = q<HTMLButtonElement>('[data-do="primary"]');
  toast.lang = extChinese() ? 'zh-CN' : 'en';
  q('[data-do="close"]').setAttribute('aria-label', t('Dismiss', '关闭'));
  let current = initial;
  let busy = false;
  let hovered = false;
  let focused = false;
  let actionSeq = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
  const dispose = () => {
    stop();
    host.remove();
    handlers.onClose();
  };
  const arm = () => {
    stop();
    if (current.status !== 'retryable_error' && !busy && !hovered && !focused) {
      timer = setTimeout(dispose, 6000);
    }
  };
  const render = () => {
    const failed = current.status === 'retryable_error';
    const detail = q('.detail');
    toast.dataset.status = current.status;
    toast.setAttribute('role', failed ? 'alert' : 'status');
    q('.icon').innerHTML = ICONS[current.status];
    q('.status').textContent = receiptStatusLabel(current);
    q('.kind').textContent = artifactKindLabel(current.artifactKind);
    q('.title').textContent = current.title;
    detail.hidden = !failed || !current.error;
    detail.textContent = failed ? (current.error ?? '') : '';
    primary.textContent = receiptActionLabel(current, t, busy);
    primary.disabled = busy || (!failed && !current.docId);
    arm();
  };
  toast.onpointerenter = () => {
    hovered = true;
    stop();
  };
  toast.onpointerleave = () => {
    hovered = false;
    arm();
  };
  toast.addEventListener('focusin', () => {
    focused = true;
    stop();
  });
  toast.addEventListener('focusout', e => {
    if (!toast.contains(e.relatedTarget as Node | null)) {
      focused = false;
      arm();
    }
  });
  toast.onkeydown = e => {
    if (e.isTrusted && !e.isComposing && e.keyCode !== 229 && e.key === 'Escape') {
      dispose();
    }
  };
  toast.onclick = event => {
    const id = event.isTrusted
      ? (event.target as Element).closest<HTMLButtonElement>('button')?.dataset.do
      : undefined;
    if (id === 'close') {
      dispose();
      return;
    }
    if (id !== 'primary' || busy) {
      return;
    }
    const seq = ++actionSeq;
    busy = true;
    render();
    void (current.status === 'retryable_error' ? handlers.onRetry() : handlers.onOpen(current))
      .catch(() => {})
      .finally(() => {
        if (seq === actionSeq) {
          busy = false;
          if (host.isConnected) {
            render();
          }
        }
      });
  };
  document.documentElement.appendChild(host);
  render();
  return {
    host,
    update(next) {
      actionSeq++;
      current = next;
      busy = false;
      render();
    },
    dispose
  };
}
