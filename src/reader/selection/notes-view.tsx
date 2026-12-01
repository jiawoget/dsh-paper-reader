import { useLayoutEffect, useRef } from 'preact/hooks';
import { MarkdownBody } from '../chat/markdown-body.js';
import { GLYPH_PATHS, readerLabel as label } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import type { NoteDraft, SelectionNotesStore } from './notes-store.js';

function saveCaption(draft: NoteDraft): string {
  if (draft.saving) {
    return label('Saving…', '保存中…');
  }
  return draft.text.trim() ? label('Save note', '保存笔记') : label('Save quote', '保存引文');
}

function handleEditorKeyDown(event: KeyboardEvent, store: SelectionNotesStore): void {
  if (event.isComposing) {
    return;
  }
  if (event.key === 'Tab') {
    store.captureCaret();
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  if (!mod) {
    return;
  }
  if (event.key === 'Enter') {
    event.preventDefault();
    void store.save();
    return;
  }
  const key = event.key.toLowerCase();
  if (key === 'z' && !event.shiftKey && store.stepHistory('undo')) {
    event.preventDefault();
  } else if (((key === 'z' && event.shiftKey) || key === 'y') && store.stepHistory('redo')) {
    event.preventDefault();
  }
}

export function SelectionNoteActionButton(p: {
  store: SelectionNotesStore;
  expanded?: boolean;
  controls?: string;
  onActivate?: () => void;
}) {
  void p.store.rev.value;
  const count = p.store.saved().length;
  const hint = label(
    'New note: create or edit a note linked to this passage',
    '新建笔记：创建或编辑关联到该选段的笔记'
  );
  return (
    <button
      type="button"
      class="btn selection-note-action"
      title={hint}
      aria-description={hint}
      aria-controls={p.controls}
      aria-expanded={p.expanded}
      onClick={() => {
        p.onActivate?.();
        void p.store.show();
      }}
    >
      <SvgIcon d={GLYPH_PATHS.note} size={14} />
      {count ? label(`Notes (${count})`, `笔记（${count}）`) : label('Write note', '记笔记')}
    </button>
  );
}

function DraftEditor({ store, draft }: { store: SelectionNotesStore; draft: NoteDraft }) {
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef<NoteDraft | null>(null);
  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) {
      return;
    }
    if (draftRef.current !== draft) {
      draftRef.current = draft;
      el.value = draft.text;
      el.setSelectionRange(draft.start, draft.end);
    }
    const onSel = () => store.captureCaret();
    el.addEventListener('selectionchange', onSel);
    return () => el.removeEventListener('selectionchange', onSel);
  }, [store, draft]);

  const remember = () => store.captureCaret();
  const caption = draft.base
    ? label('Edit note', '编辑笔记')
    : label('New note (linked to passage)', '新建笔记（关联此选段）');
  const latest = draft.conflict?.latest;
  const keepLabel = latest
    ? label('Keep my draft', '保留我的草稿')
    : label('Keep as a new note', '另存为新笔记');
  return (
    <>
      <label class="selection-note-field grid gap-[5px]">
        <span class="text-xs font-semibold">{caption}</span>
        <textarea
          ref={editorRef}
          rows={3}
          aria-label={label('Your note', '笔记内容')}
          placeholder={label(
            'Write a thought or save the paper quotation.',
            '记录想法，或直接保存所选引文。'
          )}
          disabled={Boolean(draft.saving)}
          onSelect={remember}
          onKeyUp={remember}
          onPointerUp={remember}
          onBlur={e => store.captureCaret(e.currentTarget)}
          onInput={e => {
            const target = e.currentTarget as HTMLTextAreaElement;
            store.onInput(target.value, target.selectionStart, target.selectionEnd);
          }}
          onKeyDown={e => handleEditorKeyDown(e, store)}
        />
      </label>
      <div class="selection-problem mt-1.5" role="alert" hidden={!draft.error}>
        {draft.error}
        {draft.conflict && (
          <>
            {latest && (
              <>
                <blockquote>{latest.text}</blockquote>
                <button type="button" class="text-btn" onClick={() => store.clearDraft()}>
                  {label('Use saved note', '采用已保存版本')}
                </button>
              </>
            )}
            <button type="button" class="text-btn" onClick={() => store.keepDraft()}>
              {keepLabel}
            </button>
          </>
        )}
      </div>
      <div class="selection-note-footer">
        <button
          type="button"
          class="text-btn"
          disabled={Boolean(draft.saving)}
          onClick={() => store.clearDraft()}
        >
          {label('Cancel', '取消')}
        </button>
        <button
          type="button"
          class="btn primary"
          disabled={Boolean(draft.saving || draft.conflict)}
          onClick={() => void store.save()}
        >
          {saveCaption(draft)}
        </button>
      </div>
    </>
  );
}

export function SelectionNotesView({ store, id }: { store: SelectionNotesStore; id?: string }) {
  void store.rev.value;
  const rootRef = useRef<HTMLElement | null>(null);
  const saved = store.saved();
  const draft = store.state.draft;
  useLayoutEffect(() => {
    const el = rootRef.current;
    const editor = el?.querySelector<HTMLTextAreaElement>('textarea') ?? null;
    store.setDomRefs(el, editor);
  });
  const savedBanner = saved.some(note => note.id === store.state.lastSaved)
    ? label('Note saved.', '笔记已保存。')
    : '';
  return (
    <section
      ref={rootRef}
      id={id}
      class="selection-notes"
      aria-label={label('Notes for this selection', '当前选区笔记')}
      tabIndex={-1}
      hidden={!saved.length && !draft}
    >
      <div class="selection-note-list">
        {saved.length > 0 && (
          <>
            <div class="saved-note-heading text-success">
              <SvgIcon d={GLYPH_PATHS.check} size={14} />
              <h3>
                {saved.length === 1
                  ? label('Saved note', '已保存的笔记')
                  : label('Saved notes', '已保存的笔记')}
              </h3>
            </div>
            {saved.map(note => (
              <article
                key={note.id}
                class="selection-saved-note grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 py-2"
                data-note-id={note.id}
              >
                <MarkdownBody className="selection-prose" text={note.text} />
                <button
                  type="button"
                  class="text-btn"
                  disabled={Boolean(draft)}
                  onClick={() => store.begin(note)}
                >
                  <SvgIcon d={GLYPH_PATHS.edit} size={14} />
                  {label('Edit', '编辑')}
                </button>
              </article>
            ))}
          </>
        )}
      </div>
      <div class="selection-note-editor">
        {draft ? (
          <DraftEditor key={draft.createId} store={store} draft={draft} />
        ) : (
          saved.length > 0 && (
            <div class="selection-note-footer">
              <span class="selection-status text-success text-xs" role="status">
                {savedBanner}
              </span>
              <button type="button" class="text-btn" onClick={() => store.begin()}>
                <SvgIcon d={GLYPH_PATHS.plus} size={14} />
                {label('Add another note', '再记一条')}
              </button>
            </div>
          )
        )}
      </div>
    </section>
  );
}
