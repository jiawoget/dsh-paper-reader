import { autoUpdate } from '@floating-ui/dom';
import type { ComponentChild } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import {
  ANNOTATION_COLORS,
  MARK_PILL,
  chipLabel,
  colorMeaning,
  colorName,
  highlightColorLabel,
  positionAnnotationPopover,
  visibleQuote
} from './annotation-meta.js';
import type { AnnotationEditorState, AnnotationsStore } from './annotations-store.js';
import { byId, message, readerLabel as label, removeLabel, toast } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';

const IC = {
  close: 'm6 6 12 12M18 6 6 18',
  arrow: 'M6 18 18 6M7 6h11v11',
  check: 'm4 12 5 5L20 6',
  book: 'M3 5q5-2 9 1 4-3 9-1v14q-5-2-9 1-4-3-9-1zM12 6v14'
} as const;
const C = {
  swatch: `annotation-swatch ${MARK_PILL}`,
  act: 'btn px-[7px] py-[5px] text-xs gap-1 whitespace-nowrap mobile:min-w-11 mobile:min-h-11',
  errBtn: 'text-btn ms-2 mobile:min-w-11 mobile:min-h-11',
  rm: 'text-btn annotation-remove ms-auto text-danger min-h-7 p-1 text-xs whitespace-nowrap rounded-sm hover:bg-danger-bg hover:no-underline focus-visible:bg-danger-bg focus-visible:no-underline mobile:min-w-11 mobile:min-h-11',
  acts: 'annotation-editor-actions flex items-center flex-wrap gap-x-[6px] gap-y-1 min-[701px]:max-[1380px]:[&_.btn_svg]:hidden',
  railActs:
    ' mobile:sticky mobile:bottom-0 mobile:z-[1] mobile:bg-paper mobile:pt-2 mobile:pb-[calc(8px+env(safe-area-inset-bottom))] mobile:border-0 mobile:border-t mobile:border-solid mobile:border-line',
  err: 'annotation-error text-danger my-2 break-words',
  pop: 'annotation-popover fixed z-[31] py-[13px] px-[15px] w-[min(292px,calc(100vw-16px))] max-h-[calc(100dvh-20px)] overflow-auto bg-surface-popover text-desk-ink rounded-md'
};

const Btn = (p: {
  cls: string;
  onClick: () => void;
  ariaLabel?: string;
  title?: string;
  children: ComponentChild;
}) => (
  <button type="button" class={p.cls} aria-label={p.ariaLabel} title={p.title} onClick={p.onClick}>
    {p.children}
  </button>
);

function EditorFeedback(p: {
  store: AnnotationsStore;
  ed: AnnotationEditorState;
  root?: HTMLElement;
}) {
  const { store, ed, root } = p;
  if (ed.confirmRemove) {
    const msg = ed.note.text.trim()
      ? label(
          'Remove this mark and its comment? Citations in your notes will still open its source.',
          '移除此标记及其备注？笔记中的引用仍可回到出处。'
        )
      : label(
          'Remove this mark? Citations in your notes will still open its source.',
          '移除此标记？笔记中的引用仍可回到出处。'
        );
    const doRm = () => void store.remove(ed.note, true, root).catch(e => toast(message(e)));
    return (
      <div class={C.err} role="alert">
        <p class="my-[5px]">{msg}</p>
        <Btn cls="btn mobile:min-w-11 mobile:min-h-11" onClick={doRm}>
          {label('Remove mark', '移除标记')}
        </Btn>
        <Btn cls={C.errBtn} onClick={() => store.requestRemove(false)}>
          {label('Keep mark', '保留标记')}
        </Btn>
      </div>
    );
  }
  if (!ed.error) {
    return <div class="annotation-error empty:hidden" role="alert" />;
  }
  return (
    <div class={C.err} role="alert">
      {ed.error}
      {ed.conflict && (
        <>
          <blockquote>{ed.conflict.text || label('Saved highlight', '已保存的高亮')}</blockquote>
          <Btn cls={C.errBtn} onClick={() => store.resolveConflict('saved')}>
            {label('Use saved version', '改用已保存版本')}
          </Btn>
          <Btn cls={C.errBtn} onClick={() => store.resolveConflict('draft')}>
            {label('Keep my draft', '保留我的草稿')}
          </Btn>
        </>
      )}
      {ed.deletedConflict && (
        <Btn cls={C.errBtn} onClick={() => store.resolveConflict('restore')}>
          {label('Restore as a new mark', '恢复为新标记')}
        </Btn>
      )}
    </div>
  );
}

export function AnnotationEditorView(p: {
  store: AnnotationsStore;
  editor: AnnotationEditorState;
  root?: HTMLElement;
}) {
  const { store, editor: ed, root } = p;
  const { note, inRail } = ed;
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const ta = textRef.current;
    if (ta) {
      ta.focus({ preventScroll: true });
      if (ed.selection) {
        ta.setSelectionRange(ed.selection[0], ed.selection[1]);
      }
    }
  }, [ed.token, ed.inRail]);

  const title = note.kind === 'pin' ? label('Page note', '页边笔记') : label('Highlight', '高亮');
  const closeLbl = label('Close mark', '关闭标记');
  const onSave = () => void store.saveEditor(true, root);
  const onCite = () => void store.citeActive(root).catch(e => toast(message(e)));
  const onLocate = () => void store.controls.locate(note).catch(e => toast(message(e)));
  const onDock = () => {
    const ta = textRef.current;
    store.dockEditor(ta ? [ta.selectionStart, ta.selectionEnd] : undefined);
  };

  return (
    <section class="annotation-editor text-desk-ink min-w-0" inert={ed.saving}>
      <header
        class={`annotation-heading flex items-center justify-between gap-2 flex-wrap ${inRail ? 'mb-[9px] mobile:mb-[6px]' : 'mb-[5px]'}`}
      >
        <h2>{title}</h2>
        <Btn
          cls="icon-btn mobile:min-w-11 mobile:min-h-11 mobile:h-11"
          ariaLabel={closeLbl}
          title={closeLbl}
          onClick={() => store.closeEditor(true, root)}
        >
          <SvgIcon d={IC.close} size={14} />
        </Btn>
      </header>
      <Btn
        cls="source-chip min-h-6 mobile:min-w-11 mobile:min-h-11 mobile:px-[10px]"
        onClick={onLocate}
      >
        <SvgIcon d={IC.arrow} size={14} />
        {chipLabel(note, Boolean(store.book))}
      </Btn>
      {note.quote && (
        <blockquote class="annotation-quote break-words whitespace-pre-wrap" dir="auto">
          {visibleQuote(note)}
        </blockquote>
      )}
      <label class={`field ${inRail ? 'my-3 mobile:my-2' : 'my-2'}`}>
        <span>{label('Comment', '备注')}</span>
        <textarea
          ref={textRef}
          class="annotation-text box-border w-full max-w-full resize-y [font:inherit] leading-[1.5] mobile:min-h-[60px]"
          rows={3}
          dir="auto"
          value={note.text}
          onInput={e => store.updateDraft({ text: (e.currentTarget as HTMLTextAreaElement).value })}
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              onSave();
            }
          }}
        />
      </label>
      {note.kind === 'highlight' && (
        <fieldset class="annotation-palette flex items-center flex-wrap p-0 border-0 my-3 gap-[5px] mobile:my-2">
          <legend class="mb-1">{label('Highlight color', '高亮颜色')}</legend>
          {ANNOTATION_COLORS.map(c => (
            <button
              key={c}
              type="button"
              class={C.swatch}
              data-color={c}
              title={highlightColorLabel(c)}
              aria-description={colorMeaning(c)}
              aria-pressed={note.color === c ? 'true' : 'false'}
              onClick={() => store.updateDraft({ color: c })}
            >
              {colorName(c)}
              <span class="annotation-swatch-role text-inherit font-normal" aria-hidden="true">
                {' · ' + colorMeaning(c)}
              </span>
            </button>
          ))}
        </fieldset>
      )}
      <EditorFeedback store={store} ed={ed} root={root} />
      <div class={inRail ? `${C.acts}${C.railActs}` : `${C.acts} [&_.btn_svg]:hidden`}>
        <Btn cls={`${C.act} primary`} onClick={onSave}>
          <SvgIcon d={IC.check} size={14} />
          {label('Save', '保存')}
        </Btn>
        <Btn cls={C.act} onClick={onCite}>
          <SvgIcon d={IC.arrow} size={14} />
          {label('Cite in Notes', '引用到笔记')}
        </Btn>
        <Btn cls={C.rm} onClick={() => store.requestRemove(true)}>
          {removeLabel()}
        </Btn>
      </div>
      {!inRail && (
        <div class="annotation-extras flex items-center justify-between gap-[10px] mt-2 flex-wrap">
          <Btn cls="text-btn mobile:min-w-11 mobile:min-h-11" onClick={onDock}>
            <SvgIcon d={IC.book} size={14} />
            {label('Open in Marks', '在标记中打开')}
          </Btn>
        </div>
      )}
    </section>
  );
}

export function AnnotationPopover({ store }: { store: AnnotationsStore }) {
  const ed = store.editor.value;
  const open = Boolean(ed && !ed.inRail);
  const popRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const pop = popRef.current;
    if (!open || !ed || !pop) {
      return;
    }
    const paper = byId('paperScroll');
    const reader = byId('reader');
    let dead = false;
    const update = () => {
      if (dead || !pop.isConnected) {
        return;
      }
      if (reader.dataset.notebookPose === 'sheet') {
        const ta = pop.querySelector<HTMLTextAreaElement>('textarea');
        store.dockEditor(ta ? [ta.selectionStart, ta.selectionEnd] : undefined);
        return;
      }
      const trig = store.triggerFor(ed.note.id);
      if (!trig?.isConnected) {
        return;
      }
      const pR = paper.getBoundingClientRect();
      const tR = trig.getBoundingClientRect();
      if (tR.bottom < pR.top || tR.top > pR.bottom) {
        store.closeEditor(false);
        return;
      }
      positionAnnotationPopover(trig, pop, paper, ed.note, () => dead);
    };
    const trig = store.triggerFor(ed.note.id);
    const stopAuto = trig ? autoUpdate(trig, pop, update) : undefined;
    if (!trig) {
      update();
    }
    const ac = new AbortController();
    const onDown = (e: PointerEvent) => {
      const node = e.target;
      const t = store.triggerFor(ed.note.id);
      if (node instanceof Node && !pop.contains(node) && !t?.contains(node)) {
        store.closeEditor(false);
      }
    };
    document.addEventListener('pointerdown', onDown, { capture: true, signal: ac.signal });
    window.addEventListener('resize', update, { signal: ac.signal });
    return () => {
      dead = true;
      stopAuto?.();
      ac.abort();
    };
  }, [open, ed?.token, store]);

  return (
    <section
      ref={popRef}
      class={C.pop}
      aria-label={label('Page note', '页边笔记')}
      hidden={!open}
      onKeyDown={e => {
        // COMPAT: Preserve IME Escape guard for both isComposing and keyCode 229.
        if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          store.closeEditor(true);
        }
      }}
    >
      {open && ed && <AnnotationEditorView store={store} editor={ed} />}
    </section>
  );
}
