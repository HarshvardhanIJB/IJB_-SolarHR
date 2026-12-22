'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageSkeleton,
  ProgressBar,
  RecordPage,
  Skeleton,
  TabPanel,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText } from '../hooks';
import type { GoalView } from '../hooks';
import { FeedbackList, FeedbackPrivacy } from './feedback-page';
import { isHiddenError } from './format';
import { GiveFeedbackSheet } from './give-feedback';
import { MeetingList } from './meeting-list';
import { NewOneOnOneSheet } from './new-one-on-one';
import type { PickedPerson } from './person-picker';
import { useManagesOneOnOnes } from './use-manages';

const CONFIDENCE_TONE = {
  on_track: 'positive',
  at_risk: 'warning',
  off_track: 'negative',
} as const;

function GoalRow({ goal }: { goal: GoalView }) {
  const t = useTranslations('performanceFeedback.person');
  const tc = useTranslations('performance.common');
  const tLevel = useTranslations('performance.common.level');
  const tStatus = useTranslations('performance.common.goalStatus');
  const tConfidence = useTranslations('performance.common.confidence');
  const day = useDay();
  return (
    <Card as="li" padding="sm" className="flex flex-col gap-2" data-testid="person-goal">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={`/staff/performance/goals/${goal.id}`}
          aria-label={t('goalOpen', { title: goal.title })}
          className="min-w-0 rounded-xs text-headline text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {goal.title}
        </Link>
        <Badge tone="neutral" icon={false}>
          {tLevel(goal.level)}
        </Badge>
        {goal.status !== 'active' && (
          <Badge tone={goal.status === 'achieved' ? 'positive' : 'neutral'}>
            {tStatus(goal.status as 'achieved' | 'dropped')}
          </Badge>
        )}
        {goal.confidence && goal.status === 'active' && (
          <Badge tone={CONFIDENCE_TONE[goal.confidence]}>{tConfidence(goal.confidence)}</Badge>
        )}
      </div>
      <ProgressBar
        value={goal.progressPct / 100}
        label={t('goalProgress', { title: goal.title })}
      />
      <p className="flex flex-wrap gap-x-3 text-callout text-text-2">
        <span className="num">{tc('progress', { pct: goal.progressPct })}</span>
        <span>{tc('due', { date: day(goal.dueDate) })}</span>
      </p>
    </Card>
  );
}

/**
 * One person's performance record: their goals, the feedback the viewer may read about them (and a
 * way to give some) and the 1:1 notes the viewer shares with them. What each tab shows is decided
 * by the server; a person the viewer may not see gets a calm message, not an error.
 *
 * TESTIDS: person-record-page, person-hidden, person-panel-goals, person-panel-feedback,
 * person-panel-meetings, person-goals-list, person-goal, person-goals-empty, person-feedback-empty,
 * person-give-feedback, person-new-meeting, feedback-list, feedback-item, meetings-list
 */
export function PersonRecord({ personId }: { personId: string }) {
  const t = useTranslations('performanceFeedback.person');
  const errorText = useErrorText();
  const person = trpc.performance.colleagues.get.useQuery({ personId }, { retry: false });
  // Own goals are read through the "mine" view (the team view leaves the viewer out), everyone
  // else's through the team view for this person.
  const mine = trpc.performance.goals.list.useQuery({ view: 'mine' }, { retry: false });
  const team = trpc.performance.goals.list.useQuery({ view: 'team', personId }, { retry: false });
  const about = trpc.performance.feedback.about.useQuery({ personId }, { retry: false });
  const [giving, setGiving] = useState(false);
  const [creating, setCreating] = useState(false);
  const manages = useManagesOneOnOnes();

  if (person.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!person.data) {
    return (
      <Page>
        <div data-testid="person-record-page">
          {isHiddenError(person.error) ? (
            <div data-testid="person-hidden">
              <EmptyState
                illustration="search"
                title={t('hiddenTitle')}
                description={t('hiddenText')}
              />
            </div>
          ) : (
            <LoadError query={person} title={errorText(person.error)} />
          )}
        </div>
      </Page>
    );
  }
  const who = person.data;
  const picked: PickedPerson = { personId: who.personId, name: who.name, title: who.title };

  const ownGoals = (mine.data ?? []).filter((g) => g.ownerPersonId === personId);
  const goals: GoalView[] = [...ownGoals, ...(team.data ?? [])];
  const items = about.data ?? [];
  // The viewer's own record is the one whose feedback they received; their own goals are theirs.
  const isSelf = who.isSelf;
  const goalsLoading = (mine.isLoading || team.isLoading) && goals.length === 0;
  const goalsFailed = [mine, team].find((list) => list.isError);
  // "No goals" only after both lists answered.
  const goalsUnknown = mine.isLoadingError || team.isLoadingError;

  const subtitle = [who.title ?? t('noTitle'), who.departmentName]
    .filter((part): part is string => Boolean(part))
    .join(' · ');

  return (
    <div data-testid="person-record-page">
      <RecordPage
        notice={person.isError && <LoadError query={person} title={errorText(person.error)} />}
        header={{
          title: who.name,
          subtitle,
          leading: <Avatar name={who.name} size="lg" decorative />,
        }}
        tabs={[
          {
            value: 'goals',
            label: t('goals'),
            ...(goalsUnknown ? {} : { count: goals.length }),
          },
          {
            value: 'feedback',
            label: t('feedback'),
            ...(about.isLoadingError ? {} : { count: items.length }),
          },
          { value: 'meetings', label: t('oneOnOnes') },
        ]}
        defaultTab="goals"
        aside={
          <Card>
            <h2 className="text-headline">{t('asideTitle')}</h2>
            <p className="mt-1 text-callout text-text-2" data-testid="person-aside-text">
              {isSelf ? t('asideOwn') : t('asideOther')}
            </p>
          </Card>
        }
      >
        <TabPanel value="goals" data-testid="person-panel-goals">
          <p className="mb-4 text-callout text-text-2">
            {isSelf ? t('goalsOwn') : t('goalsOther')}
          </p>
          {goalsFailed && <LoadError query={goalsFailed} title={errorText(goalsFailed.error)} />}
          {goalsLoading ? (
            <div role="status" aria-label={t('goalsLoading')} className="flex flex-col gap-3">
              <Skeleton className="h-20" rounded="card" />
              <Skeleton className="h-20" rounded="card" />
            </div>
          ) : goals.length === 0 ? (
            goalsUnknown ? null : (
              <div data-testid="person-goals-empty">
                <EmptyState
                  illustration="chart"
                  title={t('goalsEmptyTitle')}
                  description={t('goalsEmptyText')}
                />
              </div>
            )
          ) : (
            <ul
              aria-label={t('goalList')}
              className="flex flex-col gap-3"
              data-testid="person-goals-list"
            >
              {goals.map((g) => (
                <GoalRow key={g.id} goal={g} />
              ))}
            </ul>
          )}
        </TabPanel>

        <TabPanel value="feedback" data-testid="person-panel-feedback">
          <div className="mb-4 flex flex-col gap-3">
            <FeedbackPrivacy />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="min-w-0 text-callout text-text-2">
                {isSelf ? t('feedbackOwn') : t('feedbackOther')}
              </p>
              {!isSelf && (
                <Button
                  leading={<Plus aria-hidden="true" />}
                  onClick={() => setGiving(true)}
                  data-testid="person-give-feedback"
                >
                  {t('giveTo', { name: who.name })}
                </Button>
              )}
            </div>
          </div>
          {about.isError && <LoadError query={about} title={errorText(about.error)} />}
          {about.isLoading ? (
            <div role="status" aria-label={t('feedbackLoading')} className="flex flex-col gap-3">
              <Skeleton className="h-24" rounded="card" />
              <Skeleton className="h-24" rounded="card" />
            </div>
          ) : about.isLoadingError ? null : items.length === 0 ? (
            <div data-testid="person-feedback-empty">
              <EmptyState
                illustration="inbox"
                title={t('feedbackEmptyTitle')}
                description={isSelf ? t('feedbackEmptyOwnText') : t('feedbackEmptyText')}
              />
            </div>
          ) : (
            <FeedbackList items={items} side={isSelf ? 'received' : 'both'} label={t('feedback')} />
          )}
        </TabPanel>

        <TabPanel value="meetings" data-testid="person-panel-meetings">
          {!isSelf && manages && (
            <div className="mb-4 flex justify-end">
              <Button
                leading={<Plus aria-hidden="true" />}
                onClick={() => setCreating(true)}
                data-testid="person-new-meeting"
              >
                {t('newMeeting')}
              </Button>
            </div>
          )}
          <MeetingList withPersonId={personId} emptyWith loadingLabel={t('meetingsLoading')} />
        </TabPanel>
      </RecordPage>
      <GiveFeedbackSheet open={giving} onOpenChange={setGiving} person={picked} />
      <NewOneOnOneSheet open={creating} onOpenChange={setCreating} person={picked} />
    </div>
  );
}
