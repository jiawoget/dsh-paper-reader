import { signal, type Signal } from '@preact/signals';
import { useLayoutEffect } from 'preact/hooks';
import type { DocumentInfo } from '../shared/types.js';
import * as m from './contents-model.js';
import type { Chapter, ContentsDestination, ContentsEntry, TocNode } from './contents-model.js';
import type { PdfDocument } from './pdf-view.js';
import { byId, message, readerLabel as L, toast } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

export {
  outlineAnchor,
  outlineErrorPresentation,
  outlineLocation,
  type ContentsDestination
} from './contents-model.js';

type StatusOpts = {
  entry?: ContentsEntry;
  retry?: () => void;
  gen?: { pdf: PdfDocument; fail: boolean; connect: boolean };
};
type Ui =
  | { kind: 'empty' }
  | { kind: 'book'; chapters: Chapter[] }
  | {
      kind: 'tree';
      nodes: TocNode[];
      byId: Map<number, TocNode>;
      pdf: boolean;
      gen: boolean;
      open: ReadonlySet<number>;
    }
  | ({ kind: 'status'; text: string } & StatusOpts);
type Act = { id: number | null; n: number };

const CHEV = 'm10 6 6 6-6 6';
const C = {
  nav: 'toc-nav text-[13px] leading-[1.45] text-desk-ink',
  row: 'toc-entry flex flex-1 items-baseline justify-between gap-2 min-w-0 w-full min-h-8 px-2 py-2 rounded-sm text-start break-words mobile:min-h-11',
  fold: 'toc-fold flex-none inline-flex items-center justify-center w-5 p-0 rounded-sm text-muted mobile:w-11 mobile:min-h-11',
  sum: 'flex items-start gap-2 min-h-10 px-1 py-2 rounded-sm list-none [&::-webkit-details-marker]:hidden cursor-pointer break-words mobile:min-h-11',
  ul: 'list-none m-0 p-0',
  page: 'toc-page text-muted tabular-nums shrink-0',
  act: 'mx-1 mb-2 mobile:min-h-11 mobile:min-w-11',
  origin: 'toc-origin px-2 pt-1 pb-2 text-xs text-muted leading-[1.5]',
  status: 'toc-status mx-1 mt-2 mb-3 text-sm text-muted leading-[1.5]'
};

function ContentsView(p: {
  ui: Signal<Ui>;
  act: Signal<Act>;
  panel: HTMLElement;
  pick: (e: ContentsEntry) => void;
  gen: (pdf: PdfDocument) => void;
  connect: () => void;
}) {
  const v = p.ui.value;
  const act = p.act.value;
  useLayoutEffect(() => {
    if (act.id !== null) {
      m.revealActive(p.panel);
    }
  }, [act, p.panel]);

  const row = (e: ContentsEntry, id: number, pdf: boolean) => {
    const cur = act.id === id ? 'location' : undefined;
    const d = pdf ? L('Page ' + e.page, '第 ' + e.page + ' 页') : undefined;
    const go = () => p.pick(e);
    const pg = pdf && (
      <span class={C.page} aria-hidden="true">
        {e.page}
      </span>
    );
    return (
      <button type="button" class={C.row} aria-current={cur} aria-description={d} onClick={go}>
        <span class="toc-label">{e.title}</span>
        {pg}
      </button>
    );
  };

  if (v.kind === 'book') {
    const chEl = (ch: Chapter) => (
      <details key={ch.id} class="toc-chapter group font-semibold leading-[1.4]">
        <summary class={C.sum}>
          <SvgIcon d={CHEV} size={14} cls="mt-[3px] text-muted group-open:rotate-90" />
          <span>{ch.title}</span>
        </summary>
        <ul class={`${C.ul} mb-2 ms-4 font-normal text-[13px] leading-[1.45]`}>
          {ch.items.map(it => (
            <li key={it.id}>{row(it.entry, it.id, false)}</li>
          ))}
        </ul>
      </details>
    );
    return (
      <nav class={C.nav} aria-label={L('Book contents', '全书目录')}>
        {v.chapters.map(chEl)}
      </nav>
    );
  }
  if (v.kind === 'tree') {
    const folds = v.nodes.some(n => n.children.length > 0);
    const flip = (id: number) => {
      const next = new Set(v.open);
      if (!next.delete(id)) {
        next.add(id);
      }
      p.ui.value = { ...v, open: next };
    };
    const item = (n: TocNode) => {
      const kids = n.children.length > 0;
      const on = v.open.has(n.id);
      const exp = on ? 'true' : 'false';
      const lbl = L('Subsections of ', '下级目录 · ') + n.entry.title;
      const lc = `toc-line flex items-stretch${folds && !kids ? ' ps-5 mobile:ps-11' : ''}`;
      const tog = () => flip(n.id);
      const fold = kids && (
        <button type="button" class={C.fold} aria-label={lbl} aria-expanded={exp} onClick={tog}>
          <SvgIcon d={CHEV} size={12} cls={on ? 'rotate-90' : ''} />
        </button>
      );
      return (
        <li key={n.id}>
          <div class={lc}>
            {fold}
            {row(n.entry, n.id, v.pdf)}
          </div>
          {kids && branch(n.children, false, !on)}
        </li>
      );
    };
    const branch = (nodes: readonly TocNode[], root: boolean, hidden?: boolean) => (
      <ul class={root ? C.ul : `${C.ul} ms-3`} hidden={hidden}>
        {nodes.map(item)}
      </ul>
    );
    const navLbl = v.pdf ? L('PDF contents', 'PDF 目录') : L('Article contents', '文章目录');
    return (
      <>
        {v.gen && <p class={C.origin}>{L('AI-generated contents', 'AI 生成的目录')}</p>}
        <nav class={C.nav} aria-label={navLbl}>
          {branch(v.nodes, true)}
        </nav>
      </>
    );
  }
  if (v.kind !== 'status') {
    return null;
  }
  const g = v.gen;
  const gTxt = g?.fail ? L('Try again', '重试') : L('Generate contents with AI', '用 AI 生成目录');
  const btns: (readonly [string, string, () => void, string?])[] = [
    ...(v.retry ? ([['btn', L('Try again', '重试'), v.retry]] as const) : []),
    ...(g?.connect ? ([['text-btn', L('Connect a model', '连接模型'), p.connect]] as const) : []),
    ...(g ? ([['btn', gTxt, () => p.gen(g.pdf), 'generateOutline']] as const) : [])
  ];
  return (
    <div class="text-[13px] leading-[1.45] text-desk-ink">
      <p class={C.status} role="status">
        {v.text}
      </p>
      {v.entry && row(v.entry, 0, false)}
      {btns.map(([cls, txt, on, id]) => (
        <button key={txt} id={id} type="button" class={`${cls} ${C.act}`} onClick={on}>
          {txt}
        </button>
      ))}
    </div>
  );
}

export class ReaderContents {
  private readonly panel = byId('contentsPanel');
  private readonly paper = byId('paperScroll');
  private readonly translation = byId('translated');
  private readonly ui = signal<Ui>({ kind: 'empty' });
  private readonly act = signal<Act>({ id: null, n: 0 });
  private doc?: DocumentInfo;
  private pdf?: PdfDocument;
  private page = 1;
  private entries: ContentsEntry[] = [];
  private picked?: m.Picked;
  private job = new AbortController();
  private frame = 0;
  private visible = false;
  private choice = 0;

  constructor(
    private go: (t: ContentsDestination) => Promise<boolean>,
    private pdfTop: () => number,
    settings: () => void
  ) {
    // INVARIANT: Mount inside .toc-host so Blue Ink's #contentsPanel > .ink-place stays a permanent direct child.
    const host =
      this.panel.querySelector<HTMLElement>('.toc-host') ??
      this.panel.insertBefore(document.createElement('div'), this.panel.firstChild);
    host.className = 'toc-host';
    const pick = (e: ContentsEntry) => this.select(e);
    const gen = (pdf: PdfDocument) =>
      void m.generatePdfOutline(pdf, this.doc!.id, this.job.signal, this.sink(pdf));
    mountIsland(
      host,
      <ContentsView
        ui={this.ui}
        act={this.act}
        panel={this.panel}
        pick={pick}
        gen={gen}
        connect={settings}
      />
    );
    const onScroll = () => this.schedule();
    this.paper.addEventListener('scroll', onScroll, { passive: true });
    this.translation.addEventListener('scroll', onScroll, { passive: true });
    new ResizeObserver(() => {
      const vis = this.panel.clientHeight > 0;
      if (vis && !this.visible) {
        this.refresh(true);
      }
      this.visible = vis;
    }).observe(this.panel);
    new ResizeObserver(onScroll).observe(byId('original'));
  }

  document(doc: DocumentInfo, page: number, pdf?: PdfDocument): void {
    const changed = doc.id !== this.doc?.id;
    if (changed) {
      this.job.abort();
      this.job = new AbortController();
      this.entries = [];
      this.ui.value = { kind: 'empty' };
      this.act.value = { id: null, n: 0 };
      this.panel.scrollTop = 0;
    }
    if (changed || page !== this.page) {
      this.picked = undefined;
    }
    this.doc = doc;
    this.page = page;
    this.pdf = pdf;
    if (changed && !pdf) {
      const init = m.initNonPdfDoc(doc);
      if (init.kind === 'book') {
        this.entries = init.entries;
        this.ui.value = { kind: 'book', chapters: init.chapters };
      } else if (init.kind === 'tree') {
        this.setTree(init.entries, false);
      } else {
        this.setStatus(init.text, { entry: init.start });
        this.entries = [init.start];
      }
    }
    if (this.panel.clientHeight) {
      this.refresh(changed);
    }
    this.schedule();
  }

  remember(destination: ContentsDestination): void {
    this.picked = {
      destination,
      scroll: this.paper.scrollTop,
      translation: this.translation.scrollTop
    };
    this.track(true);
  }

  private sink(pdf: PdfDocument): m.OutlineSink {
    return {
      status: (text, retry) => this.setStatus(text, retry ? { retry } : undefined),
      tree: (entries, gen = false) => this.setTree(entries, true, gen),
      offer: (detail, fail, connect) => this.setStatus(detail, { gen: { pdf, fail, connect } })
    };
  }
  private select(entry: ContentsEntry) {
    const [c, id] = [++this.choice, this.doc?.id];
    void this.go(entry)
      .then(ok => {
        if (ok && c === this.choice && id === this.doc?.id) {
          this.remember(entry);
        }
      })
      .catch(e => toast(message(e)));
  }
  private refresh(reveal: boolean) {
    if (this.pdf && this.ui.value.kind === 'empty') {
      void m.loadPdfOutline(this.pdf, this.doc!.id, this.job.signal, this.sink(this.pdf));
    }
    this.track(reveal);
  }
  private schedule() {
    if (!this.frame && this.panel.clientHeight) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.track(false);
      });
    }
  }
  private setTree(entries: ContentsEntry[], pdf: boolean, gen = false) {
    const { nodes, byId: map, parentIds } = m.buildTocTree(entries);
    this.entries = entries;
    this.act.value = { id: null, n: 0 };
    this.ui.value = {
      kind: 'tree',
      nodes,
      byId: map,
      pdf,
      gen,
      open: new Set(entries.length <= 45 ? parentIds : [])
    };
    this.track(true);
  }
  private setStatus(text: string, opts?: StatusOpts) {
    this.entries = [];
    this.act.value = { id: null, n: 0 };
    this.ui.value = { kind: 'status', text, ...opts };
  }
  private track(reveal: boolean) {
    if (!this.entries.length || !this.panel.clientHeight) {
      return;
    }
    const res = m.resolveActiveIndex(this.entries, {
      book: Boolean(this.doc?.book),
      pdf: Boolean(this.pdf),
      page: this.page,
      top: this.pdf ? this.pdfTop() + 0.002 : 0,
      paper: this.paper,
      orig: byId('original'),
      translation: this.translation,
      picked: this.picked
    });
    if (!res.kept) {
      this.picked = undefined;
    }
    if (!reveal && this.act.value.id === res.id) {
      return;
    }
    const v = this.ui.value;
    const parents = res.id !== null && v.kind === 'tree' ? (v.byId.get(res.id)?.parents ?? []) : [];
    if (v.kind === 'tree' && parents.some(k => !v.open.has(k))) {
      this.ui.value = { ...v, open: new Set([...v.open, ...parents]) };
    }
    this.act.value = { id: res.id, n: this.act.value.n + 1 };
  }
}
