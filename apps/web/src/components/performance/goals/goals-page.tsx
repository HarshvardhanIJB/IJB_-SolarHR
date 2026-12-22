'use client';

/*
 * TESTIDS: goals-page (page root), goals-tabs, goals-tab-mine, goals-tab-team, goals-tab-company
 * (the tab panels; the tabs themselves are role=tab named "My goals", "Team goals", "Company
 * alignment"), new-goal (button), goal-list, goal-row (data-goal-id, data-level, data-status),
 * goal-title, goal-level, goal-status, goal-confidence, goal-locked, goal-aligned, goal-weight,
 * goal-due, goal-progress (data-pct), weight-used, weight-overall, team-person (filter),
 * team-group (data-person-id), alignment-tree, tree-node (data-level), tree-goal, tree-rollup,
 * goal-form and its fields (goal-title-input, goal-description-input, goal-start-input,
 * goal-target-input, goal-weight-input, goal-due-input, goal-parent-input, goal-department-input,
 * goal-unit-field, goal-level-field, owner-search, owner-option, goal-save, goal-cancel).
 */

import {
  Button,
  CollectionPage,
  EmptyState,
  ProgressBar,
  Select,
  Sheet,
  SheetContent,
  SheetTrigger,
  Skeleton,
  TabPanel,
  Tabs,
  cn,
  type TabItem,
} from '@solarhr/ui';
import { weightedProgress } from '@solarhr/module-performance/client';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText, type GoalView } from '../hooks';
import { AlignmentTree } from './alignment-tree';
import { GoalForm } from './goal-form';
import { mainCycle, weightUsedIn } from './goal-parts';
import { GoalRow } from './goal-row';
import { useGoalAccess } from './use-goal-access';

type TabKey = 'mine' | 'team' | 'company';

/** Goals: the person's own, their team's, and the company's alignment, one tab each (`?tab=`). */
export function GoalsPage() {
  const t = useTranslations('performanceGoals.page');
  const access = useGoalAccess();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [creating, setCreating] = useState(false);
  const today = trpc.performance.goals.today.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const mine = trpc.performance.goals.list.useQuery({ view: 'mine' }, { retry: false });
  const team = trpc.performance.goals.list.useQuery(
    { view: 'team' },
    { retry: false, enabled: access.ready && access.read },
  );
  const todayText = today.data?.today ?? null;

  // The team tab is for people who have a team's goals to see, or may set them.
  const wanted = params.get('tab');
  const teamPending = !access.ready || team.isLoading;
  const showTeam =
    (team.data?.length ?? 0) > 0 ||
    access.wideRead ||
    access.wideManage ||
    (wanted === 'team' && teamPending);
  const tab: TabKey =
    wanted === 'company' ? 'company' : wanted === 'team' && showTeam ? 'team' : 'mine';
  const setTab = (value: string) => router.replace(`${pathname}?tab=${value}`, { scroll: false });

  const canCreate = access.manage || access.orgManage;
  const items: TabItem[] = [
    {
      value: 'mine',
      label: t('tabMine'),
      ...(mine.data ? { count: mine.data.length } : {}),
    },
    ...(showTeam
      ? [
          {
            value: 'team',
            label: t('tabTeam'),
            ...(team.data ? { count: team.data.length } : {}),
          },
        ]
      : []),
    { value: 'company', label: t('tabCompany') },
  ];

  // The header button is the sheet's trigger, so closing the sheet gives the focus back to it.
  const newGoal = (
    <SheetTrigger asChild>
      <Button variant="primary" leading={<Plus />} data-testid="new-goal">
        {t('newGoal')}
      </Button>
    </SheetTrigger>
  );

  return (
    <Sheet open={creating} onOpenChange={setCreating}>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          ...(canCreate ? { actions: newGoal } : {}),
        }}
        table={
          <div data-testid="goals-page">
            <div data-testid="goals-tabs">
              <Tabs items={items} value={tab} onValueChange={setTab} aria-label={t('tabsLabel')}>
                <TabPanel value="mine" data-testid="goals-tab-mine">
                  <MineTab
                    query={mine}
                    today={todayText}
                    onNew={canCreate ? () => setCreating(true) : null}
                  />
                </TabPanel>
                {showTeam && (
                  <TabPanel value="team" data-testid="goals-tab-team">
                    <TeamTab
                      query={team}
                      today={todayText}
                      onNew={access.wideManage ? () => setCreating(true) : null}
                    />
                  </TabPanel>
                )}
                <TabPanel value="company" data-testid="goals-tab-company">
                  <CompanyTab />
                </TabPanel>
              </Tabs>
            </div>
            <SheetContent title={t('newTitle')} description={t('newText')} width="lg">
              <GoalForm
                today={todayText}
                onDone={() => setCreating(false)}
                onCancel={() => setCreating(false)}
              />
            </SheetContent>
          </div>
        }
      />
    </Sheet>
  );
}

interface ListQuery {
  data: GoalView[] | undefined;
  isLoading: boolean;
  isError: boolean;
  isLoadingError: boolean;
  error: unknown;
  refetch: () => unknown;
}

function ListSkeleton() {
  return <Skeleton className="h-48" rounded="card" />;
}

function MineTab({
  query,
  today,
  onNew,
}: {
  query: ListQuery;
  today: string | null;
  onNew: (() => void) | null;
}) {
  const t = useTranslations('performanceGoals.page');
  const errorText = useErrorText();
  const goals = useMemo(
    () =>
      [...(query.data ?? [])].sort(
        (a, b) => Number(a.status !== 'active') - Number(b.status !== 'active'),
      ),
    [query.data],
  );
  if (query.isLoading) return <ListSkeleton />;
  if (query.isLoadingError) return <LoadError query={query} title={errorText(query.error)} />;
  // A failed refresh keeps what was loaded, with the error above it.
  const stale = query.isError && <LoadError query={query} title={errorText(query.error)} />;
  if (goals.length === 0) {
    return (
      <>
        {stale}
        <EmptyState
          illustration="chart"
          title={t('emptyMineTitle')}
          description={t('emptyMineText')}
          action={
            onNew ? (
              <Button variant="primary" leading={<Plus />} onClick={onNew}>
                {t('newGoal')}
              </Button>
            ) : undefined
          }
        />
      </>
    );
  }
  const cycle = mainCycle(goals);
  const used = weightUsedIn(goals, cycle);
  const active = goals.filter((g) => g.status === 'active' && (g.cycleId ?? null) === cycle);
  const overall = weightedProgress(active);
  return (
    <div className="flex flex-col gap-4">
      {stale}
      <div className="flex flex-col gap-2 rounded-card border border-border bg-surface p-4 shadow-card">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p
            className={cn(
              'num text-body font-medium',
              used > 100 ? 'text-negative-ink' : used === 100 ? 'text-positive-ink' : 'text-text',
            )}
            data-testid="weight-used"
            data-used={used}
          >
            {t('weightUsed', { used })}
          </p>
          <p className="num text-callout text-text-2" data-testid="weight-overall">
            {t('overall', { pct: overall })}
          </p>
        </div>
        <ProgressBar
          value={Math.min(used, 100) / 100}
          label={t('weightUsed', { used })}
          tone={used > 100 ? 'negative' : used === 100 ? 'positive' : 'accent'}
        />
        {used > 100 && <p className="text-callout text-negative-ink">{t('weightOver')}</p>}
        {used < 100 && (
          <p className="text-callout text-text-2">{t('weightLeft', { left: 100 - used })}</p>
        )}
      </div>
      <ul className="flex flex-col gap-3" data-testid="goal-list" aria-label={t('tabMine')}>
        {goals.map((goal) => (
          <GoalRow key={goal.id} goal={goal} today={today} />
        ))}
      </ul>
    </div>
  );
}

function TeamTab({
  query,
  today,
  onNew,
}: {
  query: ListQuery;
  today: string | null;
  onNew: (() => void) | null;
}) {
  const t = useTranslations('performanceGoals.page');
  const errorText = useErrorText();
  const [person, setPerson] = useState('all');
  const groups = useMemo(() => {
    const byOwner = new Map<string, { id: string; name: string | null; goals: GoalView[] }>();
    for (const goal of query.data ?? []) {
      const id = goal.ownerPersonId ?? '';
      const group = byOwner.get(id) ?? { id, name: goal.ownerName, goals: [] };
      group.goals.push(goal);
      byOwner.set(id, group);
    }
    return [...byOwner.values()];
  }, [query.data]);
  if (query.isLoading) return <ListSkeleton />;
  if (query.isLoadingError) return <LoadError query={query} title={errorText(query.error)} />;
  // A failed refresh keeps what was loaded, with the error above it.
  const stale = query.isError && <LoadError query={query} title={errorText(query.error)} />;
  if (groups.length === 0) {
    return (
      <>
        {stale}
        <EmptyState
          illustration="people"
          title={t('emptyTeamTitle')}
          description={t('emptyTeamText')}
          action={
            onNew ? (
              <Button variant="primary" leading={<Plus />} onClick={onNew}>
                {t('newGoal')}
              </Button>
            ) : undefined
          }
        />
      </>
    );
  }
  const shown = person === 'all' ? groups : groups.filter((g) => g.id === person);
  return (
    <div className="flex flex-col gap-6">
      {stale}
      {groups.length > 1 && (
        <div className="max-w-xs" data-testid="team-person">
          <Select
            aria-label={t('teamPerson')}
            value={person}
            onValueChange={setPerson}
            options={[
              { value: 'all', label: t('allPeople') },
              ...groups.map((g) => ({ value: g.id, label: g.name ?? t('unknownOwner') })),
            ]}
          />
        </div>
      )}
      {shown.map((group) => {
        const active = group.goals.filter((g) => g.status === 'active');
        return (
          <section
            key={group.id}
            className="flex flex-col gap-3"
            data-testid="team-group"
            data-person-id={group.id}
            aria-label={group.name ?? t('unknownOwner')}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <h2 className="text-headline">{group.name ?? t('unknownOwner')}</h2>
              <p className="num text-callout text-text-2">
                {t('teamCount', { count: group.goals.length })} ·{' '}
                {t('overall', { pct: weightedProgress(active) })}
              </p>
            </div>
            <ul className="flex flex-col gap-3">
              {group.goals.map((goal) => (
                <GoalRow key={goal.id} goal={goal} today={today} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function CompanyTab() {
  const t = useTranslations('performanceGoals.page');
  const errorText = useErrorText();
  const tree = trpc.performance.goals.tree.useQuery(undefined, { retry: false });
  if (tree.isLoading) return <ListSkeleton />;
  if (tree.isLoadingError) return <LoadError query={tree} title={errorText(tree.error)} />;
  const stale = tree.isError && <LoadError query={tree} title={errorText(tree.error)} />;
  const nodes = tree.data ?? [];
  if (nodes.length === 0) {
    return (
      <>
        {stale}
        <EmptyState
          illustration="org"
          title={t('emptyCompanyTitle')}
          description={t('emptyCompanyText')}
        />
      </>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {stale}
      <p className="text-callout text-text-2">{t('companyIntro')}</p>
      <AlignmentTree nodes={nodes} />
    </div>
  );
}
