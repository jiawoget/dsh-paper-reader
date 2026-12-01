import { Fragment } from 'preact';
import { signal, type Signal } from '@preact/signals';
import type { PaperAnnotation } from '../shared/annotations.js';
import {
  ANNOTATION_COLORS,
  MARK_PILL,
  colorMeaning,
  filterAnnotations,
  hasActiveMarksFilter,
  highlightColorLabel,
  highlightName,
  readPagePoint,
  visibleQuote,
  type AnnotationFilter
} from './annotation-meta.js';
import { AnnotationEditorView, AnnotationPopover } from './annotation-popover.js';
import { AnnotationsStore, type AnnotationControls } from './annotations-store.js';
import { ReadingPackBar } from './reading-pack-bar.js';
import { byId, el, readerLabel as label, type ReaderPort } from './ui.js';
import { SvgIcon } from './ui-kit/icon.js';
import { mountIsland } from './ui-kit/mount.js';

export { readPagePoint };

const IC = {
  pin: 'm8 4 8 0-1 6 3 3v1H6v-1l3-3zM12 14v7',
  edit: 'M4 20h4l13-13-4-4L4 16zM14 6l4 4'
} as const;
const PILL = `${MARK_PILL} hover:bg-surface-tint`;
const KINDS = [
  ['all', 'All', '全部'],
  ['highlight', 'Highlights', '高亮'],
  ['pin', 'Page notes', '页边笔记']
] as const;

function emptyNoticeText(kind: AnnotationFilter['kind']): string {
  if (kind === 'all') {
    return label('Your highlights and page notes appear here.', '这里会显示高亮和页边笔记。');
  }
  return kind === 'pin'
    ? label('No page notes for this paper.', '本篇暂无页边笔记。')
    : label('No highlights for this paper.', '本篇暂无高亮。');
}

function MarksEntry({ note, store }: { note: PaperAnnotation; store: AnnotationsStore }) {
  const isPin = note.kind === 'pin';
  const extra =
    isPin && note.label !== 'Page note' && note.label !== '页边笔记' ? ' · ' + note.label : '';
  const fallback = note.label === 'Page note' ? label('Page note', '页边笔记') : note.label;
  const meta = isPin
    ? label('Page note', '页边笔记')
    : highlightName(note.color) + ' · ' + colorMeaning(note.color);
  return (
    <button
      type="button"
      class="annotation-entry grid gap-[5px] w-full text-start border-0 border-b border-solid border-line bg-transparent text-inherit [font:inherit] px-[2px] py-3 cursor-pointer hover:bg-surface-tint mobile:min-h-11 mobile:py-[9px]"
      data-id={note.id}
      onClick={e => store.open(note.id, e.currentTarget as HTMLElement, true)}
    >
      <span
        class="annotation-meta flex items-center flex-wrap gap-[5px] text-xs text-muted"
        data-color={isPin ? undefined : note.color}
      >
        <SvgIcon d={isPin ? IC.pin : IC.edit} size={14} />
        {meta + extra + (store.isDraft(note.id) ? label(' · Draft', ' · 草稿') : '')}
      </span>
      <strong class="line-clamp-3 break-words whitespace-pre-wrap" dir="auto">
        {note.text.trim() || visibleQuote(note) || fallback}
      </strong>
      {note.text && note.quote && (
        <span
          class="annotation-excerpt line-clamp-3 break-words whitespace-pre-wrap text-muted"
          dir="auto"
        >
          {visibleQuote(note)}
        </span>
      )}
    </button>
  );
}

function AnnotationsPanel(p: {
  store: AnnotationsStore;
  appSig: Signal<{ app: ReaderPort; tick: number } | null>;
  root: HTMLElement;
}) {
  const { store, appSig, root } = p;
  void store.version.value;
  const ed = store.editor.value;
  if (ed?.inRail) {
    return <AnnotationEditorView store={store} editor={ed} root={root} />;
  }
  const f = store.filter.value;
  const all = store.all();
  const items = filterAnnotations(all, f, visibleQuote);
  let lastPage = 0;

  return (
    <div class="annotation-index flex flex-col flex-auto min-h-full">
      <h2>{label('Marks', '标记')}</h2>
      <div
        class="annotation-filters flex items-center flex-wrap mt-[14px] mb-2 gap-1 mobile:my-2"
        role="group"
        aria-label={label('Filter marks', '筛选标记')}
      >
        {KINDS.map(([v, en, zh]) => (
          <button
            key={v}
            type="button"
            class={`annotation-filter ${PILL}`}
            data-filter={v}
            aria-pressed={f.kind === v ? 'true' : 'false'}
            onClick={() => store.setFilter({ kind: v })}
          >
            {label(en, zh)}
          </button>
        ))}
      </div>
      <div
        class="annotation-color-filters flex items-center flex-wrap mb-2 gap-1 mobile:my-2"
        role="group"
        aria-label={label('Filter by color', '按颜色筛选')}
        hidden={f.kind === 'pin'}
      >
        <button
          type="button"
          class={`annotation-color-filter ${PILL}`}
          data-color-filter="all"
          aria-pressed={f.color === 'all' ? 'true' : 'false'}
          onClick={() => store.setFilter({ color: 'all' })}
        >
          {label('All colors', '全部颜色')}
        </button>
        {ANNOTATION_COLORS.map(c => (
          <button
            key={c}
            type="button"
            class={`annotation-color-filter ${PILL}`}
            data-color={c}
            data-color-filter={c}
            aria-label={highlightColorLabel(c)}
            title={highlightColorLabel(c)}
            aria-pressed={f.color === c ? 'true' : 'false'}
            onClick={() => store.setFilter({ color: c })}
          >
            {colorMeaning(c)}
          </button>
        ))}
      </div>
      <input
        type="search"
        class="search annotation-search mb-3 text-[13px] mobile:min-h-11"
        aria-label={label('Filter marks by keyword', '按关键词筛选标记')}
        placeholder={label('Filter marks…', '按引文或备注筛选…')}
        value={f.query}
        onInput={e => store.setFilter({ query: (e.currentTarget as HTMLInputElement).value })}
      />
      <p class="annotation-error text-danger my-2 break-words" hidden={!store.problem}>
        {store.problem}
        {store.problem && (
          <>
            {' '}
            <button
              type="button"
              class="text-btn ms-2 mobile:min-w-11 mobile:min-h-11"
              onClick={() => void store.controls.refresh()}
            >
              {label('Retry', '重试')}
            </button>
          </>
        )}
      </p>
      <div class="annotation-groups flex-auto pb-[10px]">
        {items.map(note => {
          const showPage = lastPage !== note.page && !note.docId.startsWith('web-');
          if (showPage) {
            lastPage = note.page;
          }
          const heading =
            store.book?.sections[note.page - 1]?.title ||
            label('Page ' + note.page, '第 ' + note.page + ' 页');
          return (
            <Fragment key={note.id}>
              {showPage && <h3 class="annotation-page-title">{heading}</h3>}
              <MarksEntry note={note} store={store} />
            </Fragment>
          );
        })}
        {!items.length &&
          (all.length > 0 && hasActiveMarksFilter(f) ? (
            <div class="annotation-empty flex flex-col items-start gap-1">
              <p class="hint">
                {label('No marks match the current filter.', '没有符合当前筛选条件的标记。')}
              </p>
              <button
                type="button"
                class="text-btn mobile:min-w-11 mobile:min-h-11"
                onClick={store.resetFilters}
              >
                {label('Clear filters', '清除筛选')}
              </button>
            </div>
          ) : (
            <p class="hint">{emptyNoticeText(f.kind)}</p>
          ))}
      </div>
      {appSig.value && (
        <ReadingPackBar
          app={appSig.value.app}
          connected={Boolean(appSig.value.app.state.settings.vaultPath)}
          sticky
        />
      )}
    </div>
  );
}

export class AnnotationWorkspace extends AnnotationsStore {
  readonly root = el(
    'section',
    'annotation-workspace flex flex-col flex-auto min-h-full text-desk-ink min-w-0'
  );
  private readonly appSig = signal<{ app: ReaderPort; tick: number } | null>(null);

  constructor(controls: AnnotationControls) {
    super(controls);
    this.root.ariaLabel = label('Marks for this paper', '本篇标记');
    const popHost = el('div', 'contents');
    byId('reader').append(popHost);
    mountIsland(popHost, <AnnotationPopover store={this} />);
    mountIsland(this.root, <AnnotationsPanel store={this} appSig={this.appSig} root={this.root} />);
  }
  attach(parent: HTMLElement, app?: ReaderPort): void {
    if (this.root.parentElement !== parent) {
      parent.replaceChildren(this.root);
    }
    if (app) {
      this.appSig.value = { app, tick: (this.appSig.value?.tick ?? 0) + 1 };
    }
  }
  showList(): void {
    this.closeEditor(false);
    this.controls.showIndex();
  }
}
