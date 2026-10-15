import type { NumberRangePreset } from '@/lib/number-range';

const CIBIL_SCORE_PRESETS: NumberRangePreset[] = [
  { label: '750+', min: 750 },
  { label: '700–749', min: 700, max: 749 },
  { label: '650–699', min: 650, max: 699 },
  // No lower bound so NTC scores (-1, 0) are included.
  { label: 'Below 650', max: 649 },
];

/** CIBIL score range filter shared by the LOS listing tables. */
export const CIBIL_SCORE_RANGE_FILTER = {
  type: 'number-range' as const,
  placeholder: 'Score range',
  min: -1,
  max: 900,
  presets: CIBIL_SCORE_PRESETS,
};
