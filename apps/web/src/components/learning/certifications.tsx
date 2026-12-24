'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
  Select,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { LoadError } from '../load-error';
import { dayFirst, openLink, useErrorText, useRefresh } from './hooks';
import { CertificateBadge, Note, Section } from './parts';
import { RejectSheet } from './record-sheets';

/** Proposals waiting for the viewer's answer. */
function Waiting() {
  const t = useTranslations('learning.certifications');
  const tr = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const query = trpc.learning.record.proposals.useQuery(undefined, { retry: false });
  const [rejecting, setRejecting] = useState<{
    kind: 'skill' | 'certification';
    id: string;
  } | null>(null);
  const fail = (error: unknown) => toast({ tone: 'negative', title: errorText(error) });
  const decide = trpc.learning.record.decide.useMutation({
    onSuccess: () => {
      void refresh();
      toast({ tone: 'positive', title: tr('confirmed') });
    },
    onError: fail,
  });
  const download = trpc.learning.record.download.useMutation({
    onSuccess: (file) => openLink(file.url),
    onError: fail,
  });
  if (!query.data) return query.isError ? <LoadError query={query} /> : null;
  const rows = [
    ...query.data.certifications.map((c) => ({
      kind: 'certification' as const,
      id: c.id,
      personId: c.personId,
      personName: c.personName,
      title: c.name,
      detail: `${c.issuer}${c.certificateNumber ? ` · ${c.certificateNumber}` : ''}${
        c.expiresOn ? ` · ${tr('validUntil', { date: dayFirst(c.expiresOn) })}` : ''
      }`,
      hasDocument: c.hasDocument,
      documentId: c.documentId,
      needsFile: c.requiresDocument && !c.hasDocument,
    })),
    ...query.data.skills.map((s) => ({
      kind: 'skill' as const,
      id: s.id,
      personId: s.personId,
      personName: s.personName,
      title: s.name,
      detail: s.levelName,
      hasDocument: false,
      documentId: null,
      needsFile: false,
    })),
  ];
  return (
    <Section title={t('waiting')} testId="waiting">
      {rows.length === 0 ? (
        <Note>{t('nothingWaiting')}</Note>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li key={row.id} data-testid="waiting-row" data-person={row.personName}>
              <Card className="flex flex-col gap-2">
                <span className="text-body font-medium text-text">
                  {row.personName} · {row.title}
                </span>
                <Note>{row.detail}</Note>
                {row.needsFile && <Note>{tr('needsFile')}</Note>}
                <div className="flex flex-wrap gap-2">
                  {row.hasDocument && (
                    <Button onClick={() => download.mutate({ certificationId: row.id })}>
                      {tr('openFile')}
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    disabled={row.needsFile}
                    onClick={() =>
                      decide.mutate({
                        kind: row.kind,
                        id: row.id,
                        confirm: true,
                        note: '',
                        documentId: row.documentId,
                      })
                    }
                    data-testid="confirm-record"
                  >
                    {tr('confirm')}
                  </Button>
                  <Button onClick={() => setRejecting({ kind: row.kind, id: row.id })}>
                    {tr('refuse')}
                  </Button>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <RejectSheet target={rejecting} onClose={() => setRejecting(null)} />
    </Section>
  );
}

/** Expired, expiring and missing certificates by team and by site. */
export function CertificationsPage() {
  const t = useTranslations('learning.certifications');
  const { can } = useCan();
  const query = trpc.learning.record.expiry.useQuery(undefined, { retry: false });
  const [who, setWho] = useState<'all' | 'team'>('all');
  const [site, setSite] = useState('all');
  if (query.isLoading) return <PageSkeleton kind="collection" label={t('loading')} />;
  if (!query.data) {
    return (
      <Page>
        <LoadError query={query} />
      </Page>
    );
  }
  const data = query.data;
  const hasBoth = data.rows.some((r) => r.inTeam) && data.rows.some((r) => !r.inTeam);
  const rows = data.rows.filter(
    (r) => (who === 'all' || r.inTeam) && (site === 'all' || r.site === site),
  );
  return (
    <Page>
      <div data-testid="certifications-page">
        <PageHeader title={t('title')} subtitle={t('subtitle', { days: data.warnDays })} />
        {can('learning.record.confirm') && <Waiting />}
        <Section title={t('attention')} testId="attention">
          <div className="mb-4 flex flex-wrap items-end gap-3">
            {hasBoth && (
              <SegmentedControl
                aria-label={t('who')}
                value={who}
                onValueChange={setWho}
                options={[
                  { value: 'all', label: t('everyone') },
                  { value: 'team', label: t('myTeam') },
                ]}
              />
            )}
            {data.sites.length > 1 && (
              <Select
                aria-label={t('site')}
                value={site}
                onValueChange={setSite}
                options={[
                  { value: 'all', label: t('allSites') },
                  ...data.sites.map((x) => ({ value: x, label: x })),
                ]}
              />
            )}
          </div>
          {rows.length === 0 ? (
            <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyText')} />
          ) : (
            <ul className="flex flex-col gap-3">
              {rows.map((row) => (
                <li
                  key={`${row.personId}:${row.certification}`}
                  data-testid="expiry-row"
                  data-person={row.personName}
                >
                  <Card className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Link
                        href={`/staff/learning/people/${row.personId}`}
                        className="text-body font-medium text-accent-ink"
                      >
                        {row.personName}
                      </Link>
                      <span className="flex flex-wrap gap-2">
                        {row.safetyCritical && <Badge tone="neutral">{t('safety')}</Badge>}
                        {row.required && <Badge tone="accent">{t('required')}</Badge>}
                        <CertificateBadge state={row.state} />
                      </span>
                    </div>
                    <p className="text-body text-text">{row.certification}</p>
                    <Note>
                      {[
                        row.expiresOn ? t('until', { date: dayFirst(row.expiresOn) }) : null,
                        row.department,
                        row.site,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Note>
                  </Card>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </Page>
  );
}
