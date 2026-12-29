'use client';

import {
  Banner,
  Button,
  Card,
  Combobox,
  DatePicker,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  SkeletonText,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DecisionButtons, useDecidable } from './decision';
import { formatDay, useAccess, useErrorText } from './hooks';
import { LeaveSectionNav } from './section-nav';

const monthName = (locale: string, month: number) =>
  new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, month - 1, 1)),
  );

/**
 * The company's leave settings: when the leave year starts (a change needs a second person), when HR
 * is told of an absence without leave, and the postings away from base that earn site rotation leave.
 */
export function SettingsPage() {
  const t = useTranslations('leave.settings');
  const errorText = useErrorText();
  const current = trpc.leave.settings.get.useQuery(undefined, { retry: false });
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<LeaveSectionNav inHeader />} />
      {current.isLoadingError && <LoadError query={current} title={errorText(current.error)} />}
      {current.isLoading && <SkeletonText lines={4} />}
      {current.data && (
        <div className="flex flex-col gap-8">
          <YearStarts today={current.data.today} />
          <AbsenceForm
            initial={current.data.absenceAlertDays}
            backdate={current.data.postingBackdateDays}
            credit={current.data.compOffCreditDays}
          />
          <Postings today={current.data.today} />
        </div>
      )}
    </Page>
  );
}

function YearStarts({ today }: { today: string }) {
  const t = useTranslations('leave.settings');
  const locale = useLocale();
  const errorText = useErrorText();
  const access = useAccess();
  const utils = trpc.useUtils();
  const list = trpc.leave.settings.yearStarts.useQuery(undefined, { retry: false });
  const propose = trpc.leave.settings.proposeYearStart.useMutation();
  const decidable = useDecidable('leave.year_start');
  const [month, setMonth] = useState('4');
  const [year, setYear] = useState(String(Number(today.slice(0, 4)) + 1));
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Card>
      <section aria-labelledby="year-start" className="flex flex-col gap-4">
        <div>
          <h2 id="year-start" className="text-headline">
            {t('yearStart')}
          </h2>
          <p className="text-callout text-text-2">{t('yearStartHint')}</p>
        </div>
        <ul className="flex flex-col gap-2 text-callout">
          {(list.data ?? []).length === 0 && <li>{t('calendarYear')}</li>}
          {(list.data ?? []).map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-3">
              <span>
                {t(item.status === 'approved' ? 'yearFrom' : 'yearWaiting', {
                  month: monthName(locale, item.startMonth),
                  date: formatDay(item.effectiveFrom, locale, 'full'),
                })}
              </span>
              {item.status === 'pending' &&
                item.approvalRequestId &&
                decidable.has(item.approvalRequestId) && (
                  <DecisionButtons
                    requestId={item.approvalRequestId}
                    subject={t('yearStart')}
                    onDone={() => void utils.leave.invalidate()}
                  />
                )}
            </li>
          ))}
        </ul>
        {access.settings && (
          <form
            className="grid gap-3 sm:grid-cols-[1fr_1fr_auto]"
            aria-label={t('proposeYear')}
            onSubmit={async (e) => {
              e.preventDefault();
              setFailure(null);
              try {
                await propose.mutateAsync({
                  startMonth: Number(month),
                  effectiveFrom: `${year}-${month.padStart(2, '0')}-01`,
                });
                await utils.leave.invalidate();
                toast({ tone: 'positive', title: t('proposed') });
              } catch (error) {
                setFailure(errorText(error));
              }
            }}
          >
            <Field label={t('month')}>
              <Select
                aria-label={t('month')}
                value={month}
                onValueChange={setMonth}
                options={Array.from({ length: 12 }, (_, i) => ({
                  value: String(i + 1),
                  label: monthName(locale, i + 1),
                }))}
              />
            </Field>
            <Field label={t('fromYear')}>
              <Input
                inputMode="numeric"
                value={year}
                maxLength={4}
                onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
            <Button type="submit" className="self-end" loading={propose.isPending}>
              {t('proposeYear')}
            </Button>
          </form>
        )}
        {failure && <Banner tone="negative" title={failure} />}
      </section>
    </Card>
  );
}

function AbsenceForm({
  initial,
  backdate,
  credit,
}: {
  initial: number | null;
  backdate: number | null;
  credit: number | null;
}) {
  const t = useTranslations('leave.settings');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const save = trpc.leave.settings.save.useMutation();
  const [days, setDays] = useState(initial === null ? '' : String(initial));
  const [late, setLate] = useState(backdate === null ? '' : String(backdate));
  const [due, setDue] = useState(credit === null ? '' : String(credit));
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Card>
      <form
        className="flex max-w-md flex-col gap-4"
        aria-label={t('absenceDays')}
        onSubmit={async (e) => {
          e.preventDefault();
          setFailure(null);
          try {
            await save.mutateAsync({
              absenceAlertDays: days === '' ? null : Number(days),
              postingBackdateDays: late === '' ? null : Number(late),
              compOffCreditDays: due === '' ? null : Number(due),
            });
            await utils.leave.invalidate();
            toast({ tone: 'positive', title: t('saved') });
          } catch (error) {
            setFailure(errorText(error));
          }
        }}
      >
        {failure && <Banner tone="negative" title={failure} />}
        <Field label={t('compOffCreditDays')} hint={t('compOffCreditHint')}>
          <Input
            inputMode="numeric"
            value={due}
            onChange={(e) => setDue(e.target.value.replace(/\D/g, ''))}
            placeholder={t('never')}
          />
        </Field>
        <Field label={t('absenceDays')} hint={t('absenceHint')}>
          <Input
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
            placeholder={t('never')}
          />
        </Field>
        <Field label={t('backdateDays')} hint={t('backdateHint')}>
          <Input
            inputMode="numeric"
            value={late}
            onChange={(e) => setLate(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <Button type="submit" variant="primary" className="self-start" loading={save.isPending}>
          {t('save')}
        </Button>
      </form>
    </Card>
  );
}

function Postings({ today }: { today: string }) {
  const t = useTranslations('leave.settings');
  const locale = useLocale();
  const errorText = useErrorText();
  const access = useAccess();
  const utils = trpc.useUtils();
  const list = trpc.leave.settings.postings.useQuery(undefined, { retry: false });
  const choices = trpc.leave.settings.choices.useQuery(undefined, {
    enabled: access.settings,
    retry: false,
  });
  const save = trpc.leave.settings.savePosting.useMutation();
  const end = trpc.leave.settings.endPosting.useMutation();
  const decidable = useDecidable('leave.posting');
  const [reason, setReason] = useState('');
  const [personId, setPersonId] = useState('');
  const [site, setSite] = useState('');
  const [base, setBase] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const places = (choices.data?.locations ?? []).map((l) => ({ value: l.id, label: l.name }));
  const day = (date: string) => formatDay(date, locale, 'full');
  return (
    <section aria-labelledby="postings" className="flex flex-col gap-4">
      <div>
        <h2 id="postings" className="text-headline">
          {t('postingsTitle')}
        </h2>
        <p className="text-callout text-text-2">{t('postingsText')}</p>
      </div>
      {list.isLoadingError && <LoadError query={list} title={errorText(list.error)} />}
      {access.settings && (
        <form
          className="grid gap-3 sm:grid-cols-2"
          aria-label={t('addPosting')}
          onSubmit={async (e) => {
            e.preventDefault();
            setFailure(null);
            try {
              await save.mutateAsync({
                personId,
                siteLocationId: site,
                baseLocationId: base,
                fromDate: from,
                toDate: to || null,
                reason: reason || null,
              });
              await utils.leave.settings.invalidate();
              toast({ tone: 'positive', title: t('postingSent') });
            } catch (error) {
              setFailure(errorText(error));
            }
          }}
        >
          <Field label={t('person')}>
            <Combobox
              aria-label={t('person')}
              value={personId || null}
              onValueChange={(v) => setPersonId(v ?? '')}
              options={(choices.data?.people ?? []).map((p) => ({ value: p.id, label: p.name }))}
            />
          </Field>
          <Field label={t('site')}>
            <Select aria-label={t('site')} value={site} onValueChange={setSite} options={places} />
          </Field>
          <Field label={t('base')} hint={t('baseHint')}>
            <Select aria-label={t('base')} value={base} onValueChange={setBase} options={places} />
          </Field>
          <Field label={t('from')}>
            <DatePicker
              value={from || null}
              today={today}
              onValueChange={(d) => setFrom(d ?? '')}
            />
          </Field>
          <Field label={t('to')} hint={t('toHint')}>
            <DatePicker value={to || null} today={today} onValueChange={(d) => setTo(d ?? '')} />
          </Field>
          <Field label={t('reason')} hint={t('reasonHint')}>
            <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button
            type="submit"
            className="self-end"
            disabled={!personId || !site || !base || !from}
            loading={save.isPending}
          >
            {t('addPosting')}
          </Button>
        </form>
      )}
      {failure && <Banner tone="negative" title={failure} />}
      <ul className="flex flex-col divide-y divide-border" data-testid="postings">
        {(list.data ?? []).map((posting) => (
          <li key={posting.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
            <span className="flex flex-col text-callout">
              <span>
                {t(posting.toDate ? 'postingLine' : 'postingOpen', {
                  name: posting.personName,
                  site: posting.siteName,
                  base: posting.baseName,
                  from: day(posting.fromDate),
                  to: posting.toDate ? day(posting.toDate) : '',
                })}
              </span>
              <span className="text-text-2">
                {posting.distanceKm === null
                  ? t('noDistance')
                  : t('distance', { km: posting.distanceKm })}
                {posting.underKm !== null && ` · ${t('underDistance', { km: posting.underKm })}`}
              </span>
              <span className="text-text-2">
                {t(`postingStates.${posting.status as 'approved'}`)}
                {posting.reason && ` · ${posting.reason}`}
              </span>
            </span>
            {posting.approvalRequestId && decidable.has(posting.approvalRequestId) && (
              <DecisionButtons
                requestId={posting.approvalRequestId}
                subject={posting.personName}
                onDone={() => void utils.leave.invalidate()}
              />
            )}
            {access.settings && !posting.toDate && posting.status === 'approved' && (
              <Button
                size="sm"
                loading={end.isPending}
                onClick={async () => {
                  setFailure(null);
                  try {
                    await end.mutateAsync({ id: posting.id, toDate: today });
                    await utils.leave.settings.invalidate();
                    toast({ tone: 'positive', title: t('saved') });
                  } catch (error) {
                    setFailure(errorText(error));
                  }
                }}
              >
                {t('endToday')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
