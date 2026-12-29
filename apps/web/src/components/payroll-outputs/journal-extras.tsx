'use client';

import { Banner, Button, Card, Skeleton, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import {
  saveLink,
  useDayLabel,
  useErrorText,
  useMoney,
  useOutputsAccess,
  type JournalView,
} from './hooks';

/*
 * Below the journal (WP-63a): final settlements the run posts on their own, the payment vouchers of
 * what has been recorded paid, and every file made with who, when and its hash.
 */

/** Saves a made file and says when it is not what was made before. */
export function useVoucherSaved() {
  const t = useTranslations('payrollOutputs.journal');
  const day = useDayLabel();
  const utils = trpc.useUtils();
  return (file: { url: string; fileName: string; changedSince: string | null }) => {
    saveLink(file.url, file.fileName);
    if (file.changedSince)
      toast({ title: t('changedSince', { when: day(file.changedSince) }), tone: 'warning' });
    void utils.payrollOutputs.journal.invalidate();
  };
}

export function SeparateSettlements({
  runId,
  settlements,
}: {
  runId: string;
  settlements: JournalView['settlements'];
}) {
  const t = useTranslations('payrollOutputs.journal');
  const errorText = useErrorText();
  const saved = useVoucherSaved();
  const make = trpc.payrollOutputs.journal.exportSettlement.useMutation({
    onSuccess: saved,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (settlements.length === 0) return null;
  return (
    <Card padding="md" data-testid="separate-settlements">
      <h2 className="text-headline">{t('separateTitle')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('separateText')}</p>
      {settlements.some((x) => !x.made) && (
        <div className="mt-3" data-testid="vouchers-unmade">
          <Banner
            tone="warning"
            title={t('unmade', { count: settlements.filter((x) => !x.made).length })}
          />
        </div>
      )}
      <ul className="mt-3 flex flex-col gap-2">
        {settlements.map((x) => (
          <li key={x.personId} className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 basis-48">
              {x.name} <span className="text-text-2">{x.employeeCode}</span>
              {x.paidIn && (
                <span className="block text-caption text-text-2" data-testid="paid-in">
                  {t('paidIn', { run: x.paidIn })}
                </span>
              )}
              {x.restsOnRun && (
                <span className="block text-caption text-text-2" data-testid="rests-on-run">
                  {t('restsOnRun')}
                </span>
              )}
            </span>
            {x.paid ? (
              (['tally', 'csv'] as const).map((format) => (
                <Button
                  key={format}
                  size="sm"
                  loading={
                    make.isPending &&
                    make.variables?.personId === x.personId &&
                    make.variables.format === format
                  }
                  onClick={() => make.mutate({ runId, personId: x.personId, format })}
                  aria-label={t('voucherFor', {
                    format: t(format === 'tally' ? 'voucherTally' : 'voucherCsv'),
                    name: x.name,
                  })}
                >
                  {t(format === 'tally' ? 'voucherTally' : 'voucherCsv')}
                </Button>
              ))
            ) : (
              <span className="text-callout text-text-2">{t('awaitingPayment')}</span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function PaymentVouchers({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.journal.payments');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDayLabel();
  const access = useOutputsAccess();
  const saved = useVoucherSaved();
  const view = trpc.payrollOutputs.journal.payments.useQuery({ runId }, { retry: false });
  const make = trpc.payrollOutputs.journal.exportPayments.useMutation({
    onSuccess: saved,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const p = view.data;
  return (
    <Card padding="md" data-testid="payment-vouchers">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      {view.isLoading && <Skeleton className="mt-3 h-24" rounded="card" />}
      {view.isError && <LoadError query={view} title={errorText(view.error)} />}
      {p && p.unmapped.length > 0 && (
        <div className="mt-3" data-testid="payment-unmapped">
          <Banner
            tone="warning"
            title={t('unmapped')}
            action={
              access.mapping ? (
                <Button asChild size="sm">
                  <Link href={`/staff/payroll/settings/ledgers?run=${runId}`}>
                    <MapWord />
                  </Link>
                </Button>
              ) : undefined
            }
          >
            <ul className="list-disc pl-5">
              {p.unmapped.map((u) => (
                <li key={u.key}>{u.label}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {p && p.cameBack > 0 && (
        <div className="mt-3" data-testid="payments-came-back">
          <Banner tone="warning" title={t('cameBack', { count: p.cameBack })} />
        </div>
      )}
      {p && p.rebooked > 0 && (
        <div className="mt-3" data-testid="payments-rebooked">
          <Banner tone="warning" title={t('rebooked', { count: p.rebooked })} />
        </div>
      )}
      {p && p.again && <p className="mt-3 text-callout text-text-2">{t('again')}</p>}
      {p && !p.again && p.inFiles > 0 && (
        <p className="mt-3 text-callout text-text-2">{t('inFiles', { count: p.inFiles })}</p>
      )}
      {p && p.nothingNew && <p className="mt-3 text-callout text-text-2">{t('nothingNew')}</p>}
      {p && p.entries.length > 0 && (
        <>
          <ul className="mt-3 flex flex-col gap-2">
            {p.entries.map((e) => (
              <li
                key={`${e.date}|${e.account}`}
                className="flex flex-wrap items-center justify-between gap-2"
                data-testid="payment-entry"
              >
                <span>{t('entry', { date: day(e.date), account: e.account })}</span>
                <span className="num font-medium">{money(e.total)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {(['tally', 'csv'] as const).map((format) => (
              <Button
                key={format}
                size="sm"
                loading={make.isPending && make.variables?.format === format}
                onClick={() => make.mutate({ runId, format })}
                data-testid={`payments-${format}`}
              >
                {t(format)}
              </Button>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function MapWord() {
  const t = useTranslations('payrollOutputs.journal');
  return <>{t('toMapping')}</>;
}

export function JournalHistory({ runId }: { runId: string }) {
  const t = useTranslations('payrollOutputs.journal.history');
  const errorText = useErrorText();
  const day = useDayLabel();
  const list = trpc.payrollOutputs.journal.history.useQuery({ runId }, { retry: false });
  const download = trpc.payrollOutputs.journal.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  // A run no file has been made for has no history to show: the card waits for the first one.
  if (list.data && list.data.length === 0) return null;
  return (
    <Card padding="md" data-testid="journal-history">
      <h2 className="text-headline">{t('title')}</h2>
      {list.isLoading && <Skeleton className="mt-3 h-24" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table
            className="w-full min-w-[36rem] border-collapse text-callout"
            aria-label={t('title')}
          >
            <thead>
              <tr className="text-left text-caption text-text-2">
                <th scope="col" className="py-2 pr-3">
                  {t('when')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('by')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('file')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('hash')}
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">{t('download')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((f) => (
                <tr key={f.id} className="border-t border-border" data-testid="journal-file">
                  <td className="py-2 pr-3">{day(f.madeOn)}</td>
                  <td className="px-3 py-2">{f.madeBy ?? ''}</td>
                  <td className="px-3 py-2 break-all">{f.fileName || t('unnamed')}</td>
                  <td className="num px-3 py-2 text-text-2" title={f.sha256 ?? undefined}>
                    {f.sha256?.slice(0, 16) ?? ''}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      size="sm"
                      loading={download.isPending && download.variables?.fileId === f.id}
                      onClick={() => download.mutate({ runId, fileId: f.id })}
                      aria-label={t('downloadNamed', { name: f.fileName || t('unnamed') })}
                    >
                      {t('download')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
