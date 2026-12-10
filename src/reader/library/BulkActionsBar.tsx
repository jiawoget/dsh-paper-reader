import { CompareDocuments } from './CompareDocuments.js';
import { readerLabel as t } from '../ui.js';
import type { DocumentInfo } from '../../shared/types.js';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { filterTagStats } from '../../shared/tags.js';
import { researchText as T } from '../research/labels.js';
import { Btn } from './DocumentRow.js';
import { DANGER_BTN, MOB_BTN as M } from './library-format.js';
import type { LibraryStore } from './library-store.js';

const C = {
  bar: 'library-bulk-actions flex items-start flex-wrap gap-2 max-[520px]:gap-1 mt-2 max-[520px]:mt-1 px-3 py-2 max-[520px]:px-2 max-[520px]:py-1 border border-[var(--quote-border)] rounded-md bg-surface-tint',
  cnt: 'library-bulk-count px-2 py-1 rounded-pill bg-lavender text-purple text-xs font-semibold tabular-nums',
  mode: `library-bulk-mode-btn min-h-7 ${M} px-2 py-1 border-0 rounded-sm bg-transparent text-muted text-xs font-medium cursor-pointer aria-pressed:bg-paper aria-pressed:text-desk-ink aria-pressed:font-semibold aria-pressed:shadow-subtle`,
  inp: `search library-bulk-tag-in flex-[1_1_120px] min-h-8 ${M} px-2 py-1 text-[13px]`,
  chip: `library-bulk-chip inline-flex items-center gap-1 min-h-7 min-w-7 ${M} px-3 py-1 border border-line rounded-pill bg-paper text-desk-ink text-xs cursor-pointer hover:border-purple hover:bg-lavender hover:text-purple hover:font-semibold focus-visible:border-purple focus-visible:bg-lavender focus-visible:text-purple focus-visible:font-semibold aria-pressed:border-purple aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:font-semibold`,
  clr: `text-btn library-bulk-clear ms-auto max-[520px]:ms-0 min-h-7 ${M} px-2 py-1 text-xs`,
  modes: 'library-bulk-tag-modes inline-grid grid-cols-2 gap-1 p-1 rounded-sm bg-surface-sunken',
  form: 'library-bulk-tag-form flex items-center flex-wrap gap-2 min-w-0',
  chips: 'library-bulk-tag-chips flex flex-wrap gap-1 min-w-0 empty:hidden'
};

function BulkTagPanel(p: {
  store: LibraryStore;
  n: number;
  tagInRef: { current: HTMLInputElement | null };
  close: () => void;
}) {
  const { store, n, tagInRef, close } = p;
  const [tm, setTm] = useState<'add' | 'remove'>('add');
  const [tq, setTq] = useState('');
  const { busy } = store.ui.value;
  const sel = store.selectedTagStats.value;
  const selMap = new Map(sel.map(s => [s.tag.toLocaleLowerCase(), s.count]));
  const { items } = filterTagStats(tm === 'add' ? store.tagStats.value : sel, tq, 16);
  const ph = T.libraryTagInput();
  const onSub = (e: Event) => {
    e.preventDefault();
    if (!tq.trim()) {
      tagInRef.current?.focus();
    } else {
      void store.applyBulkTag(tq.trim(), tm, true);
    }
  };
  const modeOpts = [
    ['add', T.libraryAddMode()],
    ['remove', T.libraryRemoveMode()]
  ] as const;
  return (
    <div class="library-bulk-tag-panel grid gap-2 flex-[1_1_240px] min-w-0">
      <form class={C.form} onSubmit={onSub}>
        <div class={C.modes} role="group" aria-label={T.tagsHeading()}>
          {modeOpts.map(([m, lbl]) => (
            <button
              key={m}
              type="button"
              class={C.mode}
              data-mode={m}
              aria-pressed={tm === m ? 'true' : 'false'}
              disabled={busy}
              onClick={() => setTm(m)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <input
          ref={tagInRef}
          type="text"
          class={C.inp}
          maxLength={40}
          required
          value={tq}
          aria-label={ph}
          placeholder={ph}
          onInput={e => setTq((e.currentTarget as HTMLInputElement).value)}
        />
        <Btn type="submit" cls={`btn primary library-bulk-tag-apply ${M}`} off={busy}>
          {T.libraryApplyTag()}
        </Btn>
        <Btn cls={`btn library-bulk-tag-cancel ${M}`} off={busy} on={close}>
          {T.resourceCancel()}
        </Btn>
      </form>
      <div class={C.chips}>
        {!items.length && tm === 'remove' && !sel.length ? (
          <span class="hint">{T.libraryBulkNoTags()}</span>
        ) : (
          items.map(s => {
            const all = tm === 'add' && (selMap.get(s.tag.toLocaleLowerCase()) ?? 0) === n;
            let pr: 'true' | 'false' | undefined;
            if (tm === 'add') {
              pr = all ? 'true' : 'false';
            }
            return (
              <button
                key={s.tag}
                type="button"
                class={C.chip}
                data-tag={s.tag}
                disabled={busy}
                aria-pressed={pr}
                onClick={() => void store.applyBulkTag(s.tag, tm, false)}
              >
                <span>{all ? `✓ ${s.tag}` : s.tag}</span>
                {s.count > 0 && <span class="text-[11px] text-muted tabular-nums">{s.count}</span>}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

export function BulkActionsBar({ store, hidden }: { store: LibraryStore; hidden: boolean }) {
  const [collection, setCollection] = useState('');
  const [pair, setPair] = useState<[DocumentInfo, DocumentInfo] | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const tagInRef = useRef<HTMLInputElement | null>(null);
  const n = store.selectedIds.value.size;
  const { bulkMode: mode, busy } = store.ui.value;
  const off = hidden || !n;
  useLayoutEffect(() => {
    if (!off && mode === 'confirm-delete') {
      cancelRef.current?.focus({ preventScroll: true });
    } else if (!off && mode === 'tag') {
      tagInRef.current?.focus();
    }
  }, [off, mode]);

  const close = () => store.patch({ bulkMode: 'idle' });
  const setMode = (bulkMode: 'tag' | 'confirm-delete') => () => store.patch({ bulkMode });
  return (
    <div class={C.bar} role="region" aria-label={T.libraryBulkBar()} hidden={off}>
      {pair && <CompareDocuments docs={pair} close={() => setPair(null)} />}
      {!off && <span class={C.cnt}>{T.triageSelectedCount(n)}</span>}
      {!off && mode === 'confirm-delete' && (
        <>
          <Btn
            cls={`${DANGER_BTN} library-bulk-del-confirm`}
            off={busy}
            on={() => void store.confirmBulkDelete()}
          >
            {T.libraryConfirmDeleteN(n)}
          </Btn>
          <Btn elRef={cancelRef} cls={`btn library-bulk-del-cancel ${M}`} off={busy} on={close}>
            {T.resourceCancel()}
          </Btn>
        </>
      )}
      {!off && mode === 'collection' && (
        <form
          onSubmit={e => {
            e.preventDefault();
            void store.addToCollection(collection);
          }}
        >
          <label>
            {t('Collection name', '集合名称')}{' '}
            <input
              required
              maxLength={28}
              list="library-collections"
              value={collection}
              onInput={e => setCollection(e.currentTarget.value)}
            />
          </label>
          <datalist id="library-collections">
            {store.topics.value
              .filter(topic => topic.tag.startsWith('collection:'))
              .map(topic => (
                <option key={topic.id} value={topic.name} />
              ))}
          </datalist>
          <button type="submit" class="btn" disabled={busy || !collection.trim()}>
            {t('Add selected', '添加所选文章')}
          </button>
          <Btn cls="btn" off={busy} on={close}>
            {T.resourceCancel()}
          </Btn>
        </form>
      )}
      {!off && mode === 'tag' && (
        <BulkTagPanel store={store} n={n} tagInRef={tagInRef} close={close} />
      )}
      {!off && mode === 'idle' && (
        <>
          <Btn cls={`btn library-bulk-tag-btn ${M}`} off={busy} on={setMode('tag')}>
            {T.libraryAddTag()}
          </Btn>
          <Btn cls="btn" off={busy} on={() => store.patch({ bulkMode: 'collection' })}>
            {t('Add to collection', '加入集合')}
          </Btn>
          {n === 2 && (
            <Btn
              cls="btn"
              off={busy}
              on={() => {
                const docs = store.docs.peek().filter(doc => store.selectedIds.peek().has(doc.id));
                if (docs.length === 2) {
                  setPair([docs[0], docs[1]]);
                }
              }}
            >
              {t('Compare papers', '对照阅读')}
            </Btn>
          )}
          <Btn cls={`btn library-bulk-review-btn ${M}`} off={busy} on={store.openReview}>
            {T.libraryOpenReview()}
          </Btn>
          <Btn cls={`${DANGER_BTN} library-bulk-del-btn`} off={busy} on={setMode('confirm-delete')}>
            {T.libraryDeleteN(n)}
          </Btn>
          <Btn cls={C.clr} off={busy} on={store.clearSelection}>
            {T.triageClearSel()}
          </Btn>
        </>
      )}
    </div>
  );
}
