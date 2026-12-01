import type { Signal } from '@preact/signals';
import { Fragment } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { registerSkinGlideTrack } from '../skin/host.js';
import { SvgIcon } from '../ui-kit/icon.js';
import { mountIsland } from '../ui-kit/mount.js';
import { RESEARCH_ICON_PATHS } from './icons.js';
import {
  RESEARCH_VIEWS,
  researchText as rt,
  researchViewName,
  type ResearchViewId
} from './labels.js';

export interface WorkspaceUiState {
  activeView: ResearchViewId;
  railCollapsed: boolean;
  overlayOpen: boolean;
  returnText: string;
}
export interface ShellHandlers {
  state: Signal<WorkspaceUiState>;
  onCollapse: () => void;
  onSelectView: (view: ResearchViewId) => void;
  onToggleRail: () => void;
  onCloseOverlay: () => void;
  onOpen: () => void;
  onPrefetch: () => void;
  onResume: () => void;
  onDismiss: () => void;
  onRefs: (main: HTMLDivElement | null, railToggle: HTMLButtonElement | null) => void;
}

const RW = {
  mBar: 'rw-mobile-bar hidden max-[700px]:flex max-[700px]:items-center max-[700px]:gap-2 max-[700px]:min-h-12 max-[700px]:px-2.5 max-[700px]:py-0.5 max-[700px]:bg-paper max-[700px]:border-0 max-[700px]:border-b max-[700px]:border-line',
  mCol: 'icon-btn rw-mobile-collapse mobile:min-h-11 mobile:min-w-11',
  mSel: 'rw-mobile-select flex-1 min-w-0 px-2.5 py-1.5 border border-border-strong rounded-sm bg-paper text-desk-ink font-semibold mobile:min-h-11 mobile:min-w-11',
  rail: 'rw-rail relative z-3 flex flex-col gap-2 min-h-0 px-2 py-3 overflow-visible max-[700px]:hidden',
  box: 'w-9 min-w-9 h-9 p-0 justify-center',
  colBtn:
    'rw-collapse-btn relative inline-flex items-center gap-1 rounded-sm text-xs font-medium whitespace-nowrap',
  actBtn:
    'rw-rail-active relative items-center justify-center gap-1 min-h-8 min-w-0 p-1 text-xs whitespace-nowrap cursor-default',
  navBtn:
    'rw-nav-btn relative inline-flex items-center gap-3 rounded-sm text-start whitespace-nowrap no-underline',
  bd: 'rw-rail-backdrop absolute inset-0 z-15 bg-backdrop max-[700px]:hidden',
  main: 'rw-main col-start-2 min-w-0 min-h-0 overflow-hidden p-0 flex flex-col focus:not-focus-visible:outline-none max-[700px]:col-start-1 max-[700px]:row-start-2',
  sw: 'rw-sw-btn items-center justify-center gap-1 whitespace-nowrap',
  ret: 'return-workspace items-center gap-1 flex-[0_1_auto] min-w-0 max-w-[240px] py-1 pe-1 ps-2 rounded-pill max-[520px]:order-10 max-[520px]:flex-[1_0_100%] max-[520px]:max-w-full max-[520px]:m-1 max-[520px]:py-0 max-[520px]:rounded-md',
  retGo:
    'return-workspace-go inline-flex items-center flex-1 min-w-0 min-h-7 mobile:min-h-11 mobile:min-w-11 px-2 py-1 rounded-pill text-xs font-semibold text-start whitespace-nowrap overflow-hidden text-ellipsis hover:bg-lavender-strong max-[520px]:min-h-11 max-[520px]:px-3 max-[520px]:py-2 max-[520px]:text-[13px] max-[520px]:whitespace-normal max-[520px]:leading-[1.3]',
  retX: 'icon-btn return-workspace-close flex-none min-w-7 min-h-7 mobile:min-h-11 mobile:min-w-11 max-[520px]:min-w-11 max-[520px]:min-h-11 rounded-pill hover:bg-lavender-strong'
};
const tip = (s: string) => ({ 'aria-label': s, title: s, 'data-tooltip': s });
const Lbl = ({ hide, text }: { hide: boolean; text: string }) => (
  <span class={hide ? 'rw-label hidden' : 'rw-label overflow-hidden text-ellipsis'}>{text}</span>
);

function WorkspaceShellView({ h }: { h: ShellHandlers }) {
  const s = h.state.value;
  const navRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    h.onRefs(mainRef.current, toggleRef.current);
    if (navRef.current) {
      registerSkinGlideTrack(navRef.current, '.rw-nav-btn[aria-current="page"]');
    }
  }, [h]);

  const iconOnly = s.railCollapsed && !s.overlayOpen;
  const railTip = iconOnly ? rt.expandRail() : rt.collapseRail();
  const colLbl = rt.collapse();
  const swCls = iconOnly ? 'grid-cols-1 p-0 border-0 bg-transparent' : 'grid-cols-[auto_auto]';

  return (
    <Fragment>
      <header class={RW.mBar}>
        <button
          type="button"
          class={RW.mCol}
          aria-label={colLbl}
          title={colLbl}
          onClick={h.onCollapse}
        >
          <SvgIcon d={RESEARCH_ICON_PATHS.read} size={20} />
        </button>
        <select
          class={RW.mSel}
          aria-label={rt.viewsNav()}
          value={s.activeView}
          onChange={e => h.onSelectView(e.currentTarget.value as ResearchViewId)}
        >
          {RESEARCH_VIEWS.map(v => (
            <option key={v.id} value={v.id}>
              {researchViewName(v.id)}
            </option>
          ))}
        </select>
      </header>
      <aside class={RW.rail}>
        <div class={`rw-rail-head flex items-center gap-1 pb-2 ${iconOnly ? 'flex-col' : ''}`}>
          <div
            class={`rw-rail-switch flex-1 min-w-0 grid ${swCls}`}
            role="group"
            aria-label={rt.modeSwitch()}
          >
            <button
              type="button"
              class={`${RW.colBtn} ${iconOnly ? RW.box : 'justify-center min-h-8 min-w-0 p-1'}`}
              aria-pressed="false"
              {...tip(colLbl)}
              onClick={h.onCollapse}
            >
              <SvgIcon d={RESEARCH_ICON_PATHS.read} size={18} />
              <Lbl hide={iconOnly} text={rt.readMode()} />
            </button>
            <button
              type="button"
              class={`${RW.actBtn} ${iconOnly ? 'hidden' : 'inline-flex'}`}
              aria-pressed="true"
              aria-label={rt.researchMode()}
            >
              <SvgIcon d={RESEARCH_ICON_PATHS.research} size={18} />
              <Lbl hide={iconOnly} text={rt.researchMode()} />
            </button>
          </div>
          <button
            ref={toggleRef}
            type="button"
            class={`icon-btn rw-rail-toggle relative flex-none ${iconOnly ? RW.box : 'min-w-8 min-h-8'}`}
            aria-expanded={iconOnly ? 'false' : 'true'}
            {...tip(railTip)}
            onClick={h.onToggleRail}
          >
            <SvgIcon d={RESEARCH_ICON_PATHS.railToggle} size={18} />
          </button>
        </div>
        <nav ref={navRef} class="rw-nav flex flex-col" role="navigation" aria-label={rt.viewsNav()}>
          {RESEARCH_VIEWS.map(v => {
            const name = researchViewName(v.id);
            return (
              <a
                key={v.id}
                class={`${RW.navBtn} ${iconOnly ? RW.box : 'w-full min-h-10 px-3 py-2'}`}
                href={`#research/${v.id}`}
                data-view={v.id}
                aria-current={s.activeView === v.id ? 'page' : undefined}
                {...tip(name)}
                onClick={e => {
                  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button) {
                    return;
                  }
                  e.preventDefault();
                  h.onSelectView(v.id);
                }}
              >
                <SvgIcon d={RESEARCH_ICON_PATHS[v.id]} size={18} />
                <Lbl hide={iconOnly} text={name} />
              </a>
            );
          })}
        </nav>
      </aside>
      <div class={RW.bd} hidden={!s.overlayOpen} onClick={h.onCloseOverlay} />
      <div ref={mainRef} class={RW.main} tabIndex={-1} />
    </Fragment>
  );
}

function TopbarWorkspaceControls({ h }: { h: ShellHandlers }) {
  const s = h.state.value;
  return (
    <Fragment>
      <div
        id="workspaceSwitch"
        class="rw-mode-switch items-center flex-none"
        role="group"
        aria-label={rt.modeSwitch()}
      >
        <button
          type="button"
          class={`${RW.sw} rw-sw-read`}
          aria-pressed="true"
          aria-label={rt.readMode()}
        >
          <SvgIcon d={RESEARCH_ICON_PATHS.read} size={18} />
          <span class="rw-sw-txt">{rt.readMode()}</span>
        </button>
        <button
          type="button"
          class={`${RW.sw} rw-sw-research`}
          aria-pressed="false"
          aria-label={rt.researchMode()}
          title={rt.expandWithKey()}
          onClick={h.onOpen}
          onPointerEnter={h.onPrefetch}
        >
          <SvgIcon d={RESEARCH_ICON_PATHS.research} size={18} />
          <span class="rw-sw-txt">{rt.researchMode()}</span>
        </button>
      </div>
      <div
        id="returnWorkspace"
        class={RW.ret}
        role="region"
        aria-label={rt.workspace()}
        hidden={!s.returnText}
      >
        <button
          type="button"
          class={RW.retGo}
          aria-label={s.returnText || undefined}
          onClick={h.onResume}
        >
          {s.returnText ? `← ${s.returnText}` : ''}
        </button>
        <button
          type="button"
          class={RW.retX}
          aria-label={rt.dismissReturn()}
          title={rt.dismissReturn()}
          onClick={h.onDismiss}
        >
          <SvgIcon d={RESEARCH_ICON_PATHS.close} size={16} />
        </button>
      </div>
    </Fragment>
  );
}

export const mountWorkspaceChrome = (
  root: HTMLElement,
  topbarHost: HTMLElement,
  h: ShellHandlers
) => {
  mountIsland(root, <WorkspaceShellView h={h} />);
  mountIsland(topbarHost, <TopbarWorkspaceControls h={h} />);
};
