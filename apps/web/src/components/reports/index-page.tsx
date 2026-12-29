'use client';

import { Button, Card, Page, PageHeader, Skeleton } from '@solarhr/ui';
import { ChevronRight, Plus } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { SavedList } from './builder/saved-list';
import { SchedulePanel } from './builder/schedule-panel';
import { ReportsSectionNav } from './builder/section-nav';
import { FilesPanel } from './files-panel';
import { reportHref, useErrorText } from './hooks';

/** Every report the signed-in person may open, by subject. */
export function ReportsIndexPage() {
  const t = useTranslations('reports');
  const errorText = useErrorText();
  const list = trpc.reports.list.useQuery(undefined, { retry: false });
  const groups = [...new Set((list.data ?? []).map((r) => r.group))];
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button asChild variant="primary">
            <Link href="/staff/reports/builder" data-testid="new-report">
              <Plus aria-hidden="true" />
              {t('builder.newTitle')}
            </Link>
          </Button>
        }
        tabs={<ReportsSectionNav />}
      />
      <div className="flex flex-col gap-6">
        <SavedList />
        {list.isLoading && <Skeleton className="h-64" rounded="card" />}
        {list.isError && <LoadError query={list} title={errorText(list.error)} />}
        <FilesPanel />
        {groups.map((group) => (
          <section key={group} aria-labelledby={`reports-${group}`}>
            <h2 id={`reports-${group}`} className="mb-2 text-headline">
              {t(`groups.${group}`)}
            </h2>
            <Card padding="none">
              <ul className="divide-y divide-border">
                {list
                  .data!.filter((r) => r.group === group)
                  .map((report) => (
                    <li key={report.id}>
                      <Link
                        href={reportHref(report.id)}
                        className="flex items-center gap-3 px-4 py-3 hover:bg-hover focus-ring"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-body font-medium">{report.title}</span>
                          <span className="block text-callout text-text-2">{report.note}</span>
                        </span>
                        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-3" />
                      </Link>
                    </li>
                  ))}
              </ul>
            </Card>
          </section>
        ))}
        <SchedulePanel />
      </div>
    </Page>
  );
}
