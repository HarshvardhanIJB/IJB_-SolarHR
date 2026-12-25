'use client';

import {
  Banner,
  Button,
  Card,
  CollectionPage,
  Combobox,
  DatePicker,
  EmptyState,
  Field,
  SegmentedControl,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayText, useBenefitAccess, useBenefitError, useMoney } from './hooks';
import { BenefitsNav } from './section-nav';
import { EnrolmentBadge } from './status';

/** Enrolments waiting for approval (and, on request, all of them), and HR's way to open a window. */
export function EnrolmentsPage() {
  const t = useTranslations('benefits.enrolments');
  const money = useMoney();
  const access = useBenefitAccess();
  const [show, setShow] = useState<'waiting' | 'all'>('waiting');
  const [opening, setOpening] = useState(false);
  const list = trpc.benefits.enrolments.list.useQuery(
    { waiting: show === 'waiting' },
    { retry: false },
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.manage ? (
            <Button onClick={() => setOpening(true)} data-testid="open-window">
              {t('openWindow')}
            </Button>
          ) : undefined,
        }}
        above={
          <>
            <BenefitsNav />
            <SegmentedControl
              value={show}
              onValueChange={(v) => setShow(v as 'waiting' | 'all')}
              options={[
                { value: 'waiting', label: t('waiting') },
                { value: 'all', label: t('all') },
              ]}
              aria-label={t('show')}
            />
            {list.isError && <LoadError query={list} />}
          </>
        }
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : list.data.length === 0 ? (
            <EmptyState
              illustration="done"
              title={t(show === 'waiting' ? 'noneWaiting' : 'none')}
              description={t('emptyText')}
            />
          ) : (
            <ul className="flex flex-col gap-2">
              {list.data.map((e) => (
                <li key={e.id}>
                  <Card className="flex flex-col gap-1" data-testid="enrolment-row">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <Link
                        href={`/staff/benefits/enrolments/${e.id}`}
                        className="text-callout underline"
                      >
                        {e.fullName}
                        {e.employeeCode ? ` · ${e.employeeCode}` : ''}
                      </Link>
                      <EnrolmentBadge status={e.status} />
                    </div>
                    <p className="text-caption text-text-2">
                      {e.policyName}
                      {e.writeOffPaise === null
                        ? ` · ${t('covers', { count: e.members })} · ${t('from', { date: dayText(e.effectiveFrom) })}`
                        : ''}
                    </p>
                    <p className="num text-callout">
                      {e.writeOffPaise === null
                        ? t('share', { amount: money(e.annualEmployeePaise) })
                        : t('writeOff', { amount: money(e.writeOffPaise) })}
                    </p>
                  </Card>
                </li>
              ))}
            </ul>
          )
        }
      />
      {access.manage && <OpenWindowSheet open={opening} onClose={() => setOpening(false)} />}
    </>
  );
}

const EVERY = 'every';

function OpenWindowSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('benefits.openWindow');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const today = useOrgToday();
  const staff = trpc.benefits.staff.list.useQuery(undefined, { enabled: open, retry: false });
  const policies = trpc.benefits.policies.list.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const [person, setPerson] = useState<string | null>(null);
  const [policy, setPolicy] = useState(EVERY);
  const [closes, setCloses] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const send = trpc.benefits.staff.openWindow.useMutation({
    onSuccess: () => {
      toast({ title: t('opened'), tone: 'positive' });
      setPerson(null);
      setNote('');
      setCloses(null);
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    if (!person || !closes || note.trim().length < 5) {
      setError(t('incomplete'));
      return;
    }
    send.mutate({
      personId: person,
      policyId: policy === EVERY ? null : policy,
      closesOn: closes,
      note: note.trim(),
    });
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={send.isPending}
              onClick={submit}
              data-testid="window-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {staff.isError && <LoadError query={staff} />}
          <Field label={t('person')} required>
            <Combobox
              value={person}
              onValueChange={setPerson}
              options={(staff.data ?? []).map((p) => ({
                value: p.personId,
                label: p.fullName,
                ...(p.employeeCode ? { hint: p.employeeCode } : {}),
              }))}
              placeholder={t('pickPerson')}
              searchPlaceholder={t('search')}
              aria-label={t('person')}
            />
          </Field>
          <Field label={t('policy')} required>
            <Select
              value={policy}
              onValueChange={setPolicy}
              options={[
                { value: EVERY, label: t('every') },
                ...(policies.data ?? [])
                  .filter((p) => p.status === 'active')
                  .map((p) => ({ value: p.id, label: p.name })),
              ]}
              aria-label={t('policy')}
            />
          </Field>
          <Field label={t('closes')} required>
            <DatePicker
              value={closes}
              onValueChange={setCloses}
              min={today}
              aria-label={t('closes')}
            />
          </Field>
          <Field label={t('note')} required>
            <Textarea
              rows={3}
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-label={t('note')}
              data-testid="window-note"
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
