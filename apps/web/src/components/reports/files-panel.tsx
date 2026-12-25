'use client';

import { formatDay } from '@solarhr/module-reports/client';
import { Badge, Button, Card, toast } from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { saveLink } from '../payroll-outputs/hooks';
import { useErrorText } from './hooks';

/** The files the signed-in person asked for that the worker makes. Nothing is shown until there is one. */
export function FilesPanel() {
  const t = useTranslations('reports.files');
  const errorText = useErrorText();
  const files = trpc.reports.exports.useQuery(undefined, {
    retry: false,
    // Followed only while something is being made.
    refetchInterval: (query) =>
      query.state.data?.some((f) => f.status === 'queued' || f.status === 'running') ? 5000 : false,
  });
  const download = trpc.reports.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (!files.data || files.data.length === 0) return null;
  return (
    <Card padding="md" data-testid="report-files">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('hint')}</p>
      <ul className="mt-3 divide-y divide-border">
        {files.data.map((file) => (
          <li
            key={file.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
            data-testid="report-file"
          >
            <span className="min-w-0 flex-1 text-body">
              {t('name', { title: file.title, format: t(`format.${file.format}`) })}
              <span className="block text-callout text-text-2">
                {t('asked', { day: formatDay(file.askedAt.slice(0, 10)) })}
                {file.rows === null ? '' : ` · ${t('rows', { count: file.rows })}`}
              </span>
            </span>
            <Badge
              tone={
                file.status === 'ready'
                  ? 'positive'
                  : file.status === 'failed'
                    ? 'negative'
                    : 'neutral'
              }
            >
              {t(`status.${file.status}`)}
            </Badge>
            {file.status === 'ready' && (
              <Button
                size="sm"
                variant="secondary"
                leading={<Download />}
                loading={download.isPending && download.variables?.id === file.id}
                onClick={() => download.mutate({ id: file.id })}
              >
                {t('download')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
