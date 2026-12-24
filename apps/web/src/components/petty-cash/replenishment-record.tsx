'use client';

import { Button, Card, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { useDay, useFail, useMoney } from './hooks';
import { ApprovalPanel, Fact, Facts, StatusBadge } from './parts';
import { RecordShell } from './record-shell';

/** A replenishment with the vouchers it pays back. */
export function ReplenishmentRecord({ replenishmentId }: { replenishmentId: string }) {
  const t = useTranslations('pettyCash.replenishment');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const day = useDay();
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.pettyCash.replenishments.get.useQuery(
    { id: replenishmentId },
    { retry: false },
  );
  const refresh = () => void utils.pettyCash.replenishments.get.invalidate({ id: replenishmentId });
  const receive = trpc.pettyCash.replenishments.receive.useMutation({
    onSuccess: (result) => {
      toast({ title: t('received', { label: result.label }), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  return (
    <RecordShell
      query={query}
      title={t('title')}
      subtitle={(d) => `${d.float.code} · ${d.float.name}`}
      back={(d) => ({ href: `/staff/petty-cash/${d.float.id}`, label: c('backFloat') })}
      meta={(d) => <StatusBadge status={d.replenishment.status} />}
    >
      {({ replenishment, canReceive, approval }) => (
        <>
          <Card padding="md">
            <Facts>
              <Fact label={t('amount')} value={money(replenishment.amountPaise)} testId="amount" />
              <Fact label={t('requestedBy')} value={replenishment.requestedBy} />
              {replenishment.decidedBy && (
                <Fact label={t('decidedBy')} value={replenishment.decidedBy} />
              )}
            </Facts>
          </Card>
          <Card padding="md">
            <h2 className="mb-2 text-headline">{t('vouchers')}</h2>
            <ul aria-label={t('vouchers')} className="flex flex-col divide-y divide-border">
              {replenishment.lines.map((line) => (
                <li
                  key={line.label}
                  className="flex justify-between gap-3 py-2"
                  data-testid="replenishment-line"
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-callout">{line.party}</span>
                    <span className="num text-caption text-text-2">
                      {line.label} · {day(line.date)} · {line.purpose}
                    </span>
                  </span>
                  <span className="num shrink-0 text-callout">{money(line.amountPaise)}</span>
                </li>
              ))}
            </ul>
          </Card>
          {canReceive && (
            <div>
              <Button
                variant="primary"
                loading={receive.isPending}
                onClick={() => receive.mutate({ id: replenishmentId })}
              >
                {t('receive')}
              </Button>
            </div>
          )}
          <ApprovalPanel approval={approval} onDecided={refresh} />
        </>
      )}
    </RecordShell>
  );
}
