import { readerLabel as label } from '../../ui.js';
import type { SkinDefinition } from '../types.js';

export const classicSkin: SkinDefinition = {
  id: 'classic',
  label: () => label('Classic', '经典')
};
