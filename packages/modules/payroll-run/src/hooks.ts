import type { ScopedSession } from '@solarhr/core';

/*
 * Hooks for later packages: payslips, registers, the bank file, the journal and filings follow a run
 * when it is locked and when it is paid. A hook runs inside the transaction of the move (a throw
 * rolls the move back) and receives ids and dates only, never an amount: it reads figures through
 * the read functions, under its own permission.
 */

export interface RunMoveEvent {
  runId: string;
  kind: 'regular' | 'supplementary' | 'off_cycle';
  legalEntityId: string;
  payGroupId: string;
  periodFrom: string;
  periodTo: string;
  payDate: string;
}

export type RunHook = (s: ScopedSession, event: RunMoveEvent) => Promise<void>;

const locked: RunHook[] = [];
const paid: RunHook[] = [];

export function registerRunLockedHook(hook: RunHook): void {
  locked.push(hook);
}
export function registerRunPaidHook(hook: RunHook): void {
  paid.push(hook);
}
export async function fireRunLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  for (const hook of locked) await hook(s, event);
}
export async function fireRunPaid(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  for (const hook of paid) await hook(s, event);
}
export function resetRunHooks(): void {
  locked.length = 0;
  paid.length = 0;
}
