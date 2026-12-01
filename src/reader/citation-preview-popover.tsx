import type { ReadonlySignal } from '@preact/signals';
import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { OpenDocument } from '../shared/types.js';
import {
  bibliography,
  type BibliographyEntry as Entry,
  type CitationGroup,
  type ReferencePaper
} from './bibliography.js';
import { api, copyText, message, readerLabel as t, safeWeb, toast } from './ui.js';
import { mountIsland } from './ui-kit/mount.js';

export type CitationActions = {
  jumpToPage(page: number): void | Promise<void>;
  openDocument(opened: OpenDocument): Promise<void>;
};
export type CitationTarget = { node: HTMLElement; group: CitationGroup };
export type PopoverModel = { target: CitationTarget; paper: ReferencePaper };
type BibState = { paper: ReferencePaper; index?: ReadonlyMap<number, Entry> };
type Props = {
  state: ReadonlySignal<PopoverModel | null>;
  popupRef: RefObject<HTMLDivElement | null>;
  actions?: CitationActions;
  onDismiss: () => void;
  onHover: (inside: boolean) => void;
};

const BTN =
  'btn min-h-7 py-1 px-2 text-xs mobile:min-w-11 mobile:min-h-11 mobile:px-2.5 mobile:py-1.5';
const LI = 'flex gap-2 wrap-anywhere';
const LI_SEP = 'flex gap-2 wrap-anywhere mt-2 pt-2 border-t border-line';
const authorsOf = (s?: string) => {
  const p = s?.split(/\s*,\s*|\s+and\s+|\s*&\s*/iu).filter(x => x.trim());
  return p && p.length >= 3 ? `${p[0].trim()} et al.` : s;
};
const urlOf = (r: Entry) =>
  safeWeb(
    (r.arxivId ? `https://arxiv.org/pdf/${r.arxivId}.pdf` : r.url) ??
      (r.doi ? `https://doi.org/${r.doi}` : undefined)
  );

function EntryActions(p: { rec: Entry; actions?: CitationActions; onDismiss: () => void }) {
  const [copied, setCopied] = useState(false);
  const [opening, setOpening] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const url = urlOf(p.rec);
  const copy = async () => {
    if (!(await copyText(p.rec.entry))) {
      toast(t('Copy was blocked by this browser.', '浏览器阻止了复制。'));
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  const open = async () => {
    setOpening(true);
    try {
      await p.actions!.openDocument(await api('web.open', { url: url! }));
      p.onDismiss();
    } catch (err) {
      setOpening(false);
      toast(message(err), {
        label: t('Open in browser', '在浏览器中打开'),
        run: () => window.open(url!, '_blank', 'noopener')
      });
    }
  };
  const jump = () => {
    p.onDismiss();
    void Promise.resolve(p.actions!.jumpToPage(p.rec.page!)).catch(e => toast(message(e)));
  };
  return (
    <div class="citation-actions flex flex-wrap gap-1 mt-1">
      {p.rec.page && p.actions && (
        <button type="button" class={BTN} onClick={jump}>
          {t(`Jump to References (p. ${p.rec.page})`, `跳至参考文献 (第 ${p.rec.page} 页)`)}
        </button>
      )}
      <button type="button" class={BTN} onClick={() => void copy()}>
        {copied ? t('Copied', '已复制') : t('Copy', '复制')}
      </button>
      {url && p.actions && (
        <button type="button" class={BTN} disabled={opening} onClick={() => void open()}>
          {opening ? t('Opening…', '正在打开…') : t('Open / Import', '打开 / 导入')}
        </button>
      )}
    </div>
  );
}

function CitationPreviewPopover(p: Props) {
  const model = p.state.value;
  const paper = model?.paper;
  const [res, setRes] = useState<BibState | null>(null);
  const resRef = useRef(res);
  resRef.current = res;
  useEffect(() => {
    if (!paper || (resRef.current?.paper === paper && resRef.current.index)) {
      return;
    }
    let dead = false;
    void bibliography(paper).then(
      index => !dead && setRes({ paper, index }),
      () => !dead && setRes({ paper })
    );
    return () => {
      dead = true;
    };
  }, [paper, model?.target]);
  useLayoutEffect(() => {
    const popup = p.popupRef.current;
    if (!model || !popup || !model.target.node.isConnected) {
      return;
    }
    const r = model.target.node.getBoundingClientRect();
    const { width, height } = popup.getBoundingClientRect();
    const above = r.top - height - 7;
    const top =
      r.bottom + height + 8 > innerHeight && above >= 8
        ? above
        : Math.min(r.bottom + 6, innerHeight - height - 8);
    popup.style.cssText = `left:${Math.max(8, Math.min(r.left, innerWidth - width - 8))}px;top:${Math.max(8, top)}px`;
  }, [model, res, p.popupRef]);
  const cur = paper && res?.paper === paper ? res : null;
  const title = t(
    model?.target.group.numbers.length === 1 ? 'Reference' : 'References',
    '参考文献'
  );
  const status = cur
    ? t('Could not read the bibliography.', '无法读取参考文献列表。')
    : t('Looking up the bibliography…', '正在查找参考文献…');
  return (
    <div
      id="paper-citation-preview"
      ref={p.popupRef}
      role="dialog"
      aria-label={t('Reference details', '参考文献详情')}
      class="citation-preview"
      hidden={!model}
      onPointerEnter={() => p.onHover(true)}
      onPointerLeave={() => p.onHover(false)}
    >
      {model && (
        <>
          <header>{title}</header>
          {cur?.index ? (
            <ul class="m-0 p-0 list-none">
              {model.target.group.numbers.map((num, idx) => {
                const rec = cur.index!.get(num);
                const meta = [authorsOf(rec?.authors), rec?.year].filter(Boolean).join(' · ');
                const body =
                  rec?.title ??
                  rec?.entry ??
                  t('No matching bibliography entry.', '未找到对应的参考文献条目。');
                return (
                  <li key={`${model.target.group.text}-${num}`} class={idx ? LI_SEP : LI}>
                    <span class="flex-none text-purple font-semibold tabular-nums">[{num}]</span>
                    <div class="flex flex-col gap-1 min-w-0 flex-1">
                      <span class={rec?.title ? 'citation-title' : 'text-desk-ink'}>{body}</span>
                      {meta && <div class="text-muted text-xs">{meta}</div>}
                      {rec && (
                        <EntryActions rec={rec} actions={p.actions} onDismiss={p.onDismiss} />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p class="m-0 p-0 text-desk-ink">{status}</p>
          )}
        </>
      )}
    </div>
  );
}

export function mountCitationPopover(props: Props): () => void {
  const root = document.getElementById('citationPreviewRoot') ?? document.createElement('div');
  if (!root.isConnected) {
    Object.assign(root, { id: 'citationPreviewRoot', className: 'contents' });
    document.body.append(root);
  }
  return mountIsland(root, <CitationPreviewPopover {...props} />);
}
