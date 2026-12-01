const SVG = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '1.5',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': 'true'
} as const;

export const SvgIcon = ({ d, size = 16, cls }: { d: string; size?: number; cls?: string }) => (
  <svg {...SVG} width={size} height={size} class={cls ? `shrink-0 ${cls}` : 'shrink-0'}>
    <path d={d} />
  </svg>
);
