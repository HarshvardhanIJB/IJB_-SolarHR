'use client';

import { Button, Card, CollectionPage, EmptyState, Select, Skeleton, toast } from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { downloadBase64 } from '../imports/import-wizard';
import { LoadError } from '../load-error';
import { dayText, useBenefitError, useMoney } from './hooks';
import { BenefitsNav } from './section-nav';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The insurer's lists: what has changed since the last one, and every list already made. */
export function ExportsPage() {
  const t = useTranslations('benefits.exports');
  const relation = useTranslations('benefits.memberClass');
  const money = useMoney();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const policies = trpc.benefits.policies.list.useQuery(undefined, { retry: false });
  const [chosen, setChosen] = useState('');
  const active = (policies.data ?? []).filter((p) => p.status !== 'draft');
  const policyId = chosen || (active[0]?.id ?? '');
  const preview = trpc.benefits.exports.preview.useQuery(
    { policyId },
    { enabled: Boolean(policyId), retry: false },
  );
  const lists = trpc.benefits.exports.list.useQuery(undefined, { retry: false });
  const file = trpc.benefits.exports.file.useMutation({
    onSuccess: (r) => downloadBase64(r.fileName, r.base64, XLSX),
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const create = trpc.benefits.exports.create.useMutation({
    onSuccess: (r) => {
      toast({
        title: t('made', { additions: r.additions, deletions: r.deletions }),
        tone: 'positive',
      });
      void utils.benefits.invalidate();
      file.mutate({ endorsementId: r.id });
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      above={
        <>
          <BenefitsNav />
          {lists.isError && <LoadError query={lists} />}
          {policies.isError && <LoadError query={policies} />}
        </>
      }
      table={
        !policies.data || !lists.data ? (
          policies.isError || lists.isError ? null : (
            <Skeleton className="h-48" rounded="card" />
          )
        ) : (
          <div className="flex flex-col gap-6">
            {active.length > 0 && (
              <Card as="section" className="flex flex-col gap-3" data-testid="next-list">
                <h2 className="text-headline">{t('next')}</h2>
                <div className="max-w-sm">
                  <Select
                    value={policyId}
                    onValueChange={setChosen}
                    options={active.map((p) => ({ value: p.id, label: p.name }))}
                    aria-label={t('policy')}
                  />
                </div>
                {preview.isError && <LoadError query={preview} />}
                {preview.data?.length === 0 && (
                  <p className="text-callout text-text-2">{t('nothing')}</p>
                )}
                <ul className="flex flex-col gap-1">
                  {preview.data?.map((line) => (
                    <li
                      key={`${line.action}-${line.memberNumber}-${line.effectiveDate}`}
                      className="text-callout"
                      data-testid="pending-line"
                    >
                      {t(line.action)} · {line.fullName} ({relation(line.memberClass)}) ·{' '}
                      {line.employeeCode ?? ''} · {dayText(line.effectiveDate)} ·{' '}
                      {money(line.sumInsuredPaise)}
                    </li>
                  ))}
                </ul>
                <div>
                  <Button
                    variant="primary"
                    leading={<Download />}
                    loading={create.isPending}
                    disabled={!preview.data?.length}
                    onClick={() => create.mutate({ policyId })}
                    data-testid="make-list"
                  >
                    {t('make')}
                  </Button>
                </div>
              </Card>
            )}
            <section className="flex flex-col gap-2" aria-label={t('sent')}>
              <h2 className="text-headline">{t('sent')}</h2>
              {lists.data.length === 0 ? (
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                />
              ) : (
                <ul className="flex flex-col gap-2">
                  {lists.data.map((l) => (
                    <li key={l.id}>
                      <Card
                        className="flex flex-wrap items-center justify-between gap-2"
                        data-testid="sent-list"
                      >
                        <span className="min-w-0">
                          <span className="block text-callout">
                            {t('listName', { policy: l.policyName, number: l.number })}
                          </span>
                          <span className="block text-caption text-text-2">
                            {dayText(l.generatedOn)} ·{' '}
                            {t('counts', { additions: l.additions, deletions: l.deletions })}
                          </span>
                        </span>
                        <Button
                          size="sm"
                          onClick={() => file.mutate({ endorsementId: l.id })}
                          data-testid="download-list"
                        >
                          {t('download')}
                        </Button>
                      </Card>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )
      }
    />
  );
}
