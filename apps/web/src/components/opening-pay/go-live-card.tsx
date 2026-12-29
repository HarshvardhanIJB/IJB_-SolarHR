'use client';

import { Badge, Button, Card, Skeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOpeningError } from './hooks';

const NAMES_SHOWN = 8;

/**
 * The go-live checklist's card for pay and tax already paid this year: how many are accounted for
 * and who is missing. Names only, never an amount.
 */
export function OpeningPayGoLiveCard({ number }: { number: number }) {
  const t = useTranslations('openingPay.goLive');
  const fail = useOpeningError();
  const query = trpc.openingPay.progress.useQuery(undefined, { retry: false });
  const data = query.data;
  if (!data)
    return query.isLoadingError ? (
      <LoadError query={query} title={fail(query.error)} />
    ) : (
      <Skeleton className="h-32" rounded="card" />
    );
  const done = data.missing.length === 0;
  return (
    <div data-testid="step-opening-pay">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-headline">
              <span className="num">{number}.</span> {t('title')}
            </h2>
            <p className="mt-1 text-callout text-text-2">{t('text')}</p>
          </div>
          <Badge tone={done ? 'positive' : data.waiting ? 'warning' : 'neutral'}>
            {done ? t('complete') : data.waiting ? t('waiting') : t('todo')}
          </Badge>
        </div>
        <p className="mt-3 text-callout" data-testid="opening-progress">
          {data.needed === 0 ? t('none') : t('progress', { done: data.done, needed: data.needed })}
        </p>
        {data.missing.length > 0 && (
          <div className="mt-2 text-callout text-text-2">
            <p className="font-medium">{t('missing')}</p>
            <ul className="list-disc pl-5" data-testid="opening-missing">
              {data.missing.slice(0, NAMES_SHOWN).map((person) => (
                <li key={person.personId}>{person.name}</li>
              ))}
            </ul>
            {data.missing.length > NAMES_SHOWN && (
              <p>{t('more', { count: data.missing.length - NAMES_SHOWN })}</p>
            )}
          </div>
        )}
        {data.canOpen && (
          <div className="mt-4">
            <Button asChild variant="secondary">
              <Link href="/staff/payroll/opening">{t('open')}</Link>
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
