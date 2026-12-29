'use client';

import { Banner, Card, SectionHeader, Switch, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';

/** A person's own switch for their Microsoft 365 calendar; nothing while the company's is off. */
export function OwnCalendarSection() {
  const t = useTranslations('calendarSync');
  const utils = trpc.useUtils();
  const mine = trpc.calendarSync.mine.useQuery(undefined, { retry: false });
  const set = trpc.calendarSync.setMine.useMutation({
    onSuccess: () => void utils.calendarSync.mine.invalidate(),
    onError: () => toast({ title: t('errors.generic'), tone: 'negative' }),
  });
  if (mine.isError) {
    return (
      <section className="mb-10">
        <LoadError query={{ refetch: mine.refetch }} title={t('loadFailed')} />
      </section>
    );
  }
  if (!mine.data?.company) return null;
  return (
    <section aria-labelledby="own-calendar-heading" className="mb-10">
      <SectionHeader
        title={<span id="own-calendar-heading">{t('own.title')}</span>}
        description={t('own.body')}
      />
      <Card className="flex flex-col gap-4">
        <Switch
          label={t('own.label')}
          description={t('own.offNote')}
          checked={mine.data.on}
          disabled={set.isPending}
          onCheckedChange={(on) => set.mutate({ on })}
        />
        {mine.data.on && mine.data.problem && (
          <Banner tone="warning" title={t(`own.${mine.data.problem}`)} />
        )}
      </Card>
    </section>
  );
}
