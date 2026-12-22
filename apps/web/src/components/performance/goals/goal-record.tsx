'use client';

/*
 * TESTIDS: goal-record (the header's measure card is goal-measure), checkin-form, checkin-value,
 * checkin-confidence, checkin-note, checkin-save, checkin-list, checkin-item, checkin-append-only,
 * alignment-parent, alignment-child, goal-changes, goal-change (data-status), change-status,
 * change-field (data-field), change-before, change-after, edit-panel, goal-outcome-saved,
 * goal-outcome-sent, goal-achieve, goal-drop, goal-form and its fields (see goals-page.tsx),
 * goal-locked-note, goal-reason-input.
 */

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DescriptionList,
  Field,
  Input,
  PageSkeleton,
  ProgressRing,
  RecordPage,
  Select,
  TabPanel,
  Textarea,
  Timeline,
  toast,
  type TabItem,
  type TimelineItem,
} from '@solarhr/ui';
import {
  GOAL_CONFIDENCE,
  editableGoalValue,
  parseGoalValue,
  type GoalConfidence,
} from '@solarhr/module-performance/client';
import { TRPCClientError } from '@trpc/client';
import { Check, Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText, useGoalValue, type GoalDetail, type GoalView } from '../hooks';
import { ChangeTable } from './change-table';
import {
  ChangeStatusBadge,
  ConfidenceBadge,
  GoalProgress,
  GoalStatusBadge,
  LevelBadge,
  whenText,
} from './goal-parts';
import { GoalForm } from './goal-form';

/** One goal: progress and measure, check-ins, what it aligns to, the trail of changes, and (for those who may) editing. */
export function GoalRecord({ goalId }: { goalId: string }) {
  const t = useTranslations('performanceGoals.record');
  const tc = useTranslations('performance.common');
  const errorText = useErrorText();
  const day = useDay();
  const value = useGoalValue();
  const detail = trpc.performance.goals.get.useQuery(
    { id: goalId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const today = trpc.performance.goals.today.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });

  if (detail.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!detail.data) {
    return (
      <div className="p-6">
        <LoadError query={detail} title={errorText(detail.error)} />
      </div>
    );
  }
  const { goal, checkins, changes, children: aligned, parent } = detail.data;
  const todayText = today.data?.today ?? null;
  const who = [goal.ownerName, goal.departmentName].filter(Boolean).join(' · ');

  const tabs: TabItem[] = [
    { value: 'checkins', label: t('tabCheckins'), count: checkins.length },
    { value: 'alignment', label: t('tabAlignment'), count: aligned.length + (parent ? 1 : 0) },
    { value: 'changes', label: t('tabChanges'), count: changes.length },
    ...(goal.canManage ? [{ value: 'edit', label: t('tabEdit') }] : []),
  ];

  return (
    <RecordPage
      notice={detail.isError && <LoadError query={detail} title={errorText(detail.error)} />}
      header={{
        title: goal.title,
        subtitle: who || (goal.mine ? t('yours') : t('noOwner')),
        back: { href: '/staff/performance/goals', label: tc('back') },
        leading: (
          <ProgressRing
            value={goal.progressPct / 100}
            size={72}
            label={tc('progress', { pct: goal.progressPct })}
            tone={goal.progressPct >= 100 ? 'positive' : 'accent'}
          >
            <span className="num text-callout font-medium">{goal.progressPct}%</span>
          </ProgressRing>
        ),
        meta: (
          <span className="flex flex-wrap items-center gap-2" data-testid="goal-record">
            <LevelBadge level={goal.level} />
            <GoalStatusBadge status={goal.status} />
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
          </span>
        ),
      }}
      tabs={tabs}
      defaultTab="checkins"
      aside={
        <>
          <Card padding="md" data-testid="goal-measure">
            <h2 className="mb-3 text-headline">{t('measure')}</h2>
            <DescriptionList
              items={[
                {
                  label: t('start'),
                  value: <span className="num">{value(goal.unit, goal.startValue)}</span>,
                },
                {
                  label: t('target'),
                  value: <span className="num">{value(goal.unit, goal.targetValue)}</span>,
                },
                {
                  label: t('current'),
                  value: (
                    <span className="num" data-testid="goal-current">
                      {value(goal.unit, goal.currentValue)}
                    </span>
                  ),
                },
                { label: t('weight'), value: <span className="num">{goal.weight}</span> },
                { label: t('dueDate'), value: <span className="num">{day(goal.dueDate)}</span> },
                { label: t('lastCheckin'), value: day(goal.lastCheckinOn) },
                ...(goal.parentTitle ? [{ label: t('alignedTo'), value: goal.parentTitle }] : []),
              ]}
            />
          </Card>
          {goal.description && (
            <Card padding="md">
              <h2 className="mb-2 text-headline">{t('about')}</h2>
              <p className="whitespace-pre-wrap break-words text-callout text-text-2">
                {goal.description}
              </p>
            </Card>
          )}
          {goal.locked && (
            <Banner
              tone="info"
              title={t(
                goal.level === 'individual' && !goal.mine ? 'lockedExplainOther' : 'lockedExplain',
              )}
            />
          )}
        </>
      }
    >
      <TabPanel value="checkins">
        <CheckinsPanel goal={goal} checkins={checkins} />
      </TabPanel>
      <TabPanel value="alignment">
        <AlignmentPanel parent={parent} aligned={aligned} />
      </TabPanel>
      <TabPanel value="changes">
        <ChangesPanel goal={goal} changes={changes} />
      </TabPanel>
      {goal.canManage && (
        <TabPanel value="edit">
          <EditPanel goal={goal} today={todayText} />
        </TabPanel>
      )}
    </RecordPage>
  );
}

/* ================================================================================== Check-ins */

function CheckinsPanel({ goal, checkins }: { goal: GoalView; checkins: GoalDetail['checkins'] }) {
  const t = useTranslations('performanceGoals.checkin');
  const tconf = useTranslations('performance.common.confidence');
  const terr = useTranslations('performance.errors');
  const errorText = useErrorText();
  const day = useDay();
  const value = useGoalValue();
  const utils = trpc.useUtils();
  const [valueText, setValueText] = useState(editableGoalValue(goal.unit, goal.currentValue));
  const [confidence, setConfidence] = useState<GoalConfidence>(goal.confidence ?? 'on_track');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ value?: string; note?: string; form?: string }>({});

  const checkIn = trpc.performance.goals.checkIn.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      setNote('');
      setErrors({});
      void utils.performance.goals.get.invalidate();
      void utils.performance.goals.list.invalidate();
      void utils.performance.goals.tree.invalidate();
    },
    onError: (error) => {
      const code =
        error instanceof TRPCClientError
          ? String(error.message).replace(/^errors\.performance\./, '')
          : '';
      setErrors(code === 'checkinNote' ? { note: errorText(error) } : { form: errorText(error) });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseGoalValue(goal.unit, valueText);
    if (parsed === null) {
      setErrors({ value: t('valueInvalid') });
      return;
    }
    if (note.length > 1000) {
      setErrors({ note: terr('checkinNote') });
      return;
    }
    setErrors({});
    checkIn.mutate({
      goalId: goal.id,
      value: parsed,
      confidence,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
  };

  const items: TimelineItem[] = checkins.map((c) => ({
    id: c.id,
    title: (
      <span data-testid="checkin-item" data-pct={c.progressPct}>
        {t('entry', { value: value(goal.unit, c.value), pct: c.progressPct })}{' '}
        <Badge
          tone={
            c.confidence === 'on_track'
              ? 'positive'
              : c.confidence === 'at_risk'
                ? 'warning'
                : 'negative'
          }
        >
          {tconf(c.confidence)}
        </Badge>
      </span>
    ),
    time: day(c.checkedOn),
    dateTime: c.checkedOn,
    ...(c.authorName ? { actor: c.authorName } : {}),
    ...(c.note ? { body: c.note } : {}),
    tone:
      c.confidence === 'on_track'
        ? ('positive' as const)
        : c.confidence === 'off_track'
          ? ('negative' as const)
          : ('neutral' as const),
  }));

  const open = goal.status === 'active';
  return (
    <div className="flex flex-col gap-6">
      {goal.canManage && open && (
        <Card padding="md">
          <h2 className="text-headline">{t('title')}</h2>
          <p className="mt-1 text-callout text-text-2">{t('help')}</p>
          <form
            onSubmit={submit}
            noValidate
            className="mt-4 flex flex-col gap-4"
            data-testid="checkin-form"
            aria-label={t('title')}
          >
            {errors.form && <Banner tone="negative" title={errors.form} />}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t('value')}
                required
                hint={t(`valueHint.${goal.unit}` as never)}
                error={errors.value}
              >
                <Input
                  value={valueText}
                  onChange={(event) => setValueText(event.target.value)}
                  inputMode={goal.unit === 'amount' ? 'decimal' : 'numeric'}
                  data-testid="checkin-value"
                />
              </Field>
              <Field label={t('confidence')} required>
                <div data-testid="checkin-confidence">
                  <Select
                    value={confidence}
                    onValueChange={(v) => setConfidence(v as GoalConfidence)}
                    options={GOAL_CONFIDENCE.map((c) => ({ value: c, label: tconf(c) }))}
                  />
                </div>
              </Field>
            </div>
            <Field
              label={t('note')}
              optionalLabel={t('optional')}
              hint={t('noteHint')}
              error={errors.note}
            >
              <Textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={3}
                maxLength={1000}
                data-testid="checkin-note"
              />
            </Field>
            <div className="flex justify-end">
              <Button
                type="submit"
                variant="primary"
                loading={checkIn.isPending}
                data-testid="checkin-save"
              >
                {t('save')}
              </Button>
            </div>
          </form>
        </Card>
      )}
      {!open && <Banner tone="info" title={t('closed')} />}
      <section aria-labelledby="checkin-history" className="flex flex-col gap-3">
        <div>
          <h2 id="checkin-history" className="text-headline">
            {t('history')}
          </h2>
          <p className="text-callout text-text-2" data-testid="checkin-append-only">
            {t('appendOnly')}
          </p>
        </div>
        {items.length === 0 ? (
          <p className="text-callout text-text-2">{t('none')}</p>
        ) : (
          <div data-testid="checkin-list">
            <Timeline items={items} />
          </div>
        )}
      </section>
    </div>
  );
}

/* ================================================================================= Alignment */

function GoalLink({ goal, testId }: { goal: GoalView; testId: string }) {
  const who = [goal.ownerName, goal.departmentName].filter(Boolean).join(' · ');
  return (
    <li>
      <Link
        href={`/staff/performance/goals/${goal.id}`}
        data-testid={testId}
        className="block rounded-card focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <Card interactive padding="sm">
          <div className="grid gap-2 p-1 md:grid-cols-[minmax(0,1fr)_240px] md:items-center md:gap-6">
            <div className="min-w-0">
              <p className="break-words text-body font-medium">{goal.title}</p>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <LevelBadge level={goal.level} />
                {goal.status !== 'active' && <GoalStatusBadge status={goal.status} />}
                {who && <span className="text-callout text-text-2">{who}</span>}
              </div>
            </div>
            <GoalProgress pct={goal.progressPct} />
          </div>
        </Card>
      </Link>
    </li>
  );
}

function AlignmentPanel({ parent, aligned }: { parent: GoalView | null; aligned: GoalView[] }) {
  const t = useTranslations('performanceGoals.alignment');
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-labelledby="alignment-up">
        <h2 id="alignment-up" className="text-headline">
          {t('above')}
        </h2>
        {parent ? (
          <ul>
            <GoalLink goal={parent} testId="alignment-parent" />
          </ul>
        ) : (
          <p className="text-callout text-text-2">{t('noParent')}</p>
        )}
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="alignment-down">
        <h2 id="alignment-down" className="text-headline">
          {t('below')}
        </h2>
        {aligned.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {aligned.map((goal) => (
              <GoalLink key={goal.id} goal={goal} testId="alignment-child" />
            ))}
          </ul>
        ) : (
          <p className="text-callout text-text-2">{t('noChildren')}</p>
        )}
      </section>
    </div>
  );
}

/* =================================================================================== Changes */

function ChangesPanel({ goal, changes }: { goal: GoalView; changes: GoalDetail['changes'] }) {
  const t = useTranslations('performanceGoals.changes');
  if (changes.length === 0) {
    return (
      <div className="flex flex-col gap-2" data-testid="goal-changes">
        <p className="text-callout text-text-2">{t('none')}</p>
        {goal.locked && (
          <p className="text-callout text-text-2">
            {t(goal.level === 'individual' && !goal.mine ? 'lockedHintOther' : 'lockedHint')}
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4" data-testid="goal-changes">
      <p className="text-callout text-text-2">{t('intro')}</p>
      {changes.map((change) => (
        <Card key={change.id} padding="md" data-testid="goal-change" data-status={change.status}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="text-callout text-text-2">
              {t(change.added ? 'addedBy' : 'requestedBy', {
                name: change.requestedByName ?? '—',
                when: whenText(change.createdAt),
              })}
            </p>
            <ChangeStatusBadge status={change.status} />
          </div>
          <div className="mt-3">
            <ChangeTable unit={goal.unit} before={change.before} patch={change.patch} />
          </div>
          <p className="mt-3 whitespace-pre-wrap break-words text-callout">
            <span className="font-medium">{t('reason')}</span> {change.reason}
          </p>
          {change.decidedAt && (
            <p className="mt-1 text-callout text-text-2">
              {t('decided', { when: whenText(change.decidedAt) })}
            </p>
          )}
          {change.decisionComment && (
            <p className="mt-1 whitespace-pre-wrap break-words text-callout text-text-2">
              {t('comment', { comment: change.decisionComment })}
            </p>
          )}
          <div className="mt-3">
            <Button asChild size="sm">
              <Link href={`/staff/performance/goals/changes/${change.id}`}>{t('open')}</Link>
            </Button>
          </div>
        </Card>
      ))}
    </div>
  );
}

/* ====================================================================================== Edit */

function EditPanel({ goal, today }: { goal: GoalView; today: string | null }) {
  const t = useTranslations('performanceGoals.edit');
  const terr = useTranslations('performance.errors');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const [outcome, setOutcome] = useState<'saved' | 'sent' | null>(null);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const close = trpc.performance.goals.update.useMutation({
    onSuccess: (result) => {
      setConfirmDrop(false);
      setStatusError(null);
      setOutcome(result.applied ? 'saved' : 'sent');
      toast({ title: result.applied ? t('saved') : t('sent'), tone: 'positive' });
      void utils.performance.goals.get.invalidate();
      void utils.performance.goals.list.invalidate();
      void utils.performance.goals.tree.invalidate();
    },
    onError: (error) => {
      setConfirmDrop(false);
      setStatusError(errorText(error));
    },
  });
  const closeWith = (status: 'achieved' | 'dropped') => {
    if (goal.locked && reason.trim().length < 5) {
      setConfirmDrop(false);
      setStatusError(terr('changeReason'));
      return;
    }
    setStatusError(null);
    close.mutate({
      id: goal.id,
      patch: { status },
      ...(goal.locked ? { reason: reason.trim() } : {}),
    });
  };

  const closed = goal.status !== 'active';
  if (closed && outcome === null) return <Banner tone="info" title={t('closed')} />;

  return (
    <div className="flex flex-col gap-6" data-testid="edit-panel">
      {outcome === 'sent' && (
        <div data-testid="goal-outcome-sent">
          <Banner tone="info" title={t('sent')} onDismiss={() => setOutcome(null)}>
            {t('sentText')}
          </Banner>
        </div>
      )}
      {outcome === 'saved' && (
        <div data-testid="goal-outcome-saved">
          <Banner tone="positive" title={t('saved')} onDismiss={() => setOutcome(null)} />
        </div>
      )}
      {closed && <Banner tone="info" title={t('closed')} />}
      {!closed && (
        <Card padding="md">
          <GoalForm
            goal={goal}
            today={today}
            reason={reason}
            onReasonChange={setReason}
            onDone={(result) => setOutcome(result.applied ? 'saved' : 'sent')}
          />
        </Card>
      )}
      {!closed && (
        <Card padding="md">
          <h2 className="text-headline">{t('closeTitle')}</h2>
          <p className="mt-1 text-callout text-text-2">{t('closeText')}</p>
          {goal.locked && <p className="mt-1 text-callout text-text-2">{t('closeReason')}</p>}
          {statusError && (
            <div className="mt-3">
              <Banner tone="negative" title={statusError} />
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button
              leading={<Check />}
              loading={close.isPending && close.variables?.patch.status === 'achieved'}
              onClick={() => closeWith('achieved')}
              data-testid="goal-achieve"
            >
              {t('achieve')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (goal.locked && reason.trim().length < 5) {
                  setStatusError(terr('changeReason'));
                  return;
                }
                setConfirmDrop(true);
              }}
              data-testid="goal-drop"
            >
              {t('drop')}
            </Button>
          </div>
        </Card>
      )}
      <ConfirmDialog
        open={confirmDrop}
        onOpenChange={setConfirmDrop}
        title={t('dropTitle')}
        description={t('dropText')}
        confirmLabel={t('drop')}
        destructive
        onConfirm={() => closeWith('dropped')}
      />
    </div>
  );
}
