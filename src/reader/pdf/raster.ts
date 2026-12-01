import type { PDFPageProxy, RenderTask } from 'pdfjs-dist/types/src/display/api.js';
import type { Box } from './model.js';
import { element, paintArtwork } from './paper.js';
import { regionCanvas, regionPng } from '../region-png.js';

const MAX_CROP_CACHE = 32;
const pageQueues = new WeakMap<object, Promise<void>>();
const cropCache = new WeakMap<PDFPageProxy, Map<string, string>>();

function cropCacheKey(area: Box): string {
  return `${area.x}:${area.y}:${area.width}:${area.height}`;
}

function waitFor(task: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return task.then(
      () => undefined,
      () => undefined
    );
  }
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    const done = () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    void task.then(done, done);
  });
}

// INVARIANT: Serialize PDFPageProxy.render() calls per page so full-page raster draws and region crops never race on shared pdf.js page state.
export function serializePageRender<T>(
  page: object,
  run: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  const previous = pageQueues.get(page) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  pageQueues.set(
    page,
    previous.then(() => gate)
  );
  return (async () => {
    try {
      await waitFor(previous, signal);
      signal?.throwIfAborted();
      return await run();
    } finally {
      release();
    }
  })();
}

type EventfulScreen = Screen &
  Partial<Pick<EventTarget, 'addEventListener' | 'removeEventListener'>>;

function dprMediaTargets(): Window[] {
  const targets: Window[] = [window];
  for (const ancestor of [window.parent, window.top]) {
    try {
      if (ancestor && !targets.includes(ancestor) && typeof ancestor.matchMedia === 'function') {
        targets.push(ancestor);
      }
    } catch {
      // Cross-origin ancestor windows cannot expose matchMedia.
    }
  }
  return targets;
}

export function watchDevicePixelRatio(onChange: () => void, signal?: AbortSignal): () => void {
  if (signal?.aborted || typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }
  let armed: Array<{ media: MediaQueryList; listener: () => void }> = [];
  let armedDpr = 0;
  let disposed = false;
  let epoch = 0;
  const screenTarget = window.screen as EventfulScreen | undefined;
  const detach = () => {
    for (const { media, listener } of armed) {
      media.removeEventListener('change', listener);
    }
    armed = [];
  };
  const arm = () => {
    detach();
    if (disposed || signal?.aborted) {
      return;
    }
    const currentEpoch = ++epoch;
    armedDpr = window.devicePixelRatio || 1;
    const query = `(resolution: ${armedDpr}dppx)`;
    for (const target of dprMediaTargets()) {
      const media = target.matchMedia(query);
      const listener = () => {
        if (disposed || signal?.aborted || currentEpoch !== epoch) {
          return;
        }
        arm();
        onChange();
      };
      media.addEventListener('change', listener, { once: true });
      armed.push({ media, listener });
    }
  };
  const handleScreenChange = () => {
    if (disposed || signal?.aborted || (window.devicePixelRatio || 1) === armedDpr) {
      return;
    }
    arm();
    onChange();
  };
  const dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    detach();
    screenTarget?.removeEventListener?.('change', handleScreenChange);
    signal?.removeEventListener('abort', dispose);
  };
  // COMPAT: Chromium fires screen 'change' on display-scale updates even when matchMedia stays silent in settled iframes.
  screenTarget?.addEventListener?.('change', handleScreenChange);
  signal?.addEventListener('abort', dispose, { once: true });
  arm();
  return dispose;
}

/** Render at the physical size of the larger visible page, including a cropped column. */
export class PageRaster {
  original = this.canvas();
  readonly artwork = this.canvas();
  readonly ready: Promise<void>;
  private resolveReady!: () => void;
  private drawing?: RenderTask;
  private updating?: Promise<void>;
  private timer = 0;

  constructor(
    private page: PDFPageProxy,
    private areas: Box[],
    private pageWidth: number,
    private pageHeight: number,
    private signal: AbortSignal
  ) {
    this.ready = new Promise<void>(resolve => {
      this.resolveReady = resolve;
    });
    if (signal.aborted) {
      this.resolveReady();
      return;
    }
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(this.timer);
        this.drawing?.cancel();
        this.resolveReady();
      },
      { once: true }
    );
  }

  watchDensity(...sheets: HTMLElement[]): void {
    const visible = new Set<Element>();
    let previous = 0;
    const check = () => {
      if (this.signal.aborted || document.hidden || !visible.size) {
        return;
      }
      const current = window.devicePixelRatio || 1;
      if (current === previous) {
        return;
      }
      previous = current;
      this.schedule();
    };
    const disposeDpr = watchDevicePixelRatio(check, this.signal);
    const visibility = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          visible.add(entry.target);
        } else {
          visible.delete(entry.target);
        }
      }
      check();
    });
    for (const sheet of sheets) {
      visibility.observe(sheet);
    }
    document.addEventListener('visibilitychange', check, { signal: this.signal });
    window.addEventListener('focus', check, { signal: this.signal });
    this.signal.addEventListener(
      'abort',
      () => {
        disposeDpr();
        visibility.disconnect();
      },
      { once: true }
    );
  }

  private canvas(): HTMLCanvasElement {
    const canvas = element('canvas', 'pdf-raster');
    canvas.width = canvas.height = 1;
    canvas.setAttribute('aria-hidden', 'true');
    return canvas;
  }

  private requestedWidth(): number {
    const width = Math.max(
      this.original.getBoundingClientRect().width,
      this.artwork.getBoundingClientRect().width
    );
    // Keep text and figures sharp at desktop zoom levels without allocating unbounded surfaces.
    const density = (window.devicePixelRatio || 1) * (window.visualViewport?.scale || 1);
    const scale = Math.min(
      Math.max(1, (width * density) / this.pageWidth),
      Math.sqrt(16_000_000 / (this.pageWidth * this.pageHeight)),
      8192 / Math.max(this.pageWidth, this.pageHeight)
    );
    return Math.max(1, Math.ceil(this.pageWidth * scale));
  }

  private async draw(): Promise<void> {
    while (!this.signal.aborted) {
      const width = this.requestedWidth();
      if (this.original.width >= width && this.original.width <= width * 1.12) {
        return;
      }
      await serializePageRender(
        this.page,
        async () => {
          const currentWidth = this.requestedWidth();
          if (this.original.width >= currentWidth && this.original.width <= currentWidth * 1.12) {
            return;
          }
          const viewport = this.page.getViewport({ scale: currentWidth / this.pageWidth });
          const next = this.canvas();
          next.width = currentWidth;
          next.height = Math.ceil(viewport.height);
          this.drawing = this.page.render({ canvas: next, viewport, background: '#ffffff' });
          try {
            await this.drawing.promise;
          } finally {
            this.drawing = undefined;
          }
          this.signal.throwIfAborted();
          this.original.width = next.width;
          this.original.height = next.height;
          this.original.getContext('2d')?.drawImage(next, 0, 0);
          this.resolveReady();
          this.artwork.width = next.width;
          this.artwork.height = next.height;
          paintArtwork(this.artwork, next, this.areas, this.pageWidth, this.pageHeight);
          next.width = next.height = 1;
        },
        this.signal
      );
    }
  }

  refresh(): Promise<void> {
    this.updating ??= this.draw().finally(() => {
      this.updating = undefined;
      this.drawing = undefined;
      this.resolveReady();
    });
    return this.updating;
  }

  crop(area: Box, signal: AbortSignal): Promise<string> {
    return cropPdfPage(this.page, area, signal);
  }

  schedule(): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (!this.signal.aborted) {
        void this.refresh().catch(error => {
          if (!this.signal.aborted) {
            console.error('Unable to refresh the PDF drawing.', error);
          }
        });
      }
    }, 110);
  }
}

export async function cropPdfPage(
  page: PDFPageProxy,
  area: Box,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted();
  const key = cropCacheKey(area);
  const hit = cropCache.get(page)?.get(key);
  if (hit) {
    return hit;
  }
  // WHY: pdf.js time-slicing yields under CPU load can shift subpixel AA by 1-5 levels on repeat renders of the same page region; memoize per PDFPageProxy.
  return serializePageRender(
    page,
    async () => {
      const cached = cropCache.get(page)?.get(key);
      if (cached) {
        return cached;
      }
      // WHY: Render only the cropped rectangle at readable resolution, including on small phones.
      const { canvas, scale } = regionCanvas(document, area.width, area.height);
      const task = page.render({
        canvas,
        viewport: page.getViewport({ scale }),
        transform: [1, 0, 0, 1, -area.x * scale, -area.y * scale],
        background: '#ffffff'
      });
      const cancel = () => task.cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        await task.promise;
        signal?.throwIfAborted();
        const png = regionPng(canvas);
        let entries = cropCache.get(page);
        if (!entries) {
          entries = new Map();
          cropCache.set(page, entries);
        }
        if (entries.size >= MAX_CROP_CACHE) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) {
            entries.delete(oldest);
          }
        }
        entries.set(key, png);
        return png;
      } finally {
        signal?.removeEventListener('abort', cancel);
      }
    },
    signal
  );
}
