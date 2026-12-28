'use client';

import type { QueryDef } from '@solarhr/module-reports/client';
import { Button, toast } from '@solarhr/ui';
import { FileSpreadsheet, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { trpc } from '../../../trpc/client';
import { saveBase64 } from '../../payroll-outputs/hooks';
import { useErrorText } from '../hooks';

export type Source = { reportId: string } | { datasetId: string; query: QueryDef };

/** The two ways to take a built report away. Each is recorded. */
export function ExportButtons({ source }: { source: Source }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const take = trpc.reports.builder.export.useMutation({
    onSuccess: (file) => {
      saveBase64(file.base64, file.fileName, file.mediaType);
      toast({
        title: t(file.truncated ? 'downloadedShort' : 'downloaded', { count: file.rows }),
        tone: file.truncated ? 'warning' : 'positive',
      });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const busy = (format: 'csv' | 'xlsx') => take.isPending && take.variables?.format === format;
  return (
    <>
      <Button
        variant="secondary"
        leading={<FileText />}
        loading={busy('csv')}
        onClick={() => take.mutate({ source, format: 'csv' })}
        data-testid="builder-export-csv"
      >
        {t('csv')}
      </Button>
      <Button
        variant="secondary"
        leading={<FileSpreadsheet />}
        loading={busy('xlsx')}
        onClick={() => take.mutate({ source, format: 'xlsx' })}
        data-testid="builder-export-excel"
      >
        {t('excel')}
      </Button>
    </>
  );
}
