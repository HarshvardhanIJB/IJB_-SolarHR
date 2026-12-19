'use client';

import { Badge, Card, cn } from '@solarhr/ui';
import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useDay, useGoalValue, type GoalView } from '../hooks';
import { ConfidenceBadge, GoalProgress, GoalStatusBadge, LevelBadge } from './goal-parts';

/**
 * One goal in a list: title with its badges, progress against the target, weight and due date. On a
 * phone the three parts stack.
 */
export function GoalRow({
  goal,
  today,
  showOwner = false,
}: {
  goal: GoalView;
  /** The organisation's date, from the server; nothing is marked overdue until it is known. */
  today: string | null;
  showOwner?: boolean;
}) {
  const t = useTranslations('performanceGoals.row');
  const tc = useTranslations('performance.common');
  const day = useDay();
  const value = useGoalValue();
  const overdue = goal.status === 'active' && today !== null && goal.dueDate < today;
  return (
    <Card
      as="li"
      padding="sm"
      data-testid="goal-row"
      data-goal-id={goal.id}
      data-level={goal.level}
      data-status={goal.status}
    >
      <div className="grid gap-3 p-1 md:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1fr)] md:items-center md:gap-6">
        <div className="min-w-0">
          <Link
            href={`/staff/performance/goals/${goal.id}`}
            data-testid="goal-title"
            className="break-words text-headline hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {goal.title}
          </Link>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <LevelBadge level={goal.level} />
            {goal.status !== 'active' && <GoalStatusBadge status={goal.status} />}
            <ConfidenceBadge confidence={goal.confidence} />
            {goal.locked && (
              <Badge tone="warning" icon={<Lock aria-hidden="true" />}>
                <span data-testid="goal-locked">{t('locked')}</span>
              </Badge>
            )}
            {goal.addedAfterLock && (
              <Badge tone="accent">
                <span data-testid="goal-added-late">{t('addedAfterLock')}</span>
              </Badge>
            )}
          </div>
          {goal.parentTitle && (
            <p className="mt-1.5 break-words text-callout text-text-2" data-testid="goal-aligned">
              {t('alignedTo', { title: goal.parentTitle })}
            </p>
          )}
          {showOwner && goal.ownerName && (
            <p className="mt-1 text-callout text-text-2">{t('owner', { name: goal.ownerName })}</p>
          )}
        </div>
        <div className="min-w-0">
          <GoalProgress pct={goal.progressPct} />
          <p className="num mt-1 text-callout text-text-2">
            {t('measure', {
              current: value(goal.unit, goal.currentValue),
              target: value(goal.unit, goal.targetValue),
            })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 md:flex-col md:items-start md:gap-1">
          <p className="num text-callout" data-testid="goal-weight">
            {t('weight', { weight: goal.weight })}
          </p>
          <p
            className={cn('num text-callout', overdue ? 'text-negative-ink' : 'text-text-2')}
            data-testid="goal-due"
          >
            {tc('due', { date: day(goal.dueDate) })}
            {overdue ? ` · ${tc('overdue')}` : ''}
          </p>
        </div>
      </div>
    </Card>
  );
}
