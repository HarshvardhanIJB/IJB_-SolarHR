import { EMPLOYER_ENDED } from '@solarhr/payroll';
import { addDays, daysInclusive } from './dates';

/*
 * Notice (OFF-02). Days only: whether a shortfall is recovered from the person or paid by the
 * company is the settlement policy's decision, never computed here.
 */

export const NO_NOTICE_REASONS = ['death', 'disablement'] as const;

export type Release = 'none' | 'early_release' | 'waiver' | 'in_lieu';

/**
 * What may be true of a notice not served in full. On a resignation: released early at the person's
 * request, or waived by the company. When the company ends the employment an early release is not
 * one of them (a shortfall must never be recovered from the person): the company waives the rest,
 * or pays in lieu, the latter only where the settlement engine pays it (`EMPLOYER_ENDED`).
 */
export function releasesFor(reason: string): Release[] {
  if ((NO_NOTICE_REASONS as readonly string[]).includes(reason)) return ['none'];
  if (reason === 'resignation') return ['none', 'early_release', 'waiver'];
  return (EMPLOYER_ENDED as readonly string[]).includes(reason)
    ? ['none', 'waiver', 'in_lieu']
    : ['none', 'waiver'];
}

/**
 * The grade policy's notice period as days, or null when it says nothing usable. Never zero in
 * place of a value that is missing or wrong: a zero would raise no shortfall.
 */
export function noticeDaysOf(value: string | null): number | null {
  if (value === null || !/^\d{1,3}$/.test(value.trim())) return null;
  const days = Number(value.trim());
  return days <= 365 ? days : null;
}

/** The day the notice would end: the required days counted from the start, the start included. */
export function noticeEnds(start: string, requiredDays: number): string {
  return requiredDays > 0 ? addDays(start, requiredDays - 1) : start;
}

export interface NoticeSummary {
  noticeEnds: string;
  servedDays: number;
  shortfallDays: number;
  /** What the settlement is opened with. */
  forSettlement: { noticeRequiredDays: number; noticeServedDays: number };
}

/**
 * Where a notice stands for a last working day. Early release at the person's request is a
 * shortfall like any other; a waiver by the company (approved with a reason) means the company does
 * not hold the person to the rest, so the settlement is told the notice required was what was
 * served. Death and disablement carry no notice.
 */
export function noticeSummary(input: {
  reason: string;
  noticeStart: string;
  requiredDays: number;
  lastDay: string;
  release: Release;
  /** The person stopped coming: no day of notice was served, whatever the dates say. */
  unserved?: boolean;
}): NoticeSummary {
  const ends = noticeEnds(input.noticeStart, input.requiredDays);
  if ((NO_NOTICE_REASONS as readonly string[]).includes(input.reason))
    return {
      noticeEnds: input.noticeStart,
      servedDays: 0,
      shortfallDays: 0,
      forSettlement: { noticeRequiredDays: 0, noticeServedDays: 0 },
    };
  const served = input.unserved
    ? 0
    : Math.min(daysInclusive(input.noticeStart, input.lastDay), 365);
  const shortfall = Math.max(0, input.requiredDays - served);
  const required =
    input.release === 'waiver' ? Math.min(input.requiredDays, served) : input.requiredDays;
  return {
    noticeEnds: ends,
    servedDays: served,
    shortfallDays: shortfall,
    forSettlement: { noticeRequiredDays: required, noticeServedDays: served },
  };
}

/**
 * The release a last working day implies: before the notice ends it must be named (early release
 * at the person's request, or a waiver by the company); on or after it there is none.
 */
export function releaseProblem(input: {
  reason: string;
  noticeStart: string;
  requiredDays: number;
  lastDay: string;
  release: Release;
  releaseReason: string | null;
  /** A resignation during an absence: notice may be short by attendance though not by the calendar. */
  counted?: boolean;
}):
  | 'lastDayBeforeNotice'
  | 'releaseNeeded'
  | 'releaseReasonNeeded'
  | 'releaseNotNeeded'
  | 'releaseNotAllowed'
  | null {
  if ((NO_NOTICE_REASONS as readonly string[]).includes(input.reason))
    return input.release === 'none' ? null : 'releaseNotNeeded';
  if (!releasesFor(input.reason).includes(input.release)) return 'releaseNotAllowed';
  if (input.lastDay < input.noticeStart) return 'lastDayBeforeNotice';
  const short =
    input.lastDay < noticeEnds(input.noticeStart, input.requiredDays) && input.requiredDays > 0;
  if (short && input.release === 'none') return 'releaseNeeded';
  if (!short && input.release !== 'none' && !(input.counted && input.release === 'waiver'))
    return 'releaseNotNeeded';
  if (input.release !== 'none' && (input.releaseReason?.trim().length ?? 0) < 3)
    return 'releaseReasonNeeded';
  return null;
}
