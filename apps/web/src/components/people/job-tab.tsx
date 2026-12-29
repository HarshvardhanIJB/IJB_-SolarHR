'use client';

import {
  Button,
  Card,
  CardHeader,
  DatePicker,
  DescriptionList,
  EmptyState,
  Field,
  Select,
  Skeleton,
  Timeline,
  formatDate,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { Hash, Pencil } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useFormState } from './form';
import { useErrorText, useLooseT, type Profile, type TimelineEntry } from './hooks';
import { EditSheet } from './edit-sheet';
import { OvertimeClassCard } from './overtime-class-card';
import { ExitSummary } from '../offboarding/exit-summary';

const TYPES = ['permanent', 'fixed_term', 'probation', 'intern', 'consultant'] as const;
const dash = <span className="text-text-2">—</span>;

/** Job and career: the facts of the current employment, and the effective-dated timeline. */
export function JobTab({ personId, profile }: { personId: string; profile: Profile }) {
  const t = useTranslations('people.job');
  const tc = useTranslations('people.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const s = profile.summary;
  const full = profile.level === 'full';
  const [editing, setEditing] = useState(false);
  const issue = trpc.people.job.issueCode.useMutation({
    onSuccess: (result) => {
      toast({ title: t('codeIssued', { code: result.employeeCode }), tone: 'positive' });
      void utils.people.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const canEdit = full && profile.access.manageEmployment && s.employmentId !== null;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader
          title={t('title')}
          // On a phone the two buttons go under the heading, which they would otherwise cover.
          className="flex-col sm:flex-row"
          action={
            canEdit ? (
              <span className="flex flex-wrap gap-2">
                {!s.employeeCode && (
                  <Button
                    size="sm"
                    leading={<Hash />}
                    loading={issue.isPending}
                    onClick={() => issue.mutate({ personId })}
                  >
                    {t('issueCode')}
                  </Button>
                )}
                <Button size="sm" leading={<Pencil />} onClick={() => setEditing(true)}>
                  {tc('edit')}
                  <span className="sr-only"> {t('title')}</span>
                </Button>
              </span>
            ) : undefined
          }
        />
        <DescriptionList
          columns={2}
          items={[
            {
              label: t('employeeCode'),
              value: s.employeeCode ? (
                <span className="num" data-testid="employee-code">
                  {s.employeeCode}
                </span>
              ) : (
                <span className="text-text-2">{t('noCode')}</span>
              ),
            },
            { label: t('position'), value: s.title ? `${s.title} (${s.positionCode})` : dash },
            { label: t('department'), value: s.department ?? dash },
            { label: t('grade'), value: s.grade ?? dash },
            { label: t('entity'), value: s.entity ?? dash },
            { label: t('location'), value: s.location ?? dash },
            {
              label: t('manager'),
              value: s.managerName
                ? `${s.managerName}${s.managerTitle ? ` · ${s.managerTitle}` : ''}`
                : dash,
            },
            {
              label: t('dateOfJoining'),
              value: s.dateOfJoining ? (
                <span className="num">{formatDate(s.dateOfJoining)}</span>
              ) : (
                dash
              ),
            },
            // The terms of employment are the full record's: a reduced one does not carry them, and
            // a dash there would read as "not confirmed".
            ...(full
              ? [
                  {
                    label: t('employmentType'),
                    value: s.employmentType ? t(`types.${s.employmentType}` as never) : dash,
                  },
                  {
                    label: t('confirmationDate'),
                    value: s.confirmationDate ? (
                      <span className="num">{formatDate(s.confirmationDate)}</span>
                    ) : (
                      dash
                    ),
                  },
                  ...(s.employmentType === 'fixed_term'
                    ? [
                        {
                          label: t('contractEndDate'),
                          value: s.contractEndDate ? (
                            <span className="num">{formatDate(s.contractEndDate)}</span>
                          ) : (
                            dash
                          ),
                        },
                      ]
                    : []),
                ]
              : []),
            {
              label: t('exitDate'),
              // The exit case when there is one (WP-54); a date typed before it existed, as it is.
              value: (
                <ExitSummary
                  personId={personId}
                  typedExit={Boolean(s.exitDate)}
                  fallback={
                    (s.exitDate ?? s.endDate) ? (
                      <span className="num">{formatDate((s.exitDate ?? s.endDate)!)}</span>
                    ) : (
                      dash
                    )
                  }
                />
              ),
            },
          ]}
        />
        {canEdit && (
          <JobSheet
            open={editing}
            onOpenChange={setEditing}
            personId={personId}
            profile={profile}
          />
        )}
      </Card>
      {full ? <OvertimeClassCard personId={personId} /> : null}
      {full ? <TimelineCard personId={personId} /> : null}
    </div>
  );
}

function JobSheet({
  open,
  onOpenChange,
  personId,
  profile,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  personId: string;
  profile: Profile;
}) {
  const t = useTranslations('people.job');
  const tc = useTranslations('people.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const mutation = trpc.people.job.update.useMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const s = profile.summary;
  const form = useFormState(
    {
      dateOfJoining: s.dateOfJoining ?? '',
      employmentType: s.employmentType ?? 'permanent',
      confirmationDate: s.confirmationDate ?? '',
      contractEndDate: s.contractEndDate ?? '',
    },
    {
      confirmationDate: (v, all) =>
        v && all.dateOfJoining && v < all.dateOfJoining ? 'badRange' : undefined,
      contractEndDate: (v, all) =>
        all.employmentType === 'fixed_term' && v && all.dateOfJoining && v < all.dateOfJoining
          ? 'badRange'
          : undefined,
    },
  );
  const err = (key: 'confirmationDate' | 'contractEndDate') => {
    const message = form.error(key);
    return message ? t(`errors.${message}` as never) : undefined;
  };
  const submit = async () => {
    setFailure(null);
    if (!form.attempt()) return;
    try {
      await mutation.mutateAsync({
        personId,
        values: {
          dateOfJoining: form.values.dateOfJoining || null,
          employmentType: form.values.employmentType,
          confirmationDate: form.values.confirmationDate || null,
          contractEndDate:
            form.values.employmentType === 'fixed_term'
              ? form.values.contractEndDate || null
              : null,
        },
      });
      toast({ title: tc('saved'), tone: 'positive' });
      onOpenChange(false);
      void utils.people.invalidate();
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  return (
    <EditSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('edit')}
      onSubmit={() => void submit()}
      saving={mutation.isPending}
      failure={failure}
    >
      <Field label={t('dateOfJoining')}>
        <DatePicker
          value={form.values.dateOfJoining || null}
          onValueChange={(v) => form.set('dateOfJoining', v ?? '')}
        />
      </Field>
      <Field label={t('employmentType')}>
        <Select
          value={form.values.employmentType}
          onValueChange={(v) => form.set('employmentType', v)}
          options={TYPES.map((x) => ({ value: x, label: t(`types.${x}`) }))}
        />
      </Field>
      <Field
        label={t('confirmationDate')}
        optionalLabel={t('optional')}
        error={err('confirmationDate')}
      >
        <DatePicker
          value={form.values.confirmationDate || null}
          onValueChange={(v) => form.set('confirmationDate', v ?? '')}
        />
      </Field>
      {form.values.employmentType === 'fixed_term' && (
        <Field
          label={t('contractEndDate')}
          optionalLabel={t('optional')}
          hint={t('contractEndHint')}
          error={err('contractEndDate')}
        >
          <DatePicker
            value={form.values.contractEndDate || null}
            onValueChange={(v) => form.set('contractEndDate', v ?? '')}
          />
        </Field>
      )}
    </EditSheet>
  );
}

type Translate = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};

function itemFor(entry: TimelineEntry, t: Translate): TimelineItem {
  const values = {
    from: entry.from ?? '—',
    to: entry.to ?? '—',
    detail: entry.detail ?? '',
    source: entry.sourceLabel,
  };
  const base = { id: entry.id, time: formatDate(entry.date), dateTime: entry.date };
  if (entry.placeholder) {
    return {
      ...base,
      title: t('timeline.restricted', values),
      body: t('timeline.restrictedBody', values),
      tone: 'neutral',
    };
  }
  if (entry.source === 'org' && t.has(`timeline.kinds.${entry.kind}`)) {
    return {
      ...base,
      title: t(`timeline.kinds.${entry.kind}`, values),
      ...(entry.detail ? { body: entry.detail } : {}),
      tone: entry.kind === 'joined' ? 'positive' : entry.kind === 'exited' ? 'neutral' : 'accent',
    };
  }
  if (entry.source === 'movements' && t.has(`timeline.moves.${entry.kind}`)) {
    return {
      ...base,
      title: t(`timeline.moves.${entry.kind}`, values),
      body: [t('timeline.was', { from: values.from }), entry.detail ?? '']
        .filter(Boolean)
        .join(' · '),
      tone: 'positive',
    };
  }
  // An entry another module registered: its own label and values, clearly attributed.
  return {
    ...base,
    title: `${entry.sourceLabel}: ${entry.to ?? entry.kind}`,
    body:
      [entry.from ? t('timeline.was', { from: entry.from }) : '', entry.detail ?? '']
        .filter(Boolean)
        .join(' · ') || undefined,
    tone: 'accent',
  };
}

function TimelineCard({ personId }: { personId: string }) {
  const raw = useTranslations('people.job');
  const loose = useLooseT('people.job');
  const t = Object.assign(loose, { has: (key: string) => raw.has(key as never) }) as Translate;
  const query = trpc.people.profile.timeline.useQuery({ personId }, { retry: false });
  const sources = new Set((query.data ?? []).map((entry) => entry.source));
  sources.delete('org');
  return (
    <Card>
      <CardHeader title={t('timeline.title')} subtitle={t('timeline.subtitle')} />
      {query.isError && <LoadError query={query} title={t('timeline.failed')} />}
      {query.isLoading ? (
        <Skeleton className="h-24" />
      ) : query.isLoadingError ? null : (query.data ?? []).length === 0 ? (
        <EmptyState
          compact
          illustration="documents"
          title={t('timeline.emptyTitle')}
          description={t('timeline.emptyBody')}
        />
      ) : (
        <>
          <Timeline items={[...query.data!].reverse().map((entry) => itemFor(entry, t))} />
          {sources.size > 0 && (
            <p className="mt-4 text-callout text-text-2">
              {t('timeline.sources', { count: sources.size })}
            </p>
          )}
        </>
      )}
    </Card>
  );
}
