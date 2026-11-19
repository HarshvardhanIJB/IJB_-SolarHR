'use client';

import { LazyMotion, MotionConfig, useReducedMotion, type Transition } from 'motion/react';
import type { ReactNode } from 'react';
import { springs, timings, type SpringName, type TimingName } from './presets';

/**
 * Central motion config. `reducedMotion="user"` makes Motion drop transform/layout animation when
 * the OS asks for reduced motion; usePreset() swaps every movement for a 150 ms fade.
 */
const loadFeatures = () => import('./features').then((mod) => mod.default);

export function MotionProvider({ children }: { children: ReactNode }) {
  // Animation features (including drag and layout) load after first paint; `strict` makes any
  // stray full `motion.*` component throw in development so the bundle stays lean.
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user" transition={springs.smooth}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}

/** True when the user prefers reduced motion. */
export function useReducedMotionPref(): boolean {
  return useReducedMotion() ?? false;
}

/** Resolve a preset by name, honouring reduced motion. */
export function usePreset(name: SpringName | TimingName): Transition {
  const reduced = useReducedMotionPref();
  if (reduced) return timings.reducedFade;
  return name in springs ? springs[name as SpringName] : timings[name as TimingName];
}
