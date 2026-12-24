/* The five measures: their addresses under Hiring → Analytics. Server pages read this too. */
export const MEASURES = ['time-to-fill', 'conversion', 'sources', 'acceptance', 'cost'] as const;
export type Measure = (typeof MEASURES)[number];
