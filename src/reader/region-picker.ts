import type { ReadingSide, RegionAction, RegionIntent, SelectionHit } from '../shared/types.js';
import { mountRegionCaptureActions } from './region-capture-actions.js';
import { el, message, readerLabel as label, toast } from './ui.js';

type Point = { x: number; y: number };
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high));
const EMPTY_HIT = (page: number): SelectionHit => ({
  id: '',
  text: '',
  context: '',
  page,
  rect: new DOMRect(),
  side: 'source',
  label: ''
});

interface RegionSurface {
  outer: HTMLElement;
  plane: HTMLElement;
  point(clientX: number, clientY: number): Point;
  anchor(start: Point, end: Point): string | undefined;
  rect(anchor: string): DOMRect | null;
  capture(
    anchor: string,
    rect: DOMRect,
    signal: AbortSignal
  ): Promise<{
    id: string;
    image: string;
    regionText: string;
    label: string;
    side: ReadingSide;
  }>;
}

export class RegionPicker {
  private readonly surface = el('div', 'pdf-capture-surface');
  private readonly cutout = el('div', 'pdf-capture-cutout');
  private readonly cursor = el('i', 'pdf-capture-cursor');
  private readonly marker = el('button', 'pdf-region-marker');
  private actionsBar?: ReturnType<typeof mountRegionCaptureActions>;
  private startPoint?: Point;
  private keyboard?: Point;
  private pointer?: number;
  private selected = '';
  private pending?: AbortController;
  private attach = false;

  constructor(
    private sheet: RegionSurface,
    private page: number,
    private signal: AbortSignal,
    private deliver?: RegionAction,
    private canContinue?: (anchor: string) => boolean
  ) {
    const reopenLabel = label('Continue this screenshot discussion', '继续问这张截图');
    Object.assign(this.marker, {
      type: 'button',
      hidden: true,
      tabIndex: -1,
      ariaLabel: reopenLabel,
      title: reopenLabel
    });
    this.marker.addEventListener(
      'click',
      e => {
        e.stopPropagation();
        if (this.marker.dataset.reopen === 'true') {
          void this.submit('reopen').catch(err => toast(message(err)));
        }
      },
      { signal }
    );
    this.sheet.plane.append(this.marker);
    this.surface.hidden = this.cutout.hidden = this.cursor.hidden = true;
    this.surface.tabIndex = 0;
    this.surface.setAttribute('role', 'group');
    this.surface.ariaLabel = label(
      'Screenshot area. Move with the arrow keys and press Enter at two opposite corners.',
      '截图范围。用方向键移动，按回车定下两个对角。'
    );
    this.surface.append(this.cutout, this.cursor);
    this.sheet.outer.append(this.surface);
    this.bindSurfaceEvents(signal);
    window.addEventListener('resize', () => this.syncCutout(), { signal });
    signal.addEventListener(
      'abort',
      () => {
        this.end();
        this.surface.remove();
        this.marker.remove();
      },
      { once: true }
    );
  }

  private bindSurfaceEvents(signal: AbortSignal): void {
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (event: HTMLElementEventMap[K]) => void
    ) => this.surface.addEventListener(type, fn, { signal });
    on('pointerdown', e => {
      if (!e.isPrimary || e.button !== 0) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.reset();
      this.pointer = e.pointerId;
      this.surface.setPointerCapture(e.pointerId);
      this.startPoint = this.point(e.clientX, e.clientY);
    });
    on('pointermove', e => {
      if (this.pointer === e.pointerId && this.startPoint) {
        this.draw(this.point(e.clientX, e.clientY));
      }
    });
    on('pointerup', e => {
      if (this.pointer !== e.pointerId) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      this.draw(this.point(e.clientX, e.clientY));
      this.pointer = undefined;
      this.finishBox();
    });
    on('lostpointercapture', () => {
      if (this.pointer !== undefined) {
        this.reset();
      }
    });
    on('click', e => e.stopPropagation());
    on('keydown', e => this.keydown(e));
  }

  begin(attach = false): void {
    this.reset();
    this.attach = attach;
    this.surface.hidden = false;
    this.surface.focus({ preventScroll: true });
  }

  end(): void {
    this.reset();
    this.attach = false;
    this.surface.hidden = true;
  }

  private cancel(): void {
    this.end();
    void this.deliver?.(EMPTY_HIT(this.page), 'cancel');
  }

  async reopen(id: string, receive?: RegionAction): Promise<void> {
    this.mark(id, true);
    await this.submit('reopen', receive);
  }

  private reset(): void {
    this.pending?.abort();
    this.pending = undefined;
    this.startPoint = undefined;
    this.keyboard = undefined;
    this.pointer = undefined;
    this.cursor.hidden = true;
    this.cutout.hidden = true;
    delete this.surface.dataset.hasBox;
    this.actionsBar?.unmount();
    this.actionsBar = undefined;
    this.mark();
  }

  private point(x: number, y: number): Point {
    const frame = this.sheet.outer.getBoundingClientRect();
    return this.sheet.point(clamp(x, frame.left, frame.right), clamp(y, frame.top, frame.bottom));
  }

  private draw(point: Point): void {
    if (this.startPoint) {
      this.mark(this.sheet.anchor(this.startPoint, point));
    }
  }

  rect(id: string): DOMRect | null {
    return this.sheet.rect(id);
  }

  mark(id = '', reopen = false): void {
    this.selected = id;
    this.marker.dataset.reopen = String(reopen);
    this.marker.tabIndex = reopen ? 0 : -1;
    this.marker.setAttribute('aria-hidden', String(!reopen));
    this.refresh();
    if (reopen && !this.marker.hidden) {
      this.marker.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    }
  }

  refresh(): void {
    const rect = this.selected && this.rect(this.selected);
    this.marker.hidden = !rect;
    this.syncCutout(rect || undefined);
    if (!rect) {
      return;
    }
    const plane = this.sheet.plane.getBoundingClientRect();
    Object.assign(this.marker.style, {
      left: ((rect.x - plane.x) / plane.width) * 100 + '%',
      top: ((rect.y - plane.y) / plane.height) * 100 + '%',
      width: (rect.width / plane.width) * 100 + '%',
      height: (rect.height / plane.height) * 100 + '%'
    });
    this.actionsBar?.reposition();
  }

  private syncCutout(rect = this.selected ? this.rect(this.selected) : null): void {
    if (this.surface.hidden || !rect) {
      this.cutout.hidden = true;
      delete this.surface.dataset.hasBox;
      return;
    }
    const outer = this.sheet.outer.getBoundingClientRect();
    this.surface.dataset.hasBox = 'true';
    this.cutout.hidden = false;
    Object.assign(this.cutout.style, {
      left: rect.x - outer.x + 'px',
      top: rect.y - outer.y + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px'
    });
  }

  private finishBox(): void {
    this.startPoint = undefined;
    const r = this.rect(this.selected);
    if (!r || r.width < 5 || r.height < 5) {
      this.reset();
      return;
    }
    if (this.attach) {
      void this.submit('continue').catch(error => toast(message(error)));
      return;
    }
    this.actionsBar?.unmount();
    this.actionsBar = mountRegionCaptureActions({
      outer: this.sheet.outer,
      getRect: () => this.rect(this.selected),
      canFollow: this.canContinue?.(this.selected) === true,
      onAction: intent => this.submit(intent),
      onCancel: () => this.cancel()
    });
  }

  private keydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
      return;
    }
    const step = event.shiftKey ? 32 : 8;
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
      Enter: [0, 0],
      ' ': [0, 0]
    };
    const delta = deltas[event.key];
    if (!delta) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const bounds = this.surface.getBoundingClientRect();
    const scroll = this.surface.closest('#paperScroll')?.getBoundingClientRect() ?? bounds;
    const left = Math.max(0, bounds.left, scroll.left);
    const top = Math.max(0, bounds.top, scroll.top);
    const right = Math.min(innerWidth, bounds.right, scroll.right);
    const bottom = Math.min(innerHeight, bounds.bottom, scroll.bottom);
    const cursor = (this.keyboard ??= {
      x: left + (right - left) / 3,
      y: top + (bottom - top) / 3
    });
    cursor.x = clamp(cursor.x + delta[0], left, right);
    cursor.y = clamp(cursor.y + delta[1], top, bottom);
    this.cursor.hidden = false;
    this.cursor.style.left = cursor.x - bounds.x + 'px';
    this.cursor.style.top = cursor.y - bounds.y + 'px';
    const point = this.point(cursor.x, cursor.y);
    if (this.startPoint) {
      this.draw(point);
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (this.startPoint) {
        this.finishBox();
        this.cursor.hidden = true;
      } else {
        this.startPoint = point;
      }
    }
  }

  private async submit(intent: RegionIntent, deliver = this.deliver): Promise<void> {
    const id = this.selected;
    const rect = this.rect(id);
    if (
      !rect ||
      !deliver ||
      this.pending ||
      (!this.attach && !this.actionsBar && this.marker.dataset.reopen !== 'true')
    ) {
      return;
    }
    const pending = (this.pending = new AbortController());
    const signal = AbortSignal.any([this.signal, pending.signal]);
    try {
      const crop = await this.sheet.capture(id, rect, signal);
      if (signal.aborted) {
        return;
      }
      const trigger = this.surface.ownerDocument.getElementById('captureRegion') ?? undefined;
      const text = crop.regionText || crop.label;
      const hit: SelectionHit = {
        ...crop,
        text,
        sourceQuote: text,
        context: crop.regionText,
        page: this.page,
        rect,
        trigger
      };
      this.pending = undefined;
      this.end();
      await deliver(hit, intent);
    } catch (error) {
      if (!signal.aborted) {
        throw error;
      }
    } finally {
      if (this.pending === pending) {
        this.pending = undefined;
      }
    }
  }
}
