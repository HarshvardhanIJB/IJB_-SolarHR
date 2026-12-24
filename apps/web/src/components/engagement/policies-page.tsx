'use client';

import {
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { AudiencePicker } from './audience-picker';
import { NOBODY, useAccess, useErrorText, type Outputs } from './hooks';

type Policy = Outputs['policies']['list'][number];

/** Policies of the library: whom to ask, and how many have signed. */
export function PolicySignoffsPage() {
  const canPublish = useAccess()?.canPublishPolicy ?? false;
  const t = useTranslations('engagement.policies');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.engagement.policies.list.useQuery(undefined, { retry: false });
  const [publishing, setPublishing] = useState<Policy | null>(null);
  const stop = trpc.engagement.policies.stop.useMutation({
    onSuccess: () => void utils.engagement.policies.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Page width="reading">
      <PageHeader title={t('title')} {...(canPublish ? { subtitle: t('subtitle') } : {})} />
      {list.isError && (
        <div className="mb-4">
          <LoadError query={list} title={tc('loadFailed')}>
            {errorText(list.error)}
          </LoadError>
        </div>
      )}
      {!list.data ? (
        list.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : list.data.length === 0 ? (
        <EmptyState illustration="documents" title={t('empty')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.map((p) => (
            <Card as="li" key={p.key} data-testid="signoff-row">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-headline">{p.title}</h2>
                  <p className="text-callout text-text-2">
                    {p.versionNo ? t('version', { number: p.versionNo }) : t('noVersion')} ·{' '}
                    {t('counts', { signed: p.signed, asked: p.asked })}
                  </p>
                  {p.publication && (
                    <p className="text-callout text-text-2">
                      {p.publication.status === 'active' ? t('published') : t('stopped')}
                    </p>
                  )}
                </div>
                <Button asChild size="sm" variant="secondary">
                  <Link href={`/staff/announcements/policies/${p.key}`}>{t('report')}</Link>
                </Button>
                {canPublish && p.versionNo && (
                  <Button size="sm" variant="primary" onClick={() => setPublishing(p)}>
                    {t('publish')}
                  </Button>
                )}
                {canPublish && p.publication?.status === 'active' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={stop.isPending}
                    onClick={() => stop.mutate({ key: p.key })}
                  >
                    {t('stop')}
                  </Button>
                )}
              </div>
            </Card>
          ))}
        </ul>
      )}
      {publishing && <PublishDialog policy={publishing} onClose={() => setPublishing(null)} />}
    </Page>
  );
}

function PublishDialog({ policy, onClose }: { policy: Policy; onClose: () => void }) {
  const t = useTranslations('engagement.policies');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const options = trpc.engagement.policies.audienceOptions.useQuery(undefined, { retry: false });
  const [audience, setAudience] = useState(policy.publication?.audience ?? NOBODY);
  const [days, setDays] = useState(String(policy.publication?.dueDays ?? 14));
  const publish = trpc.engagement.policies.publish.useMutation({
    onSuccess: ({ asked }) => {
      toast({ title: t('asked', { count: asked }), tone: 'positive' });
      void utils.engagement.policies.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('publishTitle', { title: policy.title })}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={publish.isPending}
              onClick={() =>
                publish.mutate({ policyKey: policy.key, audience, dueDays: Number(days) })
              }
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <AudiencePicker value={audience} options={options.data} onChange={setAudience} />
          <Field label={t('dueDays')} required>
            <Input
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Who has signed which version, and who has not. */
export function PolicyReportPage({ policyKey }: { policyKey: string }) {
  const t = useTranslations('engagement.policies');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const query = trpc.engagement.policies.report.useQuery({ key: policyKey }, { retry: false });
  const back = { href: '/staff/announcements/policies', label: t('back') };
  if (query.isLoadingError) {
    return (
      <Page width="reading">
        <PageHeader title={t('title')} back={back} />
        <LoadError query={query} title={tc('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={tc('loading')} />;
  const { title, rows } = query.data;
  const waiting = rows.filter((r) => r.inForce && !r.signedOn).length;
  return (
    <Page width="reading">
      <PageHeader title={title} subtitle={t('waiting', { count: waiting })} back={back} />
      {query.isError && <LoadError query={query} title={tc('loadFailed')} />}
      {rows.length === 0 ? (
        <EmptyState illustration="documents" title={t('empty')} />
      ) : (
        <Card padding="none">
          <ul className="divide-y divide-border" data-testid="signoff-report">
            {rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-body font-medium">{r.name}</p>
                  <p className="text-callout text-text-2">
                    {r.department} · {t('version', { number: r.versionNo })}
                  </p>
                </div>
                {!r.inForce && <Badge>{t('old')}</Badge>}
                {r.overdue && <Badge tone="negative">{t('overdue')}</Badge>}
                <Badge tone={r.signedOn ? 'positive' : 'warning'}>
                  {r.signedOn
                    ? t('signed', { date: formatDate(r.signedOn, 'en-IN', 'short') })
                    : t('unsigned')}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
