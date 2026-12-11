'use client';

import {
  Button,
  Card,
  CardHeader,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { HR_REASONS, noticeEnds } from '@solarhr/module-offboarding/pure';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { PersonPicker, useNs } from '../records/shared';
import { day, ExitDate, useExitError, useExitFail } from './shared';

type HrReason = (typeof HR_REASONS)[number];
type Release = 'none' | 'early_release' | 'waiver';

/** HR records an exit: who, the kind, notice start and last working day, any release. */
export function NewExitPage({
  proposalId,
  personId: initialPerson,
  reason: initialReason,
  lastDay: initialLastDay,
}: {
  proposalId?: string;
  personId?: string;
  reason?: string;
  lastDay?: string;
}) {
  const t = useNs('offboarding.form');
  const tr = useNs('offboarding.reason');
  const tl = useNs('offboarding.release');
  const router = useRouter();
  const errorText = useExitError();
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const [personId, setPersonId] = useState(initialPerson ?? '');
  const [search, setSearch] = useState('');
  const [reason, setReason] = useState<HrReason>(
    (HR_REASONS as readonly string[]).includes(initialReason ?? '')
      ? (initialReason as HrReason)
      : 'termination',
  );
  const [noticeStart, setNoticeStart] = useState('');
  const [lastDay, setLastDay] = useState(initialLastDay ?? '');
  const [release, setRelease] = useState<Release>('none');
  const [releaseReason, setReleaseReason] = useState('');
  const [note, setNote] = useState('');
  const people = trpc.offboarding.candidates.useQuery(
    { q: search },
    { enabled: !personId && search.trim().length > 1, retry: false },
  );
  const options = trpc.offboarding.options.useQuery(
    { personId },
    { enabled: Boolean(personId), retry: false },
  );
  const raise = trpc.offboarding.raise.useMutation();
  const data = options.data;
  const noNotice = reason === 'death' || reason === 'disablement';
  // Dates offered are the organisation's, from the server.
  const start = noticeStart || data?.today || '';
  const required = noNotice ? 0 : (data?.noticeDays ?? 0);
  const ends = start ? noticeEnds(start, required) : '';
  const last = lastDay || ends;
  const short = !noNotice && required > 0 && last !== '' && last < ends;

  const send = () =>
    raise.mutate(
      {
        personId,
        reason,
        noticeStart: start,
        lastDay: last,
        release: short ? release : 'none',
        releaseReason: short && release !== 'none' ? releaseReason : null,
        note: note.trim() || null,
        ...(proposalId ? { proposalId } : {}),
      },
      {
        onSuccess: (result) => {
          toast({ title: t('sent'), tone: 'positive' });
          void utils.offboarding.invalidate();
          router.push(`/staff/people/exits/${result.id}`);
        },
        onError: fail,
      },
    );

  return (
    <Page width="reading">
      <PageHeader
        back={{ href: '/staff/people/exits', label: t('back') }}
        title={t('title')}
        subtitle={t('subtitle')}
      />
      <div className="flex flex-col gap-6">
        <Card>
          <CardHeader
            title={t('person')}
            action={
              personId && (
                <Button size="sm" onClick={() => setPersonId('')}>
                  {t('change')}
                </Button>
              )
            }
          />
          {!personId ? (
            <PersonPicker
              label={t('searchPerson')}
              empty={t('noPeople')}
              people={search.trim().length > 1 && !people.isError ? people.data : undefined}
              query={search}
              onQuery={setSearch}
              onPick={setPersonId}
            />
          ) : null}
          {!personId && people.isError && <LoadError query={people} />}
          {!personId ? null : options.isLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : options.isError ? (
            <LoadError query={options} title={errorText(options.error)} />
          ) : (
            <p className="text-body" data-testid="exit-person">
              {data!.personName} · {data!.title}
            </p>
          )}
        </Card>
        {data && (
          <Card>
            <CardHeader title={t('details')} />
            <div className="flex flex-col gap-4">
              <Field label={t('reason')}>
                <Select
                  value={reason}
                  onValueChange={(v) => setReason(v as HrReason)}
                  options={HR_REASONS.map((r) => ({ value: r, label: tr(r) }))}
                  aria-label={t('reason')}
                />
              </Field>
              {!noNotice && (
                <Field
                  label={t('noticeStart')}
                  hint={t('noticeHint', { days: required, date: ends ? day(ends) : '—' })}
                >
                  <ExitDate
                    value={start}
                    onChange={setNoticeStart}
                    today={data.today}
                    label={t('noticeStart')}
                    testId="notice-start"
                  />
                </Field>
              )}
              <Field label={noNotice ? t('lastDayNoNotice') : t('lastDay')}>
                <ExitDate
                  value={last}
                  onChange={setLastDay}
                  today={data.today}
                  label={noNotice ? t('lastDayNoNotice') : t('lastDay')}
                  testId="last-day"
                />
              </Field>
              {short && (
                <>
                  <Field label={t('release')} hint={t('releaseHint')}>
                    <Select
                      value={release}
                      onValueChange={(v) => setRelease(v as Release)}
                      options={(['none', 'early_release', 'waiver'] as const).map((r) => ({
                        value: r,
                        label: tl(r),
                      }))}
                      aria-label={t('release')}
                    />
                  </Field>
                  {release !== 'none' && (
                    <Field label={t('releaseReason')}>
                      <Input
                        value={releaseReason}
                        onChange={(e) => setReleaseReason(e.target.value)}
                        maxLength={300}
                        data-testid="release-reason"
                      />
                    </Field>
                  )}
                </>
              )}
              <Field label={t('note')} hint={t('noteHint')}>
                <Textarea
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={1000}
                  data-testid="exit-note"
                />
              </Field>
              <div>
                <Button
                  variant="primary"
                  loading={raise.isPending}
                  disabled={
                    !last || (short && (release === 'none' || releaseReason.trim().length < 3))
                  }
                  onClick={send}
                  data-testid="raise-exit"
                >
                  {t('send')}
                </Button>
              </div>
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
