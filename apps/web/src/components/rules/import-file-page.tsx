'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  FileUploader,
  Page,
  PageHeader,
  StatTile,
  formatDate,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { useRulesError, type RulesOutputs } from './hooks';
import { IssueText } from './issues';
import { NoAccess } from './no-access';

type Report = RulesOutputs['file']['import'];

/**
 * Import a pack file: checked completely first (shape, tables, formulas), and only a clean file
 * lands, as drafts that still need approval. Nothing is ever imported as approved or verified.
 */
export function ImportFilePage() {
  const t = useTranslations('rules.transfer');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const { can, ready } = useCan();
  const [json, setJson] = useState<{ name: string; text: string } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const run = trpc.rules.file.import.useMutation();

  if (ready && !can('rules.version.manage')) return <NoAccess />;

  const check = async (file: File) => {
    setFailure(null);
    setReport(null);
    if (file.size > 12 * 1024 * 1024) {
      setFailure(t('tooBig'));
      return;
    }
    const text = await file.text();
    setJson({ name: file.name, text });
    try {
      setReport(await run.mutateAsync({ json: text, commit: false }));
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const land = async () => {
    if (!json) return;
    try {
      const result = await run.mutateAsync({ json: json.text, commit: true });
      setReport(result);
      if (result.committed) toast({ title: t('landed'), tone: 'positive' });
    } catch (error) {
      setFailure(errorText(error));
    }
  };
  const drafts = report?.versions.filter((v) => v.action === 'draft') ?? [];
  const unchanged = report?.versions.filter((v) => v.action === 'unchanged') ?? [];

  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/settings/rules', label: t('back') }}
        size="medium"
      />
      <div className="flex flex-col gap-5">
        <FileUploader
          accept=".json,application/json"
          title={t('dropTitle')}
          hint={t('dropHint')}
          disabled={run.isPending}
          onFiles={(files) => files[0] && void check(files[0])}
        />
        {failure && <Banner tone="negative" title={failure} />}
        {report && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <StatTile label={t('drafts')} value={drafts.length} />
              <StatTile label={t('unchanged')} value={unchanged.length} />
              <StatTile label={t('problems')} value={report.errors.length} />
            </div>
            {report.committed ? (
              <Banner
                tone="positive"
                title={t('landed')}
                action={
                  <Button asChild size="sm">
                    <Link href="/staff/settings/rules/changes">{t('openChanges')}</Link>
                  </Button>
                }
              >
                {t('landedBody', { count: drafts.length })}
              </Banner>
            ) : report.ok ? (
              <Banner tone="info" title={t('cleanTitle')}>
                {t('cleanBody')}
              </Banner>
            ) : (
              <Banner tone="negative" title={t('fixFirst')} />
            )}
            {report.errors.length > 0 && (
              <Card>
                <CardHeader title={t('problemList')} />
                <ul role="alert" className="flex flex-col gap-2 text-callout">
                  {report.errors.map((e, i) => (
                    <li key={i} className="flex flex-col">
                      <span className="font-mono text-caption text-text-2">
                        {e.versionKey ?? e.packKey ?? t('file')} · {e.issue.field}
                      </span>
                      <IssueText issue={e.issue} />
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {report.versions.length > 0 && (
              <Card>
                <CardHeader title={t('versionList')} />
                <ul className="flex flex-col divide-y divide-border">
                  {report.versions.map((v) => (
                    <li
                      key={`${v.versionKey}-${v.newKey}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-callout"
                    >
                      <span>
                        <span className="font-medium">{v.packKey}</span>{' '}
                        <span className="text-text-2">
                          {v.scope.state ? `${ts(v.scope.state as never)} · ` : ''}
                          <span className="num">{formatDate(v.effectiveFrom)}</span>
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        {v.correction && <Badge tone="accent">{t('correction')}</Badge>}
                        <Badge tone={v.action === 'draft' ? 'accent' : 'neutral'}>
                          {t(`action.${v.action}`)}
                        </Badge>
                        {v.draftId && (
                          <Link
                            className="text-accent-ink hover:underline"
                            href={`/staff/settings/rules/versions/${v.draftId}`}
                          >
                            {t('open')}
                          </Link>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
            {report.ok && !report.committed && drafts.length > 0 && (
              <div>
                <Button variant="primary" loading={run.isPending} onClick={() => void land()}>
                  {t('land', { count: drafts.length })}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Page>
  );
}
