import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { researchText } from '../research/labels.js';
import { GLYPH_PATHS, readerLabel as t } from '../ui.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { Btn } from './DocumentRow.js';
import * as fmt from './library-format.js';
import type { LibraryStore } from './library-store.js';

const C = {
  view: 'library-trash-view flex-1 min-h-0 flex flex-col overflow-hidden',
  head: 'library-trash-head flex items-center flex-wrap gap-2 pb-3 border-b border-line',
  list: 'library-trash-list flex-1 min-h-0 overflow-y-auto overscroll-contain [scrollbar-width:thin]',
  item: 'library-trash-item flex items-center justify-between gap-3 py-3 px-1 max-[520px]:flex-col max-[520px]:items-stretch max-[520px]:gap-2 [&+&]:border-t [&+&]:border-line',
  acts: 'library-trash-actions flex items-center flex-wrap gap-2 flex-none max-[520px]:justify-end',
  rest: `btn primary library-trash-restore ${fmt.MOB_BTN}`,
  purge: `${fmt.DANGER_BTN} library-trash-purge`
};

export function TrashView({ store }: { store: LibraryStore }) {
  const open = store.ui.value.trashOpen;
  const items = store.trashItems.value;
  const [confirming, setConfirming] = useState(false);
  const { busyKey, run } = fmt.useBusyAction();
  const emptyRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const refocus = useRef(false);

  useLayoutEffect(() => {
    if (!open) {
      setConfirming(false);
    } else if (confirming) {
      cancelRef.current?.focus({ preventScroll: true });
    } else if (refocus.current) {
      refocus.current = false;
      emptyRef.current?.focus({ preventScroll: true });
    }
  }, [open, confirming]);

  const cancel = () => {
    refocus.current = true;
    setConfirming(false);
  };
  const emptyOff = busyKey === 'empty';
  const onBack = () => store.toggleTrash(false);
  const onEmpty = () => run('empty', () => store.purgeTrash());
  return (
    <section class={C.view} hidden={!open} aria-label={t('Trash', '回收站')}>
      <div class={C.head}>
        <h3 class="m-0 me-auto text-base font-semibold text-desk-ink">
          {t(`Trash (${items.length})`, `回收站 (${items.length})`)}
        </h3>
        <Btn cls={`btn ${fmt.MOB_BTN}`} on={onBack}>
          {t('Back to Library', '返回资料库')}
        </Btn>
        {items.length > 0 && (
          <div
            class="library-trash-empty-wrap flex items-center flex-wrap gap-2"
            onKeyDown={e => confirming && fmt.onEsc(e, cancel)}
          >
            {confirming ? (
              <>
                <Btn cls={fmt.DANGER_BTN} off={emptyOff} on={onEmpty}>
                  {t('Confirm empty', '确认清空')}
                </Btn>
                <Btn elRef={cancelRef} cls={`btn ${fmt.MOB_BTN}`} off={emptyOff} on={cancel}>
                  {researchText.resourceCancel()}
                </Btn>
              </>
            ) : (
              <Btn elRef={emptyRef} cls={fmt.DANGER_BTN} on={() => setConfirming(true)}>
                {t('Empty Trash', '清空回收站')}
              </Btn>
            )}
          </div>
        )}
      </div>
      {!items.length ? (
        <p class="library-status">{t('Trash is empty.', '回收站为空。')}</p>
      ) : (
        <div class={C.list}>
          {items.map(it => {
            const busy = busyKey === it.docId;
            const detail = [fmt.formatDeletedAt(it.deletedAt), fmt.formatDeleteSummary(it.counts)]
              .filter(Boolean)
              .join(' · ');
            const onR = () => run(it.docId, () => store.restoreDoc(it.docId, false));
            const onP = () => run(it.docId, () => store.purgeTrash(it.docId));
            return (
              <div key={it.docId} class={C.item} data-doc-id={it.docId}>
                <div class="library-trash-main flex items-center gap-3 min-w-0 flex-1">
                  <SvgIcon
                    d={it.kind === 'web' ? GLYPH_PATHS.globe : GLYPH_PATHS.note}
                    size={18}
                    cls="text-muted"
                  />
                  <span class="library-row-text">
                    <strong>{it.title}</strong>
                    <small>{detail}</small>
                  </span>
                </div>
                <div class={C.acts}>
                  <Btn cls={C.rest} off={busy} on={onR}>
                    {t('Restore', '恢复')}
                  </Btn>
                  <Btn cls={C.purge} off={busy} on={onP}>
                    {t('Delete permanently', '永久删除')}
                  </Btn>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
