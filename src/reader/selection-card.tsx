import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { enhanceCitationProse } from './citation-registry.js';
import { CardActionsBar } from './selection/card-actions.js';
import { excerpt, type ActiveSelection, type CardPreviewData } from './selection/card-preview.js';
import { SelectionCardStore } from './selection/card-store.js';
import { SelectionChatView } from './selection/chat-view.js';
import { SelectionNotesView } from './selection/notes-view.js';
import { byId, GLYPH_PATHS, readerLabel as label, type ReaderPort } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

function cardTitle(active: ActiveSelection): string {
  if (active.term) {
    return active.item.selection;
  }
  if (active.hit.image) {
    return excerpt(active.item.selection, 68);
  }
  if (active.sourceMode) {
    return label('Passage translation', '选段译文');
  }
  return active.hit.side === 'translation'
    ? label('Selected translation', '所选译文')
    : label('Selected passage', '所选原文');
}

function pageLocation(app: ReaderPort, active: ActiveSelection): string {
  const { hit } = active;
  const prefix = label(`Page ${hit.page} · `, `第 ${hit.page} 页 · `);
  if (
    app.doc.kind === 'web' ||
    hit.label.startsWith(prefix) ||
    hit.label.startsWith(`Page ${hit.page} · `)
  ) {
    return hit.label;
  }
  return prefix + hit.label;
}

function PassagePreview({ text, hidden }: { text: string; hidden: boolean }) {
  const [open, setOpen] = useState(false);
  const quoteRef = useRef<HTMLQuoteElement | null>(null);
  const short = excerpt(text, 100);
  const display = open ? text : short;
  useEffect(() => setOpen(false), [text]);
  useLayoutEffect(() => {
    const q = quoteRef.current;
    if (q) {
      q.textContent = display;
      enhanceCitationProse(q);
    }
  }, [display]);
  const toggleLabel = open ? label('Show less', '收起') : label('Show full passage', '展开全文');
  return (
    <div class="selection-excerpt" hidden={hidden}>
      <blockquote ref={quoteRef} id="selection-passage" dir="auto">
        {display}
      </blockquote>
      {short !== text && (
        <button
          type="button"
          class="selection-disclosure grid place-items-center w-6 h-6 mobile:w-11 mobile:h-11 rounded-sm text-purple hover:bg-lavender"
          aria-controls="selection-passage"
          aria-expanded={open ? 'true' : 'false'}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={() => setOpen(v => !v)}
        >
          <SvgIcon d={GLYPH_PATHS.next} size={14} />
        </button>
      )}
    </div>
  );
}

function CounterpartPreview({
  data,
  onFocusLost
}: {
  data: CardPreviewData;
  onFocusLost: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const proseRef = useRef<HTMLParagraphElement | null>(null);
  useLayoutEffect(() => {
    const p = proseRef.current;
    if (p && data.text) {
      p.textContent = data.text;
      enhanceCitationProse(p);
    }
  }, [data.text, data.inline, data.isContext]);
  useLayoutEffect(() => {
    if (hostRef.current?.contains(document.activeElement)) {
      onFocusLost();
    }
  }, [data]);
  const prose = data.text && (
    <p
      ref={proseRef}
      class={data.isContext ? 'selection-context' : 'meaning'}
      dir="auto"
      lang={data.lang}
    >
      {data.text}
    </p>
  );
  return (
    <div ref={hostRef} class="passage-counterpart" aria-live="polite">
      {data.unchanged && (
        <p class="selection-context">
          {label('This term is unchanged in the other language.', '该术语在译文中保持原样。')}
        </p>
      )}
      {data.text &&
        (data.inline ? (
          <>
            {data.showTag && <span class="tag">{data.tag}</span>}
            {prose}
          </>
        ) : (
          <details class="selection-counterpart my-[5px] text-purple text-xs">
            <summary class="w-fit min-h-6 py-0.5 mobile:min-h-11 mobile:py-[11px] cursor-pointer">
              {data.tag}
            </summary>
            {prose}
          </details>
        ))}
      {data.statusMessage && <p class="selection-context">{data.statusMessage}</p>}
      {Boolean(data.statusActions?.length) && (
        <div class="selection-recovery">
          {data.statusActions!.map(a => (
            <button key={a.label} type="button" class="text-btn" onClick={() => void a.run()}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SelectionCardView({ store }: { store: SelectionCardStore }) {
  void store.rev.value;
  const active = store.active;
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      return;
    }
    store.fit();
    if (store.focusTitlePending && titleRef.current) {
      store.focusTitlePending = false;
      titleRef.current.focus({ preventScroll: true });
    }
    const main = mainRef.current;
    if (!main) {
      return;
    }
    const ro = new ResizeObserver(() => store.fit());
    ro.observe(main);
    return () => ro.disconnect();
  }, [active, store]);
  if (!active) {
    return null;
  }
  if (active.isRegion) {
    return <SelectionChatView store={active.chat} onClose={() => store.close(true, true)} />;
  }
  const dismissLabel = store.workspace
    ? label('Close passage workspace', '收起选段工具')
    : label('Close selection', '关闭选区');
  return (
    <>
      <section ref={mainRef} class="selection-main">
        <header class="word-head">
          <div class="selection-heading flex-1 min-w-0">
            <h2 ref={titleRef} dir="auto" tabIndex={-1}>
              {cardTitle(active)}
            </h2>
            <div class="selection-location">{pageLocation(store.app, active)}</div>
          </div>
          <button
            type="button"
            class="icon-btn"
            aria-label={dismissLabel}
            title={dismissLabel}
            onClick={() => store.dismiss(true)}
          >
            <SvgIcon d={GLYPH_PATHS.close} size={15} />
          </button>
        </header>
        <div class="selection-body">
          <div class="selection-reading-preview">
            {!active.term && (
              <PassagePreview
                text={active.item.selection}
                hidden={active.sourceMode && !active.hit.image}
              />
            )}
            <CounterpartPreview
              data={active.preview}
              onFocusLost={() => titleRef.current?.focus({ preventScroll: true })}
            />
          </div>
          <CardActionsBar store={store} active={active} />
        </div>
      </section>
      <SelectionNotesView store={active.notes} id="passage-notes" />
      <SelectionChatView
        store={active.chat}
        onClose={() => store.leaveTool()}
        onEditNote={() => store.openWorkspace('note')}
      />
    </>
  );
}

export class SelectionCard extends SelectionCardStore {
  constructor(app: ReaderPort) {
    super(app);
    mountIsland(byId('card'), <SelectionCardView store={this} />);
  }
}
