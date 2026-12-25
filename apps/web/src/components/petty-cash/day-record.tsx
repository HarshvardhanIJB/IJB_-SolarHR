'use client';

import { DENOMINATIONS } from '@solarhr/module-petty-cash/client';
import { Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { useDay, useMoney } from './hooks';
import { ApprovalPanel, Fact, Facts, StatusBadge, VoucherList } from './parts';
import { RecordShell } from './record-shell';

/** A closed day: book, count, difference and reason, with its review when one is needed. */
export function DayRecord({ dayCloseId }: { dayCloseId: string }) {
  const t = useTranslations('pettyCash.day');
  const form = useTranslations('pettyCash.dayForm');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const day = useDay();
  const utils = trpc.useUtils();
  const query = trpc.pettyCash.days.get.useQuery({ id: dayCloseId }, { retry: false });
  return (
    <RecordShell
      query={query}
      title={query.data ? t('title', { day: day(query.data.close.day) }) : c('back')}
      subtitle={(d) => `${d.close.floatCode} · ${d.close.floatName}`}
      back={(d) => ({ href: `/staff/petty-cash/${d.close.floatId}`, label: c('backFloat') })}
      meta={(d) =>
        d.close.reviewStatus === 'none' ? null : (
          <StatusBadge status={d.close.reviewStatus} prefix="review_" />
        )
      }
    >
      {({ close, vouchers, approval }) => (
        <>
          <Card padding="md">
            <Facts>
              <Fact label={t('opening')} value={money(close.openingPaise)} />
              <Fact label={t('receipts')} value={money(close.receiptsPaise)} />
              <Fact label={t('payments')} value={money(close.paymentsPaise)} />
              <Fact label={t('closing')} value={money(close.closingPaise)} testId="book" />
              <Fact label={t('counted')} value={money(close.countedPaise)} testId="counted" />
              <Fact
                label={t('difference')}
                value={money(close.variancePaise)}
                testId="difference"
              />
              <Fact label={t('closedBy')} value={close.closedBy} />
              {close.reviewedBy && <Fact label={t('reviewedBy')} value={close.reviewedBy} />}
            </Facts>
            {close.reason && (
              <p className="mt-4 text-callout" data-testid="reason">
                {t('reason')}: {close.reason}
              </p>
            )}
          </Card>
          <Card padding="md">
            <h2 className="mb-2 text-headline">{t('count')}</h2>
            <ul className="flex flex-col gap-1">
              {DENOMINATIONS.filter((face) => close.denominations[String(face)]).map((face) => (
                <li key={face} className="num flex justify-between text-callout">
                  <span>
                    {face === 1 ? form('paise') : form('note', { value: String(face / 100) })}
                  </span>
                  <span>× {close.denominations[String(face)]}</span>
                </li>
              ))}
            </ul>
          </Card>
          {vouchers.length > 0 && (
            <Card padding="md">
              <h2 className="mb-2 text-headline">{t('vouchers')}</h2>
              <VoucherList vouchers={vouchers} label={t('vouchers')} />
            </Card>
          )}
          <ApprovalPanel
            approval={approval}
            onDecided={() => void utils.pettyCash.days.get.invalidate({ id: dayCloseId })}
          />
        </>
      )}
    </RecordShell>
  );
}
