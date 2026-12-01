import { button, el, readerLabel as label } from '../ui.js';
import { activeSkin, listSkins, onSkinChange, registerSkin, selectSkin } from './host.js';
import { classicSkin } from './skins/classic.js';
import { inkSkin } from './skins/ink.js';

registerSkin(inkSkin);
registerSkin(classicSkin);

export function createSkinMenuGroup(onSelect: () => void): { element: HTMLElement; sync(): void } {
  const group = el('div', 'menu-skin-group');
  group.setAttribute('role', 'group');
  group.ariaLabel = label('Skin', '皮肤');
  const sync = () => {
    const currentId = activeSkin()?.id;
    group.replaceChildren(
      el('span', 'menu-group-label', label('Skin', '皮肤')),
      ...listSkins().map(skin => {
        const opt = button(
          skin.label(),
          () => {
            onSelect();
            selectSkin(skin.id);
          },
          'menu-skin-option',
          'drop'
        );
        opt.setAttribute('role', 'menuitemradio');
        opt.setAttribute('aria-checked', String(skin.id === currentId));
        opt.dataset.skinId = skin.id;
        return opt;
      })
    );
  };
  onSkinChange(sync);
  sync();
  return { element: group, sync };
}

export { mountSkinHost, registerSkinGlideTrack, runSkinLayoutTransition } from './host.js';
