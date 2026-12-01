import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { connectFloat, type FloatBounds, type FloatController } from './desk-gestures.js';
import { screenshotFigureLabel } from './pdf/region-geometry.js';
import { openPinReplacePicker } from './pin-replace-picker.js';
import { el, message, readerLabel as label, toast } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';

const MAX_PINS = 3;
const ICON = 'icon-btn flex-none min-w-7 min-h-7 mobile:min-w-11 mobile:min-h-11 text-desk-ink';
const JUMP_CLS =
  'figure-pin-jump text-btn flex-initial min-w-7 min-h-7 mobile:min-w-11 mobile:min-h-11 px-1 py-0.5 font-[620] text-start whitespace-normal [overflow-wrap:anywhere]';
const HEAD_CLS =
  'figure-pin-head flex items-center gap-[3px] px-1.5 py-1 bg-surface-sunken cursor-move touch-none select-none';
const CARD_CLS =
  'figure-pin-card absolute pointer-events-auto flex flex-col overflow-hidden text-desk-ink';
const LAYER_CLS =
  'figure-pin-layer absolute inset-0 z-[6] pointer-events-none isolate overflow-hidden';
const ZOOM_CLS = 'figure-pin-zoom ml-auto aria-pressed:bg-lavender aria-pressed:text-purple';
const PATH_ZOOM = 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14m9 16-4.35-4.35';
const PATH_CLOSE = 'm6 6 12 12M18 6 6 18';

interface PinnedFigure {
  docId: string;
  page: number;
  anchor: string;
  image: string;
  label: string;
  isWeb?: boolean;
}
interface PinItem {
  key: string;
  fig: PinnedFigure;
  caption: string;
  aria: string;
  z: number;
  offset: number;
  focus?: boolean;
  collapsed?: boolean;
  zoomed?: boolean;
}
type PinAria = { 'aria-pressed'?: 'true' | 'false'; 'aria-expanded'?: 'true' | 'false' };

function FigurePinCard({ item, pins }: { item: PinItem; pins: FigurePins }) {
  const { key, fig, caption, aria, zoomed = false, collapsed = false } = item;
  const cardRef = useRef<HTMLElement | null>(null);
  const floatRef = useRef<FloatController | null>(null);

  useLayoutEffect(() => {
    const card = cardRef.current;
    const head = card?.firstElementChild as HTMLElement | null;
    if (!card || !head) {
      return;
    }
    const ac = new AbortController();
    const ctrl = connectFloat({
      handle: head,
      panel: card,
      bounds: () => pins.bounds(),
      onFocus: () => pins.update(key),
      signal: ac.signal
    });
    floatRef.current = ctrl;
    pins.floats.set(key, ctrl);
    const b = pins.bounds();
    ctrl.place(b.maxX - card.offsetWidth - item.offset, b.minY + item.offset);
    if (item.focus) {
      head.focus({ preventScroll: true });
    }
    return () => {
      ac.abort();
      pins.floats.delete(key);
      floatRef.current = null;
    };
  }, [key]);

  useLayoutEffect(() => {
    floatRef.current?.clamp();
  }, [zoomed, collapsed, fig.image]);

  const w = zoomed
    ? 'w-[min(540px,calc(100%-16px))] mobile:w-[calc(100%-16px)]'
    : 'w-[min(300px,calc(100%-16px))]';
  const openH = zoomed
    ? 'max-h-[min(62dvh,520px)] mobile:max-h-[min(50dvh,360px)]'
    : 'max-h-[min(340px,46dvh)]';
  const h = collapsed ? 'max-h-none' : openH;
  const jumpT = `${caption} · ${label('Jump to source', '跳回原处')}`;
  const zoomT = zoomed ? label('Reset zoom', '还原大小') : label('Zoom in', '放大');
  const colT = collapsed ? label('Expand', '展开') : label('Collapse', '收起');
  const closeT = label('Close pinned figure', '关闭钉选图表');
  const colD = collapsed ? 'M5 7h14v11H5z' : 'M5 12h14';
  const onZoom = () =>
    pins.update(key, it => ({
      ...it,
      zoomed: !it.zoomed,
      collapsed: Boolean(it.zoomed && it.collapsed)
    }));
  const onCol = () => pins.update(key, it => ({ ...it, collapsed: !it.collapsed }));
  const onDel = () => pins.remove(key);
  const act = (cls: string, t: string, d: string, fn: () => void, a?: PinAria) => (
    <button type="button" class={`${cls} ${ICON}`} aria-label={t} title={t} onClick={fn} {...a}>
      <SvgIcon d={d} size={14} />
    </button>
  );

  return (
    <section
      ref={cardRef}
      class={`${CARD_CLS} ${w} ${h}`}
      aria-label={aria}
      data-collapsed={String(collapsed)}
      data-zoomed={String(zoomed)}
      style={{ zIndex: item.z }}
      onPointerDown={() => pins.update(key)}
    >
      <header
        class={`${HEAD_CLS} ${collapsed ? 'border-0' : 'border-0 border-b border-line'}`}
        tabIndex={0}
        title={label('Drag pinned figure or use arrow keys', '拖动钉选图表或用方向键移动')}
      >
        <button
          type="button"
          class={JUMP_CLS}
          aria-label={jumpT}
          title={jumpT}
          onClick={() => pins.jump(fig)}
        >
          <span>{caption}</span>
          <SvgIcon d="M6 18 18 6M7 6h11v11" size={11} />
        </button>
        {act(ZOOM_CLS, zoomT, PATH_ZOOM, onZoom, { 'aria-pressed': zoomed ? 'true' : 'false' })}
        {act('figure-pin-collapse', colT, colD, onCol, {
          'aria-expanded': collapsed ? 'false' : 'true'
        })}
        {act('figure-pin-close', closeT, PATH_CLOSE, onDel)}
      </header>
      <div
        class="figure-pin-body flex-auto min-h-0 overflow-auto p-1.5 bg-surface-sunken"
        hidden={collapsed}
      >
        <img
          class="block w-full h-auto bg-[#fff]"
          src={fig.image}
          alt={aria}
          draggable={false}
          decoding="async"
          onLoad={() => floatRef.current?.clamp()}
        />
      </div>
    </section>
  );
}

export class FigurePins {
  readonly floats = new Map<string, FloatController>();
  private readonly layer = el('div', LAYER_CLS);
  private items: PinItem[] = [];
  private closePicker?: () => void;
  private topZ = 1;

  constructor(
    private readonly workspace: HTMLElement,
    private readonly onJump: (docId: string, page: number, anchor: string) => Promise<void>
  ) {
    this.layer.hidden = true;
    this.layer.setAttribute('aria-label', label('Pinned figures', '钉选图表'));
    this.workspace.append(this.layer);
    new ResizeObserver(() => {
      for (const ctrl of this.floats.values()) {
        ctrl.clamp();
      }
    }).observe(this.layer);
  }

  pin(fig: PinnedFigure): void {
    const key = [fig.docId, fig.page, fig.anchor].join('\u0000');
    if (this.items.some(it => it.key === key)) {
      this.update(key, it => ({ ...it, fig, collapsed: false }));
      toast(label('Pinned figure updated.', '已更新钉选图表。'));
      return;
    }
    if (this.items.length >= MAX_PINS) {
      this.closePicker?.();
      const picks = this.items.map(it => ({
        key: it.key,
        caption: it.caption,
        image: it.fig.image
      }));
      this.closePicker = openPinReplacePicker(picks, chosenKey => {
        this.closePicker = undefined;
        const target = this.items.find(it => it.key === chosenKey);
        this.items = this.items.filter(it => it.key !== chosenKey);
        this.addCard(fig, key, target?.caption, true);
      });
      return;
    }
    this.addCard(fig, key);
  }
  clear(): void {
    this.closePicker?.();
    this.closePicker = undefined;
    if (this.items.length) {
      this.items = [];
      this.paint();
    }
  }
  jump(fig: PinnedFigure): void {
    void this.onJump(fig.docId, fig.page, fig.anchor).catch(e => toast(message(e)));
  }
  update(key: string, fn: (item: PinItem) => PinItem = it => it): void {
    this.items = this.items.map(it => (it.key === key ? { ...fn(it), z: ++this.topZ } : it));
    this.paint();
  }
  remove(key: string): void {
    this.items = this.items.filter(it => it.key !== key);
    this.paint();
  }
  bounds(): FloatBounds {
    const top = this.workspace.querySelector<HTMLElement>('.topbar')?.offsetHeight ?? 0;
    const bar = this.workspace.querySelector<HTMLElement>('#mobileBar');
    const minY = top + 8;
    const padB = (bar && getComputedStyle(bar).position === 'fixed' ? bar.offsetHeight : 0) + 8;
    const maxX = Math.max(8, this.layer.clientWidth - 8);
    return { minX: 8, minY, maxX, maxY: Math.max(minY, this.layer.clientHeight - padB) };
  }
  private addCard(fig: PinnedFigure, key: string, replaced?: string, focus = false): void {
    const figure = screenshotFigureLabel(fig.label);
    const place = fig.isWeb
      ? label('Article', '文章')
      : label(`p. ${fig.page}`, `第 ${fig.page} 页`);
    const caption = figure ? `${figure} · ${place}` : place;
    const aria = figure ? caption : `${label('Pinned figure', '钉选图表')} · ${place}`;
    const offset = this.items.length * 24;
    this.items = [...this.items, { key, fig, caption, aria, z: ++this.topZ, offset, focus }];
    this.paint();
    const done = replaced
      ? label(`Replaced ${replaced}.`, `已替换「${replaced}」。`)
      : label('Pinned to floating card.', '已钉选为浮动参考卡。');
    toast(done);
  }
  private paint(): void {
    this.layer.hidden = this.items.length === 0;
    const nodes = this.items.map(item => <FigurePinCard key={item.key} item={item} pins={this} />);
    render(nodes, this.layer);
  }
}
