'use client';

import {
  addDays,
  type CycleStage,
  type CycleStatus,
  type PopulationFilter,
} from '@solarhr/module-performance/client';
import type { Tone } from '@solarhr/ui';
import { useMemo } from 'react';
import { trpc } from '../../../trpc/client';
import type { CycleView, RouterOutputs } from '../hooks';

type Api = RouterOutputs['performance'];
export type CycleOptions = Api['cycles']['options'];
export type PopulationPreview = Api['cycles']['preview'];
export type PopulationDrift = Api['cycles']['drift'];
export type TeamRow = Api['reviews']['team']['rows'][number];
export type CalibrationData = Api['calibration']['view'];
export type CalibrationRow = CalibrationData['rows'][number];
export type Colleague = Api['colleagues']['search'][number];
export type TemplateView = CycleView['templates'][number];

export const STATUS_TONE: Record<CycleStatus, Tone> = {
  draft: 'neutral',
  open: 'accent',
  calibration: 'warning',
  released: 'positive',
  closed: 'neutral',
};

/** What the signed-in user may do with cycles. The server applies permission and scope again on every call. */
export function useCycleAccess() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return useMemo(() => {
    const grants = me.data?.grants ?? [];
    const has = (permission: string) =>
      grants.some(
        (g) =>
          g.permission === '*' ||
          g.permission === permission ||
          (g.permission.endsWith('.*') && permission.startsWith(g.permission.slice(0, -1))),
      );
    return {
      ready: me.isSuccess || me.isError,
      read: has('performance.cycle.read'),
      manage: has('performance.cycle.manage'),
      release: has('performance.cycle.release'),
      calibrationRead: has('performance.calibration.read'),
      reviewRead: has('performance.review.read') || has('performance.review.team'),
    };
  }, [me.data, me.isSuccess, me.isError]);
}

/** The organisation's today, from the server (a date picker never invents its own). */
export function useOrgToday(): string | null {
  const query = trpc.performance.reviews.mine.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  return query.data?.today ?? null;
}

export const DATE_KEYS = [
  'periodStart',
  'periodEnd',
  'cutoffDate',
  'goalLockDate',
  'selfDueOn',
  'peerDueOn',
  'managerDueOn',
  'calibrationDueOn',
  'plannedReleaseOn',
] as const;
export type DateKey = (typeof DATE_KEYS)[number];

/** The set-up as typed into the screens: dates as `YYYY-MM-DD` text ('' = not chosen), reminders as text. */
export interface CycleForm extends Record<DateKey, string> {
  name: string;
  reminderDays: string;
  filter: PopulationFilter;
}

export const EMPTY_FORM: CycleForm = {
  name: '',
  periodStart: '',
  periodEnd: '',
  cutoffDate: '',
  goalLockDate: '',
  selfDueOn: '',
  peerDueOn: '',
  managerDueOn: '',
  calibrationDueOn: '',
  plannedReleaseOn: '',
  reminderDays: '3',
  filter: { departmentIds: [], gradeIds: [], legalEntityIds: [] },
};

export function formOf(cycle: CycleView): CycleForm {
  return {
    name: cycle.name,
    periodStart: cycle.periodStart,
    periodEnd: cycle.periodEnd,
    cutoffDate: cycle.cutoffDate,
    goalLockDate: cycle.goalLockDate,
    selfDueOn: cycle.selfDueOn,
    peerDueOn: cycle.peerDueOn,
    managerDueOn: cycle.managerDueOn,
    calibrationDueOn: cycle.calibrationDueOn,
    plannedReleaseOn: cycle.plannedReleaseOn,
    reminderDays: String(cycle.reminderDays),
    filter: {
      departmentIds: [...cycle.populationFilter.departmentIds],
      gradeIds: [...cycle.populationFilter.gradeIds],
      legalEntityIds: [...cycle.populationFilter.legalEntityIds],
    },
  };
}

/** The whole cycle input the server takes (create and update both send all of it). */
export function inputOf(form: CycleForm) {
  return {
    name: form.name.trim(),
    periodStart: form.periodStart,
    periodEnd: form.periodEnd,
    cutoffDate: form.cutoffDate,
    goalLockDate: form.goalLockDate,
    selfDueOn: form.selfDueOn,
    peerDueOn: form.peerDueOn,
    managerDueOn: form.managerDueOn,
    calibrationDueOn: form.calibrationDueOn,
    plannedReleaseOn: form.plannedReleaseOn,
    reminderDays: Number(form.reminderDays),
    populationFilter: form.filter,
  };
}

export type CycleProblem =
  'cycleName' | 'cycleDates' | 'cyclePeriod' | 'cycleStages' | 'cycleReminder';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The first thing wrong with the basics, as a key of `performance.errors` (the server checks the same). */
export function cycleProblem(form: CycleForm): CycleProblem | null {
  const name = form.name.trim();
  if (name.length < 3 || name.length > 120) return 'cycleName';
  if (!DATE_KEYS.every((key) => DAY.test(form[key]))) return 'cycleDates';
  if (form.periodEnd < form.periodStart) return 'cyclePeriod';
  if (!(
    form.selfDueOn <= form.peerDueOn &&
    form.peerDueOn <= form.managerDueOn &&
    form.managerDueOn <= form.calibrationDueOn &&
    form.calibrationDueOn <= form.plannedReleaseOn
  ))
    return 'cycleStages';
  const days = Number(form.reminderDays);
  if (form.reminderDays.trim() === '' || !Number.isInteger(days) || days < 0 || days > 30)
    return 'cycleReminder';
  return null;
}

/** A starting point for the cut-off and the stage dates, counted from the end of the review period. */
const STAGE_GAP_DAYS = 14;
export function suggestedDates(periodEnd: string): Partial<CycleForm> {
  return {
    cutoffDate: periodEnd,
    selfDueOn: addDays(periodEnd, STAGE_GAP_DAYS),
    peerDueOn: addDays(periodEnd, STAGE_GAP_DAYS * 2),
    managerDueOn: addDays(periodEnd, STAGE_GAP_DAYS * 3),
    calibrationDueOn: addDays(periodEnd, STAGE_GAP_DAYS * 4),
    plannedReleaseOn: addDays(periodEnd, STAGE_GAP_DAYS * 5),
    reminderDays: '3',
  };
}

/** The date a stage ends on, as a field of a cycle. */
export const STAGE_FIELD = {
  self: 'selfDueOn',
  peer: 'peerDueOn',
  manager: 'managerDueOn',
  calibration: 'calibrationDueOn',
  release: 'plannedReleaseOn',
} as const satisfies Record<CycleStage, DateKey>;

/** The stage dates in the order they must fall in (the server checks the same order). */
const STAGE_ORDER = [
  'selfDueOn',
  'peerDueOn',
  'managerDueOn',
  'calibrationDueOn',
  'plannedReleaseOn',
] as const;

/**
 * The earliest day a date of a cycle may be: the period ends no earlier than it starts, and a stage
 * falls no earlier than the one before it that is filled in. No latest day: moving a whole schedule
 * later starts with its first date.
 */
export function earliestFor(
  key: string,
  dates: { readonly [K in 'periodStart' | (typeof STAGE_ORDER)[number]]?: string },
): string | undefined {
  if (key === 'periodEnd') return dates.periodStart || undefined;
  const at = STAGE_ORDER.findIndex((stage) => stage === key);
  for (let i = at - 1; i >= 0; i -= 1) {
    const earlier = dates[STAGE_ORDER[i]!];
    if (earlier) return earlier;
  }
  return undefined;
}
