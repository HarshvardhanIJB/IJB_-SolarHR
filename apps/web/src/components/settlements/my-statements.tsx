'use client';

import { Button, Card, toast } from '@solarhr/ui';
import { Download, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { saveLink } from '../payroll-outputs/hooks';
import { LoadError } from '../load-error';
import { FullStatement } from '../pay-documents/full-copy';
import { useDayLabel, useErrorText } from './hooks';

/**
 * The person's own full and final settlement statement, under their payslips: shown only when there
 * is one (a paid settlement). Opening it is logged, as for a payslip; no amount shows here.
 */
export function MyStatements() {
  const t = useTranslations('settlements.mine');
  const errorText = useErrorText();
  const day = useDayLabel();
  const list = trpc.settlements.statement.mine.useQuery(undefined, { retry: false });
  const download = trpc.settlements.statement.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  // Quiet when there is none; a failed read says so (with the statements on screen when a refresh failed).
  const failed = list.isError ? (
    <div className="mb-6">
      <LoadError query={list} title={errorText(list.error)} />
    </div>
  ) : null;
  if (!list.data || list.data.length === 0) return failed;
  return (
    <section aria-labelledby="my-statements-title" className="mb-6" data-testid="my-statements">
      <h2 id="my-statements-title" className="mb-3 text-title-3">
        {t('title')}
      </h2>
      {failed}
      <ul className="flex flex-col gap-3">
        {list.data.map((st) => (
          <li key={st.id}>
            <Card padding="md" data-testid="my-statement">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <span className="flex min-w-0 flex-1 basis-60 items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-control bg-accent-soft text-accent-ink">
                    <FileText aria-hidden="true" className="size-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-headline">{t('statement')}</span>
                    <span className="block text-callout text-text-2">
                      {t('lastDay', { date: day(st.lastWorkingDay) })}
                      {st.paidOn ? ` · ${t('paidOn', { date: day(st.paidOn) })}` : ''}
                    </span>
                  </span>
                </span>
                <Button
                  leading={<Download />}
                  disabled={!st.ready}
                  loading={download.isPending && download.variables?.id === st.id}
                  onClick={() => download.mutate({ id: st.id })}
                  data-testid="my-statement-download"
                >
                  {st.ready ? t('download') : t('preparing')}
                </Button>
                {st.ready && <FullStatement id={st.id} />}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}
