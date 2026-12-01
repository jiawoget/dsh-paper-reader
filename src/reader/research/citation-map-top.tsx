import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { readerLabel as t } from '../ui.js';
import { clipText, CM_CAP, CM_DIR_TEXT, CM_DIRS, yn } from './citation-edge-list.js';
import type { CitationMapStore } from './citation-map-state.js';
import { researchText } from './labels.js';
import { formatDegradedSources } from './paper-intake.js';
import { PaperPicker } from './paper-picker.js';

export const CM_PRESSED =
  'aria-pressed:bg-lavender aria-pressed:text-purple aria-pressed:border-[var(--quote-border)] aria-pressed:font-semibold';

export function CitationMapTop({ store }: { store: CitationMapStore }) {
  const s = store.ui.value;
  const step = store.currentStep();
  const nodes = step?.result.nodes ?? [];
  const seedWrapRef = useRef<HTMLDivElement>(null);
  const pickerHostRef = useRef<HTMLSpanElement>(null);
  const pickerRef = useRef<PaperPicker | null>(null);
  const crumbsRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const host = pickerHostRef.current;
    const picker = new PaperPicker({
      docs: () => store.ui.value.docs,
      selectedDocId: () => store.ui.value.seedDocId,
      currentReadingDocId: () => store.shell?.activeDocId() || '',
      ariaLabel: t('Choose library seed paper', '选择本地种子文献'),
      pickerClass: 'pp-picker cm-seed-picker',
      searchClass: 'pp-search cm-seed-search',
      listClass: 'pp-list cm-seed-list',
      optionClass: 'cm-seed-opt',
      onSelectDoc: d => {
        store.patch({ seedDocId: d.id, seedQuery: '', seedPickerOpen: false });
        void store.exploreSeed(store.currentStep()?.direction ?? 'later', d.id, '');
      },
      onClose: refocus => store.closeSeedPicker(refocus)
    });
    pickerRef.current = picker;
    host?.replaceChildren(picker.root);
    const onOutside = (ev: Event) => {
      const outside = !(ev.target instanceof Node && seedWrapRef.current?.contains(ev.target));
      if (store.ui.value.seedPickerOpen && seedWrapRef.current && outside) {
        store.closeSeedPicker(false);
      }
    };
    document.addEventListener('pointerdown', onOutside);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      picker.dispose();
      pickerRef.current = null;
      host?.replaceChildren();
    };
  }, [store]);

  useEffect(() => {
    if (s.seedPickerOpen) {
      pickerRef.current?.open();
    } else {
      pickerRef.current?.close();
    }
  }, [s.seedPickerOpen]);
  useEffect(() => pickerRef.current?.refresh(), [s.docs, s.seedDocId]);
  useEffect(() => {
    if (crumbsRef.current) {
      crumbsRef.current.scrollLeft = crumbsRef.current.scrollWidth;
    }
  }, [s.trail.length]);

  const seedTitle = store.activeSeedTitle();
  const capText = step
    ? t(`${nodes.length} / ${CM_CAP}`, `${nodes.length} / ${CM_CAP} 篇`)
    : t(`Cap ${CM_CAP}`, `上限 ${CM_CAP}`);
  const mobTab = `btn cm-mobile-tab flex-1 ${CM_PRESSED}`;

  return (
    <div
      class="cm-top max-[700px]:flex max-[700px]:flex-col"
      data-search-open={yn(s.mobileSearchOpen)}
    >
      <form
        class={`cm-bar flex items-center flex-wrap gap-2 px-3 py-2 max-[700px]:order-2 max-[700px]:px-2 max-[700px]:py-1.5 max-[700px]:border-t max-[700px]:border-line ${s.mobileSearchOpen ? '' : 'max-[700px]:hidden'}`}
        onSubmit={ev => {
          ev.preventDefault();
          void store.exploreSeed('later');
        }}
      >
        <div
          ref={seedWrapRef}
          class="cm-seed-wrap relative inline-flex items-center flex-[0_1_auto] min-w-0 max-w-[280px] max-[700px]:max-w-full max-[700px]:flex-[1_1_100%]"
        >
          <div class="cm-seed-pill inline-flex items-center gap-2 min-w-0 max-w-full py-1 ps-3 pe-1 border border-line rounded-pill bg-surface-sunken">
            <span
              class="cm-seed-title text-xs font-semibold text-desk-ink whitespace-nowrap overflow-hidden text-ellipsis"
              title={seedTitle}
            >
              {clipText(seedTitle, 26)}
            </span>
            <button
              type="button"
              class="btn cm-seed-change flex-none min-[701px]:min-h-6 px-3 py-1 rounded-pill text-xs text-purple motion-safe:transition-colors motion-safe:duration-150"
              aria-label={t('Change library seed paper', '切换本地种子文献')}
              aria-haspopup="dialog"
              aria-expanded={yn(s.seedPickerOpen)}
              onClick={() => store.patch({ seedPickerOpen: !s.seedPickerOpen })}
            >
              {t('Change', '切换')}
            </button>
          </div>
          <span ref={pickerHostRef} class="contents" />
        </div>
        <input
          type="search"
          class="search cm-seed-input flex-1 min-w-[150px] min-[701px]:min-h-8 px-3 py-1 text-xs max-[700px]:min-w-[120px] max-[700px]:flex-[1_1_140px]"
          value={s.seedQuery}
          aria-label={t('Seed DOI, arXiv ID, or title', '输入种子 DOI、arXiv ID 或标题')}
          placeholder={t('DOI, arXiv ID, or title…', '输入 DOI、arXiv ID 或标题…')}
          onInput={ev => store.patch({ seedQuery: ev.currentTarget.value })}
        />
        <div class="cm-dir-group inline-flex items-center gap-1 flex-wrap">
          {CM_DIRS.map(dir => (
            <button
              key={dir}
              type="button"
              class={`btn ${CM_PRESSED}`}
              data-dir={dir}
              aria-pressed={yn(step?.direction === dir)}
              onClick={() => void store.exploreSeed(dir)}
            >
              {CM_DIR_TEXT[dir]}
            </button>
          ))}
        </div>
        <span class="cm-cap px-2 py-0.5 rounded-pill bg-surface-sunken border border-line text-muted text-xs tabular-nums whitespace-nowrap">
          {capText}
        </span>
        <button
          type="button"
          class="btn cm-show-graph max-[700px]:hidden"
          hidden={!s.graphCollapsed}
          aria-expanded={yn(!s.graphCollapsed)}
          onClick={() => store.patch({ graphCollapsed: false })}
        >
          {t('Show Graph', '显示图谱')}
        </button>
      </form>

      <nav
        ref={crumbsRef}
        class="cm-breadcrumbs min-w-0 flex items-center gap-1 px-3 py-1.5 border-t border-line bg-surface-sunken overflow-x-auto whitespace-nowrap [scrollbar-width:thin] max-[700px]:order-3 max-[700px]:px-2 max-[700px]:py-0.5 max-[700px]:[scrollbar-width:none]"
        aria-label={t('Citation trail', '探索轨迹')}
      >
        {!s.trail.length ? (
          <span class="cm-crumb-empty text-muted text-xs whitespace-normal">
            {t(
              'Pick a library paper or enter a DOI / arXiv ID / title to map citations.',
              '选择本地文献或输入 DOI / arXiv ID / 标题以展开引文脉络。'
            )}
          </span>
        ) : (
          s.trail.map((item, idx) => (
            <span key={idx} class="contents">
              {idx > 0 && <span class="cm-crumb-sep flex-none text-muted text-xs">›</span>}
              <button
                type="button"
                class="cm-crumb flex-none px-2 py-[3px] rounded-sm text-xs text-purple whitespace-nowrap hover:bg-lavender aria-[current=step]:text-desk-ink aria-[current=step]:font-[650] aria-[current=step]:bg-paper aria-[current=step]:border aria-[current=step]:border-line motion-safe:transition-colors motion-safe:duration-150"
                data-step={idx}
                aria-current={idx === s.trail.length - 1 ? 'step' : undefined}
                onClick={() => store.jumpToStep(idx)}
              >
                {item.label}
              </button>
            </span>
          ))
        )}
      </nav>

      <div
        class="cm-degraded px-3 py-1.5 border-t border-warn-border bg-warn-bg text-warn text-xs leading-[1.4] max-[700px]:order-4"
        role="status"
        hidden={!s.degraded.length}
      >
        {formatDegradedSources(s.degraded)}
      </div>

      <div class="cm-mobile-tabs hidden max-[700px]:order-1 max-[700px]:flex max-[700px]:gap-1.5 max-[700px]:px-2 max-[700px]:py-0.5">
        {(['list', 'graph'] as const).map(pane => (
          <button
            key={pane}
            type="button"
            class={mobTab}
            aria-pressed={yn(s.mobilePane === pane)}
            onClick={() => store.patch({ mobilePane: pane })}
          >
            {pane === 'list' ? t('List', '列表') : t('Graph', '图谱')}
          </button>
        ))}
        <button
          type="button"
          class={`${mobTab} cm-mobile-edges`}
          aria-pressed={yn(s.edgesOpen)}
          aria-expanded={yn(s.edgesOpen)}
          onClick={() => store.setEdgesOpen(!s.edgesOpen)}
        >
          {researchText.edgesMobileTab()}
        </button>
        <button
          type="button"
          class="btn cm-mobile-search flex-none px-2.5 aria-expanded:bg-lavender aria-expanded:text-purple aria-expanded:border-[var(--quote-border)] aria-expanded:font-semibold"
          aria-label={t('Search or change seed paper', '检索或切换种子文献')}
          aria-expanded={yn(s.mobileSearchOpen)}
          onClick={() => {
            const next = !s.mobileSearchOpen;
            store.patch({ mobileSearchOpen: next });
            if (next) {
              requestAnimationFrame(() => store.focusEl('.cm-seed-input'));
            }
          }}
        >
          {t('Seeds', '种子')}
        </button>
      </div>
    </div>
  );
}
