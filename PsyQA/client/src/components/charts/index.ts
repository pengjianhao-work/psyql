export { DonutChart, type DonutSegment } from './DonutChart';
export { PsychRadarChart } from './PsychRadarChart';
export { FusionBarChart } from './FusionBarChart';
export { GaugeChart } from './GaugeChart';

const DONUT_PALETTE = [
  '#4a7d68',
  '#d98a6c',
  '#d9a441',
  '#7ba7bc',
  '#a2704f',
  '#5f8f7a',
  '#c98a8a',
  '#8a9a5b'
];

export function paletteColor(index: number): string {
  return DONUT_PALETTE[index % DONUT_PALETTE.length];
}
