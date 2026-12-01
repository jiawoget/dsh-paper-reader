import { useEffect, useRef } from 'preact/hooks';
import {
  ANNOTATION_COLORS,
  highlightColorLabel,
  highlightDotAriaLabel
} from '../annotation-colors.js';
import { chatSource } from '../selection-context.js';
import { moveMenuFocus } from '../shell-a11y.js';
import { byId, GLYPH_PATHS, message, readerLabel as label, toast, type Glyph } from '../ui.js';
import { bindPopoverLifecycle } from '../ui-kit/floating.js';
import { SvgIcon } from '../ui-kit/icon.js';
import type { ActiveSelection } from './card-preview.js';
import type { SelectionCardStore } from './card-store.js';
import { SelectionNoteActionButton } from './notes-view.js';

const MORE_ITEM_CLS =
  'selection-more-item flex items-center gap-2 w-full min-h-8 px-2.5 py-1.5 rounded-sm text-[13px] text-start mobile:min-h-11 mobile:px-3 mobile:py-2 mobile:text-sm';
const GROUP_CLS =
  'inline-flex items-stretch border border-line rounded-sm bg-paper overflow-hidden';
const DOT_CLS =
  'highlight-dot inline-grid place-items-center min-w-6 min-h-[31px] mobile:min-w-11 mobile:min-h-11 p-0 rounded-none bg-transparent hover:bg-lavender focus-visible:bg-lavender';
const MENU_CLS =
  'selection-more-menu [direction:ltr] fixed inset-auto m-0 p-[5px] min-w-[184px] max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-y-auto rounded-md bg-surface-popover text-desk-ink';

function languageCaption(narrow: boolean, comparing: boolean): string {
  if (!narrow) {
    return label('Open bilingual view', '打开双语对照');
  }
  return comparing ? label('Show original', '查看原文') : label('Show translation', '查看译文');
}

export function CardActionsBar({
  store,
  active
}: {
  store: SelectionCardStore;
  active: ActiveSelection;
}) {
  const { app, workspace, narrow, comparing } = store;
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLElement | null>(null);
  const ctlRef = useRef<ReturnType<typeof bindPopoverLifecycle> | null>(null);
  useEffect(() => {
    const btn = moreBtnRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) {
      return;
    }
    btn.popoverTargetElement = menu;
    btn.popoverTargetAction = 'toggle';
    const ctl = bindPopoverLifecycle(btn, menu, {
      placement: 'bottom-end',
      offset: 4,
      padding: 8,
      onOpen: () =>
        menu
          .querySelector<HTMLButtonElement>('button:not([hidden])')
          ?.focus({ preventScroll: true }),
      onKeyDown: e =>
        moveMenuFocus(
          Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not([hidden])')),
          e
        )
    });
    ctlRef.current = ctl;
    store.menuCtl = ctl;
    return () => {
      ctl.dispose();
      ctlRef.current = null;
      store.menuCtl = undefined;
    };
  }, [store]);

  const run = (fn: () => unknown) => () => {
    ctlRef.current?.close(false);
    void Promise.resolve(fn()).catch(e => toast(message(e)));
  };
  const moreItem = (text: string, fn: () => unknown, glyph: Glyph, extra = '', hint?: string) => (
    <button
      type="button"
      class={extra ? `${MORE_ITEM_CLS} ${extra}` : MORE_ITEM_CLS}
      title={hint}
      aria-description={hint}
      onClick={run(fn)}
    >
      <SvgIcon d={GLYPH_PATHS[glyph]} size={15} />
      <span>{text}</span>
    </button>
  );
  const ongoing = active.canContinue;
  const highlightHint = label(
    'Highlight only: mark passage in color without opening a note',
    '仅高亮：用颜色标记选段，不新建笔记'
  );
  const linkHint = label(
    'Insert citation link at cursor in Notes without creating a new note',
    '仅在笔记光标处插入引文链接，不新建独立笔记'
  );
  const askBtn = (
    <button
      type="button"
      class={ongoing ? 'btn selection-chat-action' : 'btn primary selection-chat-action'}
      aria-controls="passage-chat"
      aria-expanded={workspace === 'chat' ? 'true' : 'false'}
      onClick={e => {
        store.openWorkspace('chat', e.currentTarget as HTMLButtonElement);
        void active.chat.open('ask');
      }}
    >
      {ongoing ? label('Ask separately', '单独提问') : label('Ask AI', '提问')}
    </button>
  );
  const toggleLang = () =>
    app.showReadingSide?.(
      byId('reader').dataset.compactLanguage === 'translation' ? 'source' : 'translation'
    );

  return (
    <>
      <div class="card-actions">
        {app.saveHighlight && !active.hit.image && (
          <div
            class={`selection-highlight-group ${GROUP_CLS}`}
            role="group"
            aria-label={label('Highlight', '高亮')}
          >
            <button
              type="button"
              class="btn selection-highlight"
              title={highlightHint}
              aria-description={highlightHint}
              onClick={() =>
                void store.runAction('highlight', 'yellow').catch(e => toast(message(e)))
              }
            >
              <SvgIcon d={GLYPH_PATHS.edit} size={15} />
              {label('Highlight', '高亮')}
            </button>
            {ANNOTATION_COLORS.map(color => (
              <button
                key={color}
                type="button"
                class={DOT_CLS}
                data-color={color}
                aria-label={highlightDotAriaLabel(color)}
                title={label(
                  `${highlightColorLabel(color)}: highlight only`,
                  `${highlightColorLabel(color)}：仅高亮`
                )}
                onClick={() =>
                  void store.runAction('highlight', color).catch(e => toast(message(e)))
                }
              />
            ))}
          </div>
        )}
        {ongoing ? (
          <div
            class={`selection-chat-group ${GROUP_CLS}`}
            role="group"
            aria-label={label('Ask AI', '提问')}
          >
            <button
              type="button"
              class="btn primary"
              onClick={() =>
                void store
                  .open(
                    active.hit,
                    { source: chatSource(active.item), thread: ongoing.thread },
                    undefined,
                    ongoing
                  )
                  .catch(e => toast(message(e)))
              }
            >
              {label('Ask in this discussion', '接着问')}
            </button>
            {askBtn}
          </div>
        ) : (
          askBtn
        )}
        {!active.isRegion && (
          <SelectionNoteActionButton
            store={active.notes}
            controls="passage-notes"
            expanded={workspace === 'note'}
            onActivate={() => store.openWorkspace('note')}
          />
        )}
        <button
          ref={moreBtnRef}
          type="button"
          class="btn selection-more gap-1"
          aria-haspopup="true"
          aria-expanded="false"
          aria-controls="selectionMoreMenu"
        >
          <span>{label('More', '更多')}</span>
          <SvgIcon d={GLYPH_PATHS.next} size={12} cls="selection-more-chevron" />
        </button>
      </div>
      <nav
        ref={menuRef}
        id="selectionMoreMenu"
        class={MENU_CLS}
        popover="auto"
        aria-label={label('More selection actions', '更多选区操作')}
      >
        {active.term &&
          moreItem(label('Save word', '收藏词语'), () => store.runAction('saveWord'), 'star')}
        {!active.hit.image &&
          app.retranslateBlocks &&
          moreItem(
            label('Re-translate passage', '重译此段'),
            () => store.runAction('retranslate'),
            'refresh'
          )}
        {moreItem(
          label('Insert passage link', '引用到笔记'),
          () => store.runAction('insertLink'),
          'arrow',
          '',
          linkHint
        )}
        {moreItem(label('Locate', '定位选段'), () => store.runAction('locate'), 'pin')}
        <button
          type="button"
          class={`${MORE_ITEM_CLS} selection-language`}
          hidden={(!narrow && comparing) || Boolean(workspace)}
          onClick={run(toggleLang)}
        >
          <SvgIcon d={GLYPH_PATHS.columns} size={15} />
          <span>{languageCaption(narrow, comparing)}</span>
        </button>
      </nav>
    </>
  );
}
