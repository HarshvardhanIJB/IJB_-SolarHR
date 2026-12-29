'use client';

import { Badge, Button, Card, CardHeader, toast } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { formatDay, formatMinutes, useErrorText } from './hooks';

/**
 * The overtime register of a period and HR's verification of it. The amounts are the pay run's; the
 * exported register under statutory registers adds them.
 */
export function OvertimeRegister({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.overtimeRegister');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const register = trpc.periodClose.overtime.register.useQuery({ periodId }, { retry: false });
  const verify = trpc.periodClose.overtime.verifyRegister.useMutation({
    onSuccess: () => {
      toast({ title: t('verifiedToast'), tone: 'positive' });
      void utils.periodClose.invalidate();
    },
    onError: (error) => {
      toast({ title: errorText(error), tone: 'negative' });
      // Refused because it changed: show it as it is now.
      void utils.periodClose.invalidate();
    },
  });
  // A failed refresh is said above what is already loaded, which stays.
  const error = register.isError && (
    <LoadError query={register} title={errorText(register.error)} />
  );
  const data = register.data;
  // A verification stays in sight even where nothing is left of what it verified.
  if (!data || (data.lines.length === 0 && !data.verification)) return <>{error}</>;
  const verification = data.verification;
  return (
    <Card className="mt-6">
      {error}
      <CardHeader title={t('title')} subtitle={t(data.required ? 'noteRequired' : 'note')} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {verification ? (
          <>
            <Badge tone={verification.stale ? 'warning' : 'positive'}>
              {t(verification.stale ? 'stale' : 'verified')}
            </Badge>
            <span className="text-callout text-text-2">
              {t('verifiedBy', {
                name: verification.byName,
                date: formatDay(verification.at.slice(0, 10), locale),
              })}
            </span>
          </>
        ) : (
          <Badge tone="neutral">{t('notVerified')}</Badge>
        )}
        {data.canVerify && (!verification || verification.stale) && (
          <Button
            variant="primary"
            loading={verify.isPending}
            onClick={() => verify.mutate({ periodId, hash: data.hash })}
          >
            {t('verify')}
          </Button>
        )}
      </div>
      <ul className="flex flex-col divide-y divide-border" data-testid="overtime-register">
        {data.lines.map((line) => (
          <li key={`${line.personId}|${line.date}`} className="flex flex-col gap-1 py-3">
            <span className="text-body">
              {line.name} · {formatDay(line.date, locale)}
            </span>
            <span className="text-callout text-text-2">
              {t('hours', {
                normal: formatMinutes(line.normalMinutes),
                overtime: formatMinutes(line.overtimeMinutes),
              })}
              {line.statutoryMinutes === null
                ? ''
                : ` · ${t('byStatute', { hours: formatMinutes(line.statutoryMinutes) })}`}
              {line.basis ? ` · ${t(line.basis)}` : ''}
              {line.rejected ? ` · ${t('rejected')}` : ''}
              {line.paidAfterExit ? ` · ${t('paidAfterExit')}` : ''}
              {line.adjustment === 'owed' ? ` · ${t('owedByAdjustment')}` : ''}
              {line.adjustment === 'settled' ? ` · ${t('settledByAdjustment')}` : ''}
              {line.approvedByNames.length > 0
                ? ` · ${t('approvedBy', { names: line.approvedByNames.join(', ') })}`
                : ''}
              {line.consentAt
                ? ` · ${t('consent', { date: formatDay(line.consentAt.slice(0, 10), locale) })}`
                : ''}
              {line.restDayTakenOn
                ? ` · ${t('restTaken', { date: formatDay(line.restDayTakenOn, locale) })}`
                : line.restDayDueBy
                  ? ` · ${t('restDue', { date: formatDay(line.restDayDueBy, locale) })}`
                  : ''}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
