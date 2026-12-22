'use client';

import { Badge, Banner, Button, Card, Field, Select, Skeleton, Textarea, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText, type CycleView } from '../hooks';
import type { Colleague, TeamRow, useCycleAccess } from './model';
import { PersonPicker, ReasonDialog } from './parts';
import { RowsTable, type RowColumn } from './rows-table';

type ActionKind = 'add' | 'exclude' | 'include' | 'manager' | 'amend';
interface Action {
  kind: ActionKind;
  /** The person for `add`; the review for everything else. */
  id: string;
  name: string;
}

/**
 * The Population tab: who joined or left since the cut-off date (to add or exclude one by one, with
 * a reason), and everyone in the cycle with what HR may do about each: exclude or include, name a
 * manager, amend a released review.
 */
export function MembersTab({
  cycle,
  access,
}: {
  cycle: CycleView;
  access: ReturnType<typeof useCycleAccess>;
}) {
  const t = useTranslations('performanceCycles.members');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const started = cycle.status !== 'draft';
  const editable = cycle.status === 'open' || cycle.status === 'calibration';

  const team = trpc.performance.reviews.team.useQuery(
    { cycleId: cycle.id },
    { enabled: started && access.reviewRead, retry: false },
  );
  // The manager of each person comes from the calibration read (the team list has none).
  const calibration = trpc.performance.calibration.view.useQuery(
    { cycleId: cycle.id },
    { enabled: started && access.calibrationRead, retry: false },
  );
  const drift = trpc.performance.cycles.drift.useQuery(
    { id: cycle.id },
    { enabled: editable && access.manage, retry: false },
  );
  const managers = useMemo(
    () =>
      new Map<string, string | null>(
        (calibration.data?.rows ?? []).map((row): [string, string | null] => [
          row.personId,
          row.managerName,
        ]),
      ),
    [calibration.data],
  );

  const [action, setAction] = useState<Action | null>(null);
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [manager, setManager] = useState<Colleague | null>(null);
  const [amendField, setAmendField] = useState<'rating' | 'manager_comment'>('rating');
  const [amendRating, setAmendRating] = useState('');
  const [amendComment, setAmendComment] = useState('');

  const review = trpc.performance.reviews.get.useQuery(
    { reviewId: action?.id ?? '' },
    { enabled: open && action?.kind === 'amend', retry: false },
  );

  const start = (kind: ActionKind, id: string, name: string) => {
    setAction({ kind, id, name });
    setFailure(null);
    setManager(null);
    setAmendField('rating');
    setAmendRating('');
    setAmendComment('');
    setOpen(true);
  };
  const refresh = () => {
    void utils.performance.reviews.team.invalidate();
    void utils.performance.cycles.invalidate();
    void utils.performance.calibration.view.invalidate();
  };
  const done = (message: string) => {
    toast({ title: message, tone: 'positive' });
    setOpen(false);
    refresh();
  };
  const fail = (error: unknown) => setFailure(errorText(error));

  const add = trpc.performance.cycles.addPerson.useMutation();
  const exclude = trpc.performance.cycles.excludePerson.useMutation();
  const include = trpc.performance.cycles.includePerson.useMutation();
  const setManagerOf = trpc.performance.cycles.setManager.useMutation();
  const amend = trpc.performance.cycles.amend.useMutation();

  const name = action?.name ?? '';
  const finalRating = review.data?.finalRating ?? null;
  const ratingScale = review.data?.template.ratingScale ?? [];
  const amendReady =
    amendField === 'rating'
      ? amendRating !== '' && Number(amendRating) !== finalRating
      : amendComment.trim().length >= 3;

  const columns: RowColumn<TeamRow>[] = [
    {
      id: 'person',
      header: t('colPerson'),
      cell: (row) => (
        <span className="flex min-w-0 flex-col">
          <span className="text-callout font-medium">{row.name}</span>
          <span className="text-caption text-text-2">
            {[row.departmentName, row.gradeLabel].filter(Boolean).join(' · ')}
          </span>
        </span>
      ),
    },
    { id: 'manager', header: t('colManager'), cell: (row) => managerCell(row) },
    { id: 'self', header: t('colSelf'), cell: (row) => doneBadge(row.selfSubmitted, row) },
    {
      id: 'managerReview',
      header: t('colManagerReview'),
      cell: (row) => doneBadge(row.managerSubmitted, row),
    },
    { id: 'state', header: t('colState'), cell: (row) => stateBadge(row) },
    { id: 'actions', header: t('colActions'), cell: (row) => rowActions(row) },
  ];

  function managerCell(row: TeamRow) {
    if (row.state === 'excluded' || !calibration.data) return <span>—</span>;
    const known = managers.get(row.personId);
    if (known) return <span className="text-callout">{known}</span>;
    return (
      <Badge tone="warning" icon={false}>
        {t('noManager')}
      </Badge>
    );
  }
  function doneBadge(value: boolean, row: TeamRow) {
    if (row.state === 'excluded') return <span>—</span>;
    return (
      <Badge tone={value ? 'positive' : 'neutral'} icon={false}>
        {value ? t('submitted') : t('waiting')}
      </Badge>
    );
  }
  function stateBadge(row: TeamRow) {
    if (row.state === 'excluded')
      return (
        <Badge tone="neutral" icon={false}>
          {t('stateExcluded')}
        </Badge>
      );
    if (row.released)
      return (
        <Badge tone="positive" icon={false}>
          {t('stateReleased')}
        </Badge>
      );
    return (
      <Badge tone="accent" icon={false}>
        {t('stateActive')}
      </Badge>
    );
  }
  function rowActions(row: TeamRow) {
    return (
      <div className="flex flex-wrap gap-2">
        {access.manage && editable && row.state === 'active' && (
          <>
            <Button
              size="sm"
              onClick={() => start('manager', row.reviewId, row.name)}
              data-testid="set-manager"
            >
              {t('setManager')}
            </Button>
            <Button
              size="sm"
              onClick={() => start('exclude', row.reviewId, row.name)}
              data-testid="exclude-person"
            >
              {t('exclude')}
            </Button>
          </>
        )}
        {access.manage && editable && row.state === 'excluded' && (
          <Button
            size="sm"
            onClick={() => start('include', row.reviewId, row.name)}
            data-testid="include-person"
          >
            {t('include')}
          </Button>
        )}
        {access.release && row.released && (
          <Button
            size="sm"
            onClick={() => start('amend', row.reviewId, row.name)}
            data-testid="amend-review"
          >
            {t('amend')}
          </Button>
        )}
      </div>
    );
  }

  const joiners = drift.data?.joiners ?? [];
  const leavers = drift.data?.leavers ?? [];

  return (
    <div className="flex flex-col gap-6" data-testid="members-tab">
      <Card padding="md">
        <h2 className="text-headline">{t('ruleTitle')}</h2>
        <p className="mt-1 text-callout text-text-2">{t('managerRule')}</p>
      </Card>

      {!started && <Banner tone="info" title={t('draft')} />}

      {editable && access.manage && (
        <Card padding="md" data-testid="drift">
          <h2 className="text-headline">{t('driftTitle')}</h2>
          {drift.isError && (
            <div className="mt-3">
              <LoadError query={drift} title={errorText(drift.error)} />
            </div>
          )}
          {drift.isLoading ? (
            <Skeleton className="mt-3 h-16" rounded="card" />
          ) : drift.isLoadingError ? null : joiners.length === 0 && leavers.length === 0 ? (
            <p className="mt-1 text-callout text-text-2" data-testid="drift-none">
              {t('driftNone')}
            </p>
          ) : (
            <div className="mt-3 flex flex-col gap-5">
              {joiners.length > 0 && (
                <section aria-label={t('joiners')}>
                  <h3 className="text-callout font-medium">{t('joiners')}</h3>
                  <p className="text-caption text-text-2">{t('joinersHint')}</p>
                  <ul className="mt-2 flex flex-col divide-y divide-border">
                    {joiners.map((person) => (
                      <li
                        key={person.personId}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                        data-testid="joiner"
                      >
                        <span className="min-w-0">
                          <span className="block text-body">{person.name}</span>
                          {person.departmentName && (
                            <span className="block text-callout text-text-2">
                              {person.departmentName}
                            </span>
                          )}
                        </span>
                        <Button
                          size="sm"
                          onClick={() => start('add', person.personId, person.name)}
                          data-testid="add-person"
                        >
                          {t('add')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {leavers.length > 0 && (
                <section aria-label={t('leavers')}>
                  <h3 className="text-callout font-medium">{t('leavers')}</h3>
                  <p className="text-caption text-text-2">{t('leaversHint')}</p>
                  <ul className="mt-2 flex flex-col divide-y divide-border">
                    {leavers.map((person) => (
                      <li
                        key={person.reviewId}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                        data-testid="leaver"
                      >
                        <span className="text-body">{person.name}</span>
                        <Button
                          size="sm"
                          onClick={() => start('exclude', person.reviewId, person.name)}
                          data-testid="exclude-leaver"
                        >
                          {t('exclude')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </Card>
      )}

      {started && access.reviewRead && (
        <section className="flex flex-col gap-3" aria-labelledby="members-title">
          <h2 id="members-title" className="text-headline">
            {t('title')}
          </h2>
          {team.isError && <LoadError query={team} title={errorText(team.error)} />}
          {calibration.isError && (
            <LoadError query={calibration} title={errorText(calibration.error)} />
          )}
          {team.isLoading ? (
            <Skeleton className="h-48" rounded="card" />
          ) : team.isLoadingError ? null : (
            <RowsTable<TeamRow>
              rows={team.data?.rows ?? []}
              columns={columns}
              getRowId={(row) => row.reviewId}
              label={t('tableLabel')}
              text={(row) =>
                `${row.name} ${row.departmentName ?? ''} ${row.gradeLabel ?? ''} ${managers.get(row.personId) ?? ''}`
              }
              searchPlaceholder={t('searchPlaceholder')}
              emptyTitle={t('empty')}
              testId="members"
              card={(row) => (
                <div className="flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex min-w-0 flex-col">
                      <span className="text-callout font-medium">{row.name}</span>
                      <span className="text-caption text-text-2">
                        {[row.departmentName, row.gradeLabel].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {stateBadge(row)}
                  </div>
                  <dl className="grid grid-cols-2 gap-2 text-callout">
                    <div>
                      <dt className="text-text-2">{t('colManager')}</dt>
                      <dd>{managerCell(row)}</dd>
                    </div>
                    <div>
                      <dt className="text-text-2">{t('colSelf')}</dt>
                      <dd>{doneBadge(row.selfSubmitted, row)}</dd>
                    </div>
                    <div>
                      <dt className="text-text-2">{t('colManagerReview')}</dt>
                      <dd>{doneBadge(row.managerSubmitted, row)}</dd>
                    </div>
                  </dl>
                  {rowActions(row)}
                </div>
              )}
            />
          )}
        </section>
      )}

      <ReasonDialog
        open={open && action?.kind === 'add'}
        onOpenChange={setOpen}
        title={t('addTitle', { name })}
        description={t('addText')}
        confirmLabel={t('add')}
        pending={add.isPending}
        error={failure}
        testId="add-dialog"
        onConfirm={(reason) =>
          add.mutate(
            { cycleId: cycle.id, personId: action?.id ?? '', reason },
            { onSuccess: () => done(t('added', { name })), onError: fail },
          )
        }
      />
      <ReasonDialog
        open={open && action?.kind === 'exclude'}
        onOpenChange={setOpen}
        title={t('excludeTitle', { name })}
        description={t('excludeText')}
        confirmLabel={t('exclude')}
        destructive
        pending={exclude.isPending}
        error={failure}
        testId="exclude-dialog"
        onConfirm={(reason) =>
          exclude.mutate(
            { reviewId: action?.id ?? '', reason },
            { onSuccess: () => done(t('excluded', { name })), onError: fail },
          )
        }
      />
      <ReasonDialog
        open={open && action?.kind === 'include'}
        onOpenChange={setOpen}
        title={t('includeTitle', { name })}
        description={t('includeText')}
        confirmLabel={t('include')}
        pending={include.isPending}
        error={failure}
        testId="include-dialog"
        onConfirm={(reason) =>
          include.mutate(
            { reviewId: action?.id ?? '', reason },
            { onSuccess: () => done(t('included', { name })), onError: fail },
          )
        }
      />
      <ReasonDialog
        open={open && action?.kind === 'manager'}
        onOpenChange={setOpen}
        title={t('managerTitle', { name })}
        description={t('managerText', { name })}
        confirmLabel={t('setManager')}
        pending={setManagerOf.isPending}
        error={failure}
        canConfirm={manager !== null}
        testId="manager-dialog"
        onConfirm={(reason) => {
          if (!manager) return;
          setManagerOf.mutate(
            { reviewId: action?.id ?? '', managerPersonId: manager.personId, reason },
            { onSuccess: () => done(t('managerSet', { name })), onError: fail },
          );
        }}
      >
        <PersonPicker
          label={t('managerPerson')}
          selected={manager}
          onSelect={setManager}
          testId="manager-picker"
        />
      </ReasonDialog>
      <ReasonDialog
        open={open && action?.kind === 'amend'}
        onOpenChange={setOpen}
        title={t('amendTitle', { name })}
        description={t('amendText')}
        confirmLabel={t('amendConfirm')}
        pending={amend.isPending}
        error={failure}
        canConfirm={amendReady}
        testId="amend-dialog"
        onConfirm={(reason) =>
          amend.mutate(
            {
              reviewId: action?.id ?? '',
              field: amendField,
              value: amendField === 'rating' ? Number(amendRating) : amendComment.trim(),
              reason,
            },
            { onSuccess: () => done(t('amended', { name })), onError: fail },
          )
        }
      >
        <Field label={t('amendField')}>
          <Select
            options={[
              { value: 'rating', label: t('fieldRating') },
              { value: 'manager_comment', label: t('fieldComment') },
            ]}
            value={amendField}
            onValueChange={(value) => setAmendField(value as 'rating' | 'manager_comment')}
          />
        </Field>
        {amendField === 'rating' ? (
          review.isLoading ? (
            <Skeleton className="h-9" />
          ) : (
            <Field
              label={t('amendValueRating')}
              hint={
                review.data?.finalLabel ? t('currentRating', { label: review.data.finalLabel }) : ''
              }
            >
              <Select
                placeholder={t('amendPlaceholder')}
                options={ratingScale.map((step) => ({
                  value: String(step.value),
                  label: `${step.value} · ${step.label}`,
                }))}
                value={amendRating}
                onValueChange={setAmendRating}
              />
            </Field>
          )
        ) : (
          <Field label={t('amendValueComment')}>
            <Textarea
              rows={4}
              maxLength={4000}
              value={amendComment}
              onChange={(e) => setAmendComment(e.target.value)}
              data-testid="amend-comment"
            />
          </Field>
        )}
        <p className="text-callout text-text-2">{t('amendTrail')}</p>
      </ReasonDialog>
    </div>
  );
}
