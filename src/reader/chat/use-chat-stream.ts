import { signal, type Signal } from '@preact/signals';
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

export type StreamPhase = 'idle' | 'waiting' | 'streaming';

export interface ChatStreamController {
  readonly busy: Signal<boolean>;
  readonly streamingText: Signal<string>;
  readonly renderedText: Signal<string>;
  readonly streamPhase: Signal<StreamPhase>;
  readonly statusText: Signal<string>;
  readonly notice: Signal<string>;
  start(waitingStatus?: string): AbortSignal;
  push(delta: string): void;
  abort(): void;
  finish(): string;
  cancel(): void;
  isAborted(): boolean;
}

function createRafThrottle(paint: () => void, intervalMs = 80) {
  let last = -intervalMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let raf = 0;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };
  const flush = () => {
    raf = 0;
    paint();
    last = performance.now();
  };
  return {
    reset() {
      stop();
      last = -intervalMs;
    },
    schedule() {
      if (raf || timer !== undefined) {
        return;
      }
      const wait = intervalMs - (performance.now() - last);
      if (wait <= 0) {
        raf = requestAnimationFrame(flush);
      } else {
        timer = setTimeout(() => {
          timer = undefined;
          raf = requestAnimationFrame(flush);
        }, wait);
      }
    },
    finish() {
      stop();
      flush();
    },
    stop
  };
}

export function createChatStream(intervalMs = 80): ChatStreamController {
  const busy = signal(false);
  const streamingText = signal('');
  const renderedText = signal('');
  const streamPhase = signal<StreamPhase>('idle');
  const statusText = signal('');
  const notice = signal('');
  let ctrl: AbortController | null = null;
  const throttle = createRafThrottle(() => {
    const latest = streamingText.peek();
    if (latest !== renderedText.peek()) {
      renderedText.value = latest;
    }
  }, intervalMs);
  const resetActive = () => {
    ctrl = null;
    busy.value = false;
    streamPhase.value = 'idle';
    statusText.value = '';
  };

  return {
    busy,
    streamingText,
    renderedText,
    streamPhase,
    statusText,
    notice,
    start(waitingStatus = '') {
      throttle.reset();
      ctrl = new AbortController();
      streamingText.value = renderedText.value = notice.value = '';
      statusText.value = waitingStatus;
      streamPhase.value = 'waiting';
      busy.value = true;
      return ctrl.signal;
    },
    push(delta) {
      if (!delta) {
        return;
      }
      streamingText.value = streamingText.peek() + delta;
      if (streamPhase.peek() === 'waiting') {
        streamPhase.value = 'streaming';
      }
      throttle.schedule();
    },
    abort() {
      // INVARIANT: Flush partial text before aborting so UI never discards already-streamed output.
      throttle.finish();
      ctrl?.abort();
    },
    finish() {
      throttle.finish();
      resetActive();
      return streamingText.peek();
    },
    cancel() {
      throttle.stop();
      ctrl?.abort();
      resetActive();
    },
    isAborted: () => Boolean(ctrl?.signal.aborted)
  };
}

export function useChatStream(intervalMs = 80): ChatStreamController {
  const ref = useRef<ChatStreamController | null>(null);
  ref.current ??= createChatStream(intervalMs);
  useEffect(() => () => ref.current?.cancel(), []);
  return ref.current;
}

export function useStickToBottom(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  deps: readonly unknown[]
): () => void {
  const stick = useRef(true);
  useLayoutEffect(() => {
    const n = ref.current;
    if (n && active && stick.current) {
      n.scrollTop = n.scrollHeight;
    }
  }, [active, ...deps]);
  return () => {
    const n = ref.current;
    if (n) {
      stick.current = n.scrollHeight - n.clientHeight - n.scrollTop < 32;
    }
  };
}

export function settleStreamFailure(opts: {
  aborted: boolean;
  streamText?: string;
  restoreDraft: () => void;
  onStopped: (answer: string) => void;
  onError: () => void;
}): void {
  if (opts.aborted) {
    if (opts.streamText?.trim()) {
      opts.onStopped(opts.streamText);
    } else {
      opts.restoreDraft();
    }
  } else {
    if (!opts.streamText?.trim()) {
      opts.restoreDraft();
    }
    opts.onError();
  }
}
