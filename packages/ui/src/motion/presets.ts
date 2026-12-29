import type { Transition } from 'motion/react';

/**
 * The three spring presets (docs/DESIGN.md §4). Feature code never writes its own durations or
 * springs; it picks one of these by name, usually through usePreset() so reduced motion applies.
 */
export const springs = {
  /** Buttons, toggles, hover, small pops */
  snappy: { type: 'spring', stiffness: 500, damping: 38, mass: 1 },
  /** Sheets, panels, cards, drag settle */
  smooth: { type: 'spring', stiffness: 300, damping: 32, mass: 1 },
  /** Page and shared-element transitions */
  gentle: { type: 'spring', stiffness: 170, damping: 26, mass: 1 },
} as const satisfies Record<string, Transition>;

export type SpringName = keyof typeof springs;

/** Fixed timings used by specific patterns. Budget: nothing over 500 ms. */
export const timings = {
  /** Reduced-motion replacement for every movement */
  reducedFade: { type: 'tween', duration: 0.15, ease: 'easeOut' },
  /** Number count-up */
  count: { type: 'tween', duration: 0.4, ease: [0.22, 1, 0.36, 1] },
  /** Page cross-fade + rise */
  page: { type: 'tween', duration: 0.25, ease: [0.22, 1, 0.36, 1] },
  /** Quick opacity changes (tooltips, scrims) */
  fade: { type: 'tween', duration: 0.15, ease: 'easeOut' },
  /** Check mark stroke draw */
  draw: { type: 'tween', duration: 0.35, ease: [0.65, 0, 0.35, 1] },
} as const satisfies Record<string, Transition>;

export type TimingName = keyof typeof timings;

/** A 20 ms stagger, capped at 10. Lists and tables no longer use it: their rows appear at once. */
export const STAGGER_STEP = 0.02;
export const STAGGER_CAP = 10;
export function staggerDelay(index: number): number {
  return Math.min(index, STAGGER_CAP) * STAGGER_STEP;
}

/** Press feedback: scale while held. */
export const PRESS_SCALE = 0.97;
/** Drag lift: tilt in degrees and scale. */
export const DRAG_TILT = 2;
export const DRAG_SCALE = 1.02;
/** Page rise distance in px. */
export const PAGE_RISE = 8;
/** Inspector / sheet page dimming. */
export const SHEET_DIM = 0.08;
/** Modal entry scale. */
export const MODAL_SCALE = 0.96;
/** Hold-to-confirm duration in ms (deliberate, not a transition). */
export const HOLD_TO_CONFIRM_MS = 1200;
