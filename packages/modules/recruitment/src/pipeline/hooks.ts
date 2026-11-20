import type { ScopedSession } from '@solarhr/core';
import type { ApplicationRow } from '../applications/hooks';
import type { StageKind } from './state';

/*
 * The contract for the packages that follow the pipeline (interviews, offers, joining). Register a
 * hook to react to a stage change inside the transaction that made it. Hooks hang on stage kinds,
 * never on stage names or ids, so HR can rename and reorder stages freely.
 */

export interface StageRef {
  id: string;
  kind: StageKind;
  name: string;
}

export interface StageChange {
  application: ApplicationRow;
  candidateId: string;
  from: StageRef | null;
  to: StageRef;
  via: 'board' | 'bulk' | 'system' | 'service';
}

export type StageChangeHook = (s: ScopedSession, change: StageChange) => Promise<void>;

const hooks: StageChangeHook[] = [];

export function registerStageChangeHook(hook: StageChangeHook): void {
  if (!hooks.includes(hook)) hooks.push(hook);
}

export async function runStageChangeHooks(s: ScopedSession, change: StageChange): Promise<void> {
  for (const hook of hooks) await hook(s, change);
}
