'use client';

import { Badge, ProgressBar, type Tone } from '@solarhr/ui';
import {
  formatGoalValue,
  type GoalConfidence,
  type GoalUnit,
} from '@solarhr/module-performance/client';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { useDay, type GoalView } from '../hooks';

/** Small shared pieces of the goal screens: badges, the progress bar, weights and change values. */

export const CONFIDENCE_TONE: Record<GoalConfidence, Tone> = {
  on_track: 'positive',
  at_risk: 'warning',
  off_track: 'negative',
};

const GOAL_STATUS_TONE: Record<string, Tone> = {
  active: 'accent',
  achieved: 'positive',
  dropped: 'neutral',
};

const CHANGE_TONE: Record<string, Tone> = {
  pending: 'warning',
  approved: 'positive',
  rejected: 'negative',
  sent_back: 'warning',
  withdrawn: 'neutral',
};

/** The fields a goal change can touch, in the order they are shown. */
export const CHANGE_FIELDS = [
  'title',
  'description',
  'startValue',
  'targetValue',
  'weight',
  'dueDate',
  'status',
] as const;

export function LevelBadge({ level }: { level: string }) {
  const t = useTranslations('performance.common.level');
  return (
    <Badge tone="neutral" icon={false}>
      <span data-testid="goal-level" data-level={level}>
        {t(level as never)}
      </span>
    </Badge>
  );
}

export function GoalStatusBadge({ status }: { status: string }) {
  const t = useTranslations('performance.common.goalStatus');
  return (
    <Badge tone={GOAL_STATUS_TONE[status] ?? 'neutral'} icon={false}>
      <span data-testid="goal-status" data-status={status}>
        {t(status as never)}
      </span>
    </Badge>
  );
}

export function ConfidenceBadge({ confidence }: { confidence: GoalConfidence | null }) {
  const t = useTranslations('performance.common.confidence');
  if (!confidence) return null;
  return (
    <Badge tone={CONFIDENCE_TONE[confidence]}>
      <span data-testid="goal-confidence" data-confidence={confidence}>
        {t(confidence)}
      </span>
    </Badge>
  );
}

export function ChangeStatusBadge({ status }: { status: string }) {
  const t = useTranslations('performance.common.changeStatus');
  const word = t.has(status as never) ? t(status as never) : status;
  return (
    <Badge tone={CHANGE_TONE[status] ?? 'neutral'}>
      <span data-testid="change-status" data-status={status}>
        {word}
      </span>
    </Badge>
  );
}

/** A progress bar with its percent beside it. */
export function GoalProgress({ pct }: { pct: number }) {
  const t = useTranslations('performance.common');
  return (
    <div className="flex items-center gap-2" data-testid="goal-progress" data-pct={pct}>
      <ProgressBar
        value={pct / 100}
        label={t('progress', { pct })}
        tone={pct >= 100 ? 'positive' : 'accent'}
      />
      <span className="num w-10 shrink-0 text-right text-callout text-text-2">{pct}%</span>
    </div>
  );
}

/**
 * The cycle a person's goals are mostly in: the one of the active goal that is due last. Weights add
 * up to 100 within one cycle, so the screens count against this one. The server checks again.
 */
export function mainCycle(goals: readonly GoalView[]): string | null {
  let latest: GoalView | null = null;
  for (const goal of goals) {
    if (goal.status !== 'active') continue;
    if (latest === null || goal.dueDate > latest.dueDate) latest = goal;
  }
  return latest?.cycleId ?? null;
}

/** Weight already given to active goals of one cycle (the goal being edited left out). */
export function weightUsedIn(
  goals: readonly GoalView[],
  cycleId: string | null,
  excludeId?: string,
): number {
  return goals
    .filter((g) => g.status === 'active' && (g.cycleId ?? null) === cycleId && g.id !== excludeId)
    .reduce((sum, g) => sum + g.weight, 0);
}

const WHEN = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** An instant from the server as "30 Sep 2026, 4:05 pm" in the organisation's time zone. */
export function whenText(iso: string | null | undefined): string {
  if (!iso) return '—';
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : WHEN.format(at);
}

/** A stored value of one goal field as words ("42%", "₹5,00,000", "30 Sep 2026", "Achieved"). */
export function useChangeText() {
  const day = useDay();
  const status = useTranslations('performance.common.goalStatus');
  return useCallback(
    (unit: GoalUnit | null, field: string, value: string | number | null | undefined): string => {
      if (value === null || value === undefined || value === '') return '—';
      const text = String(value);
      if (field === 'startValue' || field === 'targetValue')
        return unit && /^-?\d+$/.test(text) ? formatGoalValue(unit, text) : text;
      if (field === 'dueDate') return day(text);
      if (field === 'status') return status.has(text as never) ? status(text as never) : text;
      return text;
    },
    [day, status],
  );
}
