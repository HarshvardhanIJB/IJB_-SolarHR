'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Field,
  FormSection,
  Input,
  Page,
  PageHeader,
  Skeleton,
  Tile,
  TileGrid,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import type { RouterOutputs } from '../org/hooks';

type Status = RouterOutputs['backup']['status'];
type Tone = 'neutral' | 'positive' | 'warning' | 'negative';

function useAge() {
  const t = useTranslations('backup.backup');
  return (hours: number) =>
    hours >= 48 ? t('ageDays', { days: Math.floor(hours / 24) }) : t('age', { hours });
}

function size(bytes: number | null): string {
  if (bytes === null) return '–';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The administrator's view of backups: last backup, last restore test, what is not set up. */
export function BackupPage() {
  const t = useTranslations('backup');
  const query = trpc.backup.status.useQuery(undefined, { retry: false });
  return (
    <Page>
      <PageHeader title={t('page.title')} subtitle={t('page.subtitle')} />
      {query.isError && <LoadError query={query} title={t('page.loadError')} />}
      {!query.data ? (
        query.isLoadingError ? null : (
          <Skeleton className="h-64" rounded="card" />
        )
      ) : query.data.mode === 'demo' ? (
        <Banner tone="info" title={t('page.demoTitle')}>
          {t('page.demoText')}
        </Banner>
      ) : (
        <Content status={query.data} />
      )}
    </Page>
  );
}

function Content({ status }: { status: Status }) {
  const t = useTranslations('backup');
  const age = useAge();
  const last = status.lastBackup;
  const test = status.lastRestoreTest;
  const backupTone: Tone = !last
    ? 'warning'
    : last.status === 'failed'
      ? 'negative'
      : status.stale
        ? 'negative'
        : 'positive';
  const testTone: Tone = !test
    ? 'neutral'
    : test.status === 'ok'
      ? 'positive'
      : test.status === 'failed'
        ? 'negative'
        : 'neutral';
  return (
    <div className="flex flex-col gap-6" data-testid="backup-status">
      {status.gaps.length > 0 && (
        <Banner tone="warning" title={t('gapsTitle')}>
          <ul className="list-disc pl-5">
            {status.gaps.map((gap) => (
              <li key={gap}>{t(`gap.${gap}` as never)}</li>
            ))}
          </ul>
        </Banner>
      )}
      {status.stale && (
        <Banner
          tone="negative"
          title={
            last || status.lastGood
              ? t('backup.staleTitle', { hours: status.staleAfterHours })
              : t('backup.neverTitle')
          }
        >
          {t('backup.staleText')}
        </Banner>
      )}
      {status.restoreOverdue && !status.stale && (
        <Banner tone="warning" title={t('test.overdueTitle')}>
          {t('test.overdueText')}
        </Banner>
      )}
      {test?.status === 'failed' && (
        <Banner tone="negative" title={t('test.failedTitle')}>
          {test.error}
        </Banner>
      )}
      <TileGrid>
        <Tile span={2}>
          <Card>
            <p className="text-callout font-medium text-text-2">{t('tiles.lastBackup')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Badge tone={backupTone}>
                {last ? t(`backup.${last.status}`) : t('backup.none')}
              </Badge>
              {last && <span className="text-headline">{age(last.ageHours)}</span>}
            </div>
            {last && (
              <ul className="mt-3 flex flex-col gap-1 text-callout text-text-2">
                <li>{t('backup.size', { size: size(last.sizeBytes) })}</li>
                {last.migrationLevel !== null && (
                  <li>{t('backup.migration', { level: last.migrationLevel })}</li>
                )}
                <li>{last.secondCopy ? t('backup.secondCopy') : t('backup.noSecondCopy')}</li>
                {last.status === 'ok' && (
                  <li data-testid="restore-tested">
                    {last.restoreTested ? t('backup.restoreTested') : t('backup.notYetTested')}
                  </li>
                )}
                {last.status === 'ok' && status.secondBucketSet && !last.secondCopy && (
                  <li className="text-negative">{t('backup.secondCopyFailed')}</li>
                )}
                {last.error && <li className="text-negative">{last.error}</li>}
                {status.lastGood && (
                  <li>{t('backup.lastGood', { when: age(status.lastGood.ageHours) })}</li>
                )}
              </ul>
            )}
          </Card>
        </Tile>
        <Tile span={2}>
          <Card>
            <p className="text-callout font-medium text-text-2">{t('tiles.restoreTest')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Badge tone={testTone}>{test ? t(`test.${test.status}`) : t('test.none')}</Badge>
              {test && <span className="text-headline">{age(test.ageHours)}</span>}
            </div>
            {test && test.checks.length > 0 && (
              <div className="mt-3">
                <p className="text-callout font-medium">{t('test.checksTitle')}</p>
                <ul className="mt-1 flex flex-col gap-1 text-callout text-text-2">
                  {test.checks.map((check) => (
                    <li key={check.name} className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          check.status === 'ok'
                            ? 'positive'
                            : check.status === 'failed'
                              ? 'negative'
                              : 'neutral'
                        }
                      >
                        {t(`test.status.${check.status}`)}
                      </Badge>
                      <span>
                        {t.has(`test.check.${check.name}` as never)
                          ? t(`test.check.${check.name}` as never)
                          : check.name}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        </Tile>
        <Tile span={2}>
          <Card>
            <p className="text-callout font-medium text-text-2">{t('tiles.documents')}</p>
            <ul className="mt-2 flex flex-col gap-1 text-callout text-text-2">
              <li>
                {t('documents.summary', {
                  count: status.documents.objects,
                  size: size(status.documents.totalBytes),
                })}
              </li>
              {status.gaps.includes('noSecondBucket') ? (
                <li>{t('documents.noSecond')}</li>
              ) : (
                <li>{t('documents.copied', { count: status.documents.copied })}</li>
              )}
              {status.documents.problems > 0 && (
                <li className="text-negative">
                  {t('documents.problems', { count: status.documents.problems })}
                </li>
              )}
            </ul>
          </Card>
        </Tile>
        <Tile span={2}>
          <Card>
            <p className="text-callout font-medium text-text-2">{t('tiles.kept')}</p>
            <p className="mt-2 text-title-1" data-testid="backups-kept">
              {status.kept}
            </p>
          </Card>
        </Tile>
      </TileGrid>
      <RetentionForm retention={status.retention} schedule={status.schedule} />
    </div>
  );
}

function RetentionForm({
  retention,
  schedule,
}: {
  retention: Status['retention'];
  schedule: Status['schedule'];
}) {
  const t = useTranslations('backup');
  const utils = trpc.useUtils();
  const [values, setValues] = useState({
    daily: String(retention.keepDaily),
    weekly: String(retention.keepWeekly),
    monthly: String(retention.keepMonthly),
    backupAt: schedule.backupAt,
    restoreTestAt: schedule.restoreTestAt,
  });
  useEffect(() => {
    setValues({
      daily: String(retention.keepDaily),
      weekly: String(retention.keepWeekly),
      monthly: String(retention.keepMonthly),
      backupAt: schedule.backupAt,
      restoreTestAt: schedule.restoreTestAt,
    });
  }, [
    retention.keepDaily,
    retention.keepWeekly,
    retention.keepMonthly,
    schedule.backupAt,
    schedule.restoreTestAt,
  ]);
  const [error, setError] = useState<string | null>(null);
  const save = trpc.backup.saveRetention.useMutation({
    onSuccess: async () => {
      setError(null);
      toast({ title: t('retention.saved'), tone: 'positive' });
      await utils.backup.status.invalidate();
    },
    onError: (e) =>
      setError(
        e.message.includes('retention') ? t('errors.retention.invalid') : t('errors.generic'),
      ),
  });
  const number = (text: string) => (/^\d+$/.test(text) ? Number(text) : NaN);
  return (
    <FormSection title={t('retention.title')} description={t('retention.description')}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const keepDaily = number(values.daily);
          const keepWeekly = number(values.weekly);
          const keepMonthly = number(values.monthly);
          if ([keepDaily, keepWeekly, keepMonthly].some(Number.isNaN)) {
            setError(t('retention.invalid'));
            return;
          }
          if (
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.backupAt) ||
            !/^([01]\d|2[0-3]):[0-5]\d$/.test(values.restoreTestAt)
          ) {
            setError(t('retention.invalidTime'));
            return;
          }
          save.mutate({
            keepDaily,
            keepWeekly,
            keepMonthly,
            backupAt: values.backupAt,
            restoreTestAt: values.restoreTestAt,
          });
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('retention.daily')}>
            <Input
              inputMode="numeric"
              value={values.daily}
              onChange={(e) => setValues({ ...values, daily: e.target.value })}
            />
          </Field>
          <Field label={t('retention.weekly')}>
            <Input
              inputMode="numeric"
              value={values.weekly}
              onChange={(e) => setValues({ ...values, weekly: e.target.value })}
            />
          </Field>
          <Field label={t('retention.monthly')}>
            <Input
              inputMode="numeric"
              value={values.monthly}
              onChange={(e) => setValues({ ...values, monthly: e.target.value })}
            />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('retention.backupAt')} hint={t('retention.timeHint')}>
            <Input
              inputMode="numeric"
              value={values.backupAt}
              onChange={(e) => setValues({ ...values, backupAt: e.target.value })}
            />
          </Field>
          <Field label={t('retention.restoreTestAt')}>
            <Input
              inputMode="numeric"
              value={values.restoreTestAt}
              onChange={(e) => setValues({ ...values, restoreTestAt: e.target.value })}
            />
          </Field>
        </div>
        {error && (
          <p role="alert" className="text-callout text-negative">
            {error}
          </p>
        )}
        <div>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {t('retention.save')}
          </Button>
        </div>
      </form>
    </FormSection>
  );
}
