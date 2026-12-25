'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  Field,
  MoneyInput,
  Page,
  PageSkeleton,
  RecordPage,
  TabPanel,
  toast,
} from '@solarhr/ui';
import { FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { LoadError } from '../load-error';
import { dayText, useMoney } from '../loans/hooks';
import { useItemName, useTaxError, type TaxItem, type TaxRecord } from './hooks';
import { PROOF_TONE } from './items-panel';

/** One person's declaration, as payroll verifies it: each item with its proofs and a decision. */
export function DeclarationRecordPage({ personId }: { personId: string }) {
  const t = useTranslations('taxDeclarations.record');
  const year = useSearchParams().get('year');
  const fail = useTaxError();
  const query = trpc.taxDeclarations.record.useQuery(
    { personId, ...(year ? { taxYear: year } : {}) },
    { retry: false },
  );
  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  return <Record data={query.data!} />;
}

function Record({ data }: { data: TaxRecord }) {
  const t = useTranslations('taxDeclarations.record');
  const tr = useTranslations('taxDeclarations.regime');
  const ti = useTranslations('taxDeclarations.items');
  const tm = useTranslations('taxDeclarations.mine');
  const money = useMoney();
  const name = useItemName();
  const fail = useTaxError();
  const utils = trpc.useUtils();
  const failed = (error: unknown) => toast({ title: fail(error), tone: 'negative' });
  const open = trpc.taxDeclarations.openProof.useMutation();
  const decide = trpc.taxDeclarations.decide.useMutation();
  const reopen = trpc.taxDeclarations.requestReopen.useMutation();
  const [accepting, setAccepting] = useState<TaxItem | null>(null);
  const [amount, setAmount] = useState<bigint | null>(null);
  // An earlier employer's exemptions and professional tax, accepted beside its tax.
  const [parts, setParts] = useState<Record<string, bigint | null>>({});
  const [rejecting, setRejecting] = useState<TaxItem | null>(null);
  const [reopening, setReopening] = useState(false);
  const refresh = () => void utils.taxDeclarations.invalidate();

  const personId = data.person.personId;
  const record = data.inForce;
  const reopenWaiting = data.reopen?.status === 'pending';

  const fits = (value: bigint | null, declared: string) =>
    value !== null && value <= BigInt(declared);
  const canAccept =
    accepting !== null &&
    fits(amount, accepting.declared) &&
    accepting.parts.every((part) => fits(parts[part.key] ?? null, part.declared));

  const send = (item: TaxItem, outcome: 'accepted' | 'rejected', extra: string) =>
    decide.mutate(
      {
        personId,
        taxYear: data.taxYear,
        versionNo: record!.versionNo,
        itemKey: item.key,
        proofIds: item.proofs.map((p) => p.id),
        outcome,
        ...(outcome === 'accepted'
          ? {
              amount: extra,
              ...Object.fromEntries(
                item.parts.map((part) => [part.key, String(parts[part.key] ?? 0n)]),
              ),
            }
          : { reason: extra }),
      },
      {
        onSuccess: () => {
          toast({
            title: outcome === 'accepted' ? t('accepted') : t('rejected'),
            tone: 'positive',
          });
          setAccepting(null);
          setRejecting(null);
          refresh();
        },
        onError: (error) => {
          failed(error);
          // The proofs may have changed: show what is there now.
          refresh();
        },
      },
    );

  return (
    <>
      <RecordPage
        header={{
          title: data.person.fullName,
          subtitle: [data.person.employeeCode, data.taxYear].filter(Boolean).join(' · '),
          back: { href: `/staff/tax/verify?year=${data.taxYear}`, label: t('back') },
          meta: (
            <Badge tone="accent">
              {t('regimeApplied', {
                regime: tr(data.regime.effective),
                locked: data.regime.locked ? 'yes' : 'no',
              })}
            </Badge>
          ),
        }}
        tabs={[{ value: 'items', label: t('items') }]}
      >
        <TabPanel value="items">
          <div className="flex flex-col gap-4">
            {data.reopen && (
              <Banner
                tone="info"
                title={
                  reopenWaiting
                    ? t('reopenPending', { reason: data.reopen.reason })
                    : t('reopenApproved')
                }
              />
            )}
            {data.canReopen && (
              <div>
                <Button onClick={() => setReopening(true)}>{t('reopen')}</Button>
              </div>
            )}
            {!record ? (
              <Banner tone="info" title={t('none')} />
            ) : (
              <>
                <p className="text-callout text-text-2">
                  {record.source === 'onboarding'
                    ? t('onboarding')
                    : t('version', {
                        version: record.versionNo,
                        date: dayText(record.submittedOn),
                      })}
                </p>
                {record.data.previousEmployer && (
                  <p className="num text-callout" data-testid="record-previous">
                    {t('previous', {
                      name: record.data.previousEmployer.name,
                      income: money(record.data.previousEmployer.income),
                      tax: money(record.data.previousEmployer.taxDeducted),
                    })}
                  </p>
                )}
                {record.data.rent.map((line) => (
                  <p key={`${line.from}-${line.city}`} className="text-callout">
                    {t('landlord', {
                      name: line.landlordName ?? t('noPan'),
                      pan: line.landlordPanMasked ?? t('noPan'),
                    })}
                  </p>
                ))}
                {data.items.length === 0 && (
                  <p className="text-callout text-text-2">{t('noItems')}</p>
                )}
                <ul className="flex flex-col gap-3">
                  {data.items.map((item) => (
                    <li key={item.key}>
                      <Card padding="md" data-testid="record-item" data-item={item.key}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h2 className="min-w-0 text-headline">{name(item)}</h2>
                          <Badge tone={PROOF_TONE[item.status]}>
                            {ti(`status.${item.status}`)}
                          </Badge>
                        </div>
                        <p className="num mt-1 text-callout text-text-2">
                          {ti('declared')}{' '}
                          {item.kind === 'rent'
                            ? ti('perMonth', { amount: money(item.declared) })
                            : money(item.declared)}
                          {item.accepted !== null &&
                            item.status === 'accepted' &&
                            ` · ${ti('accepted', { amount: money(item.accepted) })}`}
                        </p>
                        {item.parts.map((part) => (
                          <p key={part.key} className="num text-callout text-text-2">
                            {ti(`part.${part.key}`, { amount: money(part.declared) })}
                            {part.accepted !== null &&
                              item.status === 'accepted' &&
                              ` · ${ti('accepted', { amount: money(part.accepted) })}`}
                          </p>
                        ))}
                        {item.reason && <p className="mt-1 text-callout">{item.reason}</p>}
                        <ul className="mt-2 flex flex-col gap-1.5">
                          {item.proofs.map((proof) => (
                            <li
                              key={proof.id}
                              className="flex flex-wrap items-center gap-2 text-callout"
                            >
                              <FileText aria-hidden="true" className="size-4 text-text-2" />
                              <span className="min-w-0 flex-1 truncate">{proof.fileName}</span>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  open.mutate(
                                    { proofId: proof.id },
                                    {
                                      onSuccess: (link) =>
                                        window.open(link.url, '_blank', 'noopener'),
                                      onError: failed,
                                    },
                                  )
                                }
                              >
                                {ti('open')}
                              </Button>
                            </li>
                          ))}
                        </ul>
                        {item.proofs.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              onClick={() => {
                                setAmount(BigInt(item.declared));
                                setParts(
                                  Object.fromEntries(
                                    item.parts.map((part) => [part.key, BigInt(part.declared)]),
                                  ),
                                );
                                setAccepting(item);
                              }}
                            >
                              {t('accept')}
                            </Button>
                            <Button
                              size="sm"
                              variant="destructive"
                              onClick={() => setRejecting(item)}
                            >
                              {t('reject')}
                            </Button>
                          </div>
                        )}
                      </Card>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {data.history.length > 0 && (
              <section aria-labelledby="record-history" className="flex flex-col gap-1">
                <h2 id="record-history" className="text-headline">
                  {t('history')}
                </h2>
                <ul className="text-callout text-text-2">
                  {data.history.map((v) => (
                    <li key={v.versionNo}>
                      {tm('historyRow', {
                        version: v.versionNo,
                        regime: v.regime ? tr(v.regime) : tm('defaultRegime'),
                        date: dayText(v.submittedOn),
                      })}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </TabPanel>
      </RecordPage>

      <Dialog open={accepting !== null} onOpenChange={(o) => !o && setAccepting(null)}>
        <DialogContent
          title={t('acceptTitle')}
          description={accepting ? name(accepting) : undefined}
          size="sm"
          footer={
            <>
              <Button onClick={() => setAccepting(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={decide.isPending}
                disabled={!canAccept}
                onClick={() =>
                  accepting && amount !== null && send(accepting, 'accepted', amount.toString())
                }
              >
                {t('accept')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <Field
              label={t(accepting?.kind === 'previous_employer' ? 'acceptTax' : 'acceptAmount')}
              hint={accepting ? t('acceptHint', { amount: money(accepting.declared) }) : undefined}
            >
              <MoneyInput
                aria-label={t(
                  accepting?.kind === 'previous_employer' ? 'acceptTax' : 'acceptAmount',
                )}
                value={amount}
                onValueChange={setAmount}
              />
            </Field>
            {accepting?.parts.map((part) => (
              <Field
                key={part.key}
                label={t(`acceptPart.${part.key}`)}
                hint={t('acceptHint', { amount: money(part.declared) })}
              >
                <MoneyInput
                  aria-label={t(`acceptPart.${part.key}`)}
                  value={parts[part.key] ?? null}
                  onValueChange={(value) => setParts((had) => ({ ...had, [part.key]: value }))}
                />
              </Field>
            ))}
          </div>
        </DialogContent>
      </Dialog>
      <ReasonDialog
        open={rejecting !== null}
        onOpenChange={(o) => !o && setRejecting(null)}
        title={t('rejectTitle')}
        label={t('rejectReason')}
        confirm={t('reject')}
        destructive
        loading={decide.isPending}
        onConfirm={(reason) => rejecting && send(rejecting, 'rejected', reason)}
      />
      <ReasonDialog
        open={reopening}
        onOpenChange={setReopening}
        title={t('reopenTitle')}
        label={t('reopenReason')}
        confirm={t('reopenAsk')}
        loading={reopen.isPending}
        onConfirm={(reason) =>
          reopen.mutate(
            { personId, taxYear: data.taxYear, reason },
            {
              onSuccess: () => {
                setReopening(false);
                toast({ title: t('reopenAsked'), tone: 'positive' });
                refresh();
              },
              onError: failed,
            },
          )
        }
      />
    </>
  );
}
