'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DescriptionList,
  PageSkeleton,
  RecordPage,
  TabPanel,
  toast,
} from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { formatMilli } from '@solarhr/module-incentives/client';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CYCLE_TONE, dayText, periodText, useIncentiveError, useMoney, useStepText } from './hooks';

/** One of the person's own statements: the rule in words, their inputs, the working and the amount. */
export function StatementPage({ cycleId }: { cycleId: string }) {
  const t = useTranslations('incentives.statement');
  const status = useTranslations('incentives.cycleStatus');
  const kind = useTranslations('incentives.lineKind');
  const money = useMoney();
  const stepText = useStepText();
  const errorText = useIncentiveError();
  const statement = trpc.incentives.mine.get.useQuery({ cycleId }, { retry: false });
  const link = trpc.incentives.mine.link.useMutation({
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  if (statement.isLoadingError)
    return (
      <div className="p-6">
        <LoadError query={statement} />
      </div>
    );
  if (!statement.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const s = statement.data;
  const details = [
    { label: t('scheme'), value: s.schemeName },
    { label: t('period'), value: periodText(s.periodFrom, s.periodTo) },
    ...(s.paidOn ? [{ label: t('paidOn'), value: dayText(s.paidOn) }] : []),
    {
      label: t('amount'),
      value: (
        <span className="num" data-testid="statement-amount">
          {money(s.netPaise)}
        </span>
      ),
    },
  ];
  return (
    <RecordPage
      notice={statement.isError ? <LoadError query={statement} /> : undefined}
      header={{
        title: s.serial,
        subtitle: s.schemeName,
        back: { href: '/staff/me/incentives', label: t('back') },
        meta: (
          <Badge tone={CYCLE_TONE[s.status] ?? 'neutral'} icon={false}>
            {status(s.status as never)}
          </Badge>
        ),
        actions:
          s.document === 'ready' ? (
            <Button
              leading={<Download />}
              loading={link.isPending}
              onClick={() => link.mutate({ cycleId })}
              data-testid="statement-download"
            >
              {t('download')}
            </Button>
          ) : undefined,
      }}
      tabs={[
        { value: 'working', label: t('tabWorking') },
        { value: 'inputs', label: t('tabInputs'), count: s.inputs.length },
        { value: 'rule', label: t('tabRule') },
      ]}
      aside={
        <Card padding="md">
          <h2 className="mb-3 text-headline">{t('details')}</h2>
          <DescriptionList items={details} columns={1} />
        </Card>
      }
    >
      <TabPanel value="working">
        <div className="flex flex-col gap-4" data-testid="statement-working">
          {s.held && (
            <Banner tone="warning" title={t('heldTitle')}>
              {t('heldText')}
            </Banner>
          )}
          {s.status === 'approved' && (
            <Banner tone="info" title={t('approvedTitle')}>
              {t('approvedText')}
            </Banner>
          )}
          {s.lines.map((l, i) => (
            <Card key={i} padding="md">
              <div className="mb-2 flex items-center justify-between gap-3">
                <h2 className="text-headline">{kind(l.kind as never)}</h2>
                <span className="num text-headline">{money(l.amountPaise)}</span>
              </div>
              <ul className="flex flex-col gap-1 text-callout">
                {l.steps.map((step, j) => (
                  <li key={j}>{stepText(step)}</li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      </TabPanel>
      <TabPanel value="inputs">
        {s.inputs.length === 0 ? (
          <p className="text-callout text-text-2">{t('noInputs')}</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="statement-inputs">
            {s.inputs.map((i, n) => (
              <li key={n} className="text-callout">
                {i.ref || i.measureKey} · {dayText(i.occurredOn)} ·{' '}
                {i.kind === 'share'
                  ? t('yourShare', {
                      share: i.shareBps !== null ? `${i.shareBps / 100}%` : (i.role ?? ''),
                    })
                  : formatMilli(BigInt(i.valueMilli ?? '0'))}
                {i.kind === 'team' ? ` · ${t('team')}` : ''}
                {i.late ? ` · ${t('late')}` : ''}
              </li>
            ))}
          </ul>
        )}
      </TabPanel>
      <TabPanel value="rule">
        <Card padding="md">
          <ul className="flex flex-col gap-1 text-callout">
            {s.rule.map((w, i) => (
              <li key={i}>{stepText(w)}</li>
            ))}
          </ul>
        </Card>
      </TabPanel>
    </RecordPage>
  );
}
