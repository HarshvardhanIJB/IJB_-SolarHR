'use client';

import {
  Banner,
  Button,
  Card,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { dayText, useMoney } from '../loans/hooks';
import { RegimeComparison } from './comparison';
import { monthLabel, useTaxError } from './hooks';
import { ItemsPanel } from './items-panel';

/** The employee's tax: the window, the two regimes, the monthly deduction and the declaration. */
export function MyTaxPage() {
  const t = useTranslations('taxDeclarations.mine');
  const tr = useTranslations('taxDeclarations.regime');
  const tw = useTranslations('taxDeclarations.wizard');
  const router = useRouter();
  const year = useSearchParams().get('year');
  const fail = useTaxError();
  const money = useMoney();
  const query = trpc.taxDeclarations.mine.useQuery(year ? { taxYear: year } : undefined, {
    retry: false,
  });

  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  const data = query.data;
  if (!data)
    return (
      <Page>
        <PageHeader title={t('title')} size="medium" />
        <Banner tone="info" title={t('noRules')} />
      </Page>
    );

  const canDeclare =
    data.declarationOpen || data.regime.reopen === 'approved' || data.regime.withinChangeMonths;
  const rejected = data.items.filter((i) => i.status === 'rejected').length;
  const declared = data.inForce;
  const deductions = data.items
    .filter((i) => i.kind === 'head' || i.kind === 'home_loan')
    .reduce((sum, i) => sum + BigInt(i.declared), 0n);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle', {
          year: data.year.label,
          from: dayText(data.year.start),
          to: dayText(data.year.end),
        })}
        size="medium"
        actions={
          canDeclare ? (
            <Button asChild variant="primary">
              <Link href={`/staff/me/tax/declare?year=${data.year.label}`}>
                {data.draft ? t('continueDraft') : declared ? t('change') : t('declare')}
              </Link>
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4">
        {data.years.length > 1 && (
          <SegmentedControl
            aria-label={t('yearLabel')}
            value={data.year.label}
            onValueChange={(v) => router.replace(`/staff/me/tax?year=${v}`)}
            options={data.years.map((y) => ({ value: y.label, label: y.label }))}
          />
        )}
        {data.declarationOpen && data.declarationCloses ? (
          <Banner tone="info" title={t('windowOpen', { date: dayText(data.declarationCloses) })}>
            {t('windowOpenText')}
          </Banner>
        ) : data.window ? (
          <Banner tone="info" title={t('windowClosed')}>
            {t('windowClosedText')}
          </Banner>
        ) : (
          <Banner tone="info" title={t('noWindow')} />
        )}
        {data.window && (
          <p className="text-callout text-text-2" data-testid="tax-cutoff">
            {data.proofsOpen && data.proofsClose
              ? `${t('proofsOpen', { date: dayText(data.proofsClose) })}. `
              : ''}
            {t('cutoff', { month: monthLabel(data.window.verifiedOnlyFrom) })}
          </p>
        )}
        {rejected > 0 && (
          <Banner tone="negative" title={t('rejectedTitle', { count: rejected })}>
            {t('rejectedText')}
          </Banner>
        )}
        {data.draft && <Banner tone="warning" title={t('draftNote')} />}
        {data.notCounted.length > 0 && (
          <Banner tone="warning" title={t('notCountedTitle')}>
            <span data-testid="tax-not-counted">
              {data.notCounted
                .map((n) =>
                  n.key === 'rent'
                    ? t('notCountedRent', { amount: money(n.amount) })
                    : t('notCountedOther', { amount: money(n.amount) }),
                )
                .join(' ')}
            </span>
          </Banner>
        )}

        <section aria-labelledby="tax-compare" className="flex flex-col gap-2">
          <h2 id="tax-compare" className="text-title-2">
            {tr(data.regime.effective)}
          </h2>
          {data.regime.locked && (
            <p className="text-callout text-text-2" data-testid="regime-locked">
              {tw('regimeLocked')}
            </p>
          )}
          <RegimeComparison taxYear={data.year.label} basis="submitted" />
        </section>

        <section aria-labelledby="tax-declaration" className="flex flex-col gap-3">
          <h2 id="tax-declaration" className="text-title-2">
            {t('declarationTitle')}
          </h2>
          {!declared ? (
            <p className="text-callout text-text-2">
              {t('nothing', { regime: tr(data.regime.effective).toLowerCase() })}
            </p>
          ) : (
            <Card padding="md" data-testid="declaration-summary">
              <p className="text-callout text-text-2">
                {declared.source === 'onboarding'
                  ? t('fromOnboarding')
                  : t('declarationVersion', {
                      version: declared.versionNo,
                      date: dayText(declared.submittedOn),
                    })}
              </p>
              {(deductions > 0n || data.items.length === 0) && (
                <p className="num mt-1 text-callout">
                  {deductions > 0n
                    ? `${tw('summaryDeductions')}: ${money(deductions)}`
                    : tw('reviewNothing')}
                </p>
              )}
            </Card>
          )}
          <h3 className="text-headline">{t('items')}</h3>
          <ItemsPanel taxYear={data.year.label} items={data.items} proofsOpen={data.proofsOpen} />
        </section>

        {data.history.length > 0 && (
          <section aria-labelledby="tax-history" className="flex flex-col gap-1">
            <h2 id="tax-history" className="text-headline">
              {t('history')}
            </h2>
            <ul className="text-callout text-text-2">
              {data.history.map((v) => (
                <li key={v.versionNo}>
                  {t('historyRow', {
                    version: v.versionNo,
                    regime: v.regime ? tr(v.regime) : t('defaultRegime'),
                    date: dayText(v.submittedOn),
                  })}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Page>
  );
}
