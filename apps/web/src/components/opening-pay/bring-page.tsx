'use client';

import { Banner, Button, Card, CardHeader, Page, PageHeader, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { downloadBase64, readFileBase64 } from '../imports/import-wizard';
import { useOpeningError, type OpeningUpload } from './hooks';

/** Bringing figures in: the template, the dry run with its row-by-row report, then send. */
export function BringPage() {
  const t = useTranslations('openingPay.bring');
  const fail = useOpeningError();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [result, setResult] = useState<OpeningUpload | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const failed = (error: unknown) => setFailure(fail(error));
  const template = trpc.openingPay.template.useMutation({
    onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64),
    onError: failed,
  });
  const upload = trpc.openingPay.upload.useMutation({
    onSuccess: async (r) => {
      setResult(r);
      setFailure(null);
      await utils.openingPay.invalidate();
    },
    onError: failed,
  });
  const submit = trpc.openingPay.submit.useMutation({
    onSuccess: async (_, input) => {
      toast({ title: t('sent'), tone: 'positive' });
      await utils.openingPay.invalidate();
      router.push(`/staff/payroll/opening/batches/${input.batchId}`);
    },
    onError: failed,
  });
  const discard = trpc.openingPay.discard.useMutation({
    onSuccess: async () => {
      toast({ title: t('dropped') });
      setResult(null);
      await utils.openingPay.invalidate();
    },
    onError: failed,
  });
  const clean = result?.status === 'dry_run_clean';
  return (
    <Page width="reading">
      <PageHeader title={t('title')} back={{ href: '/staff/payroll/opening', label: t('back') }} />
      <div className="flex flex-col gap-4">
        <Card>
          <CardHeader title={t('step1')} subtitle={t('step1Text')} />
          <Button loading={template.isPending} onClick={() => template.mutate()}>
            {t('template')}
          </Button>
        </Card>
        <Card>
          <CardHeader title={t('step2')} subtitle={t('step2Text')} />
          <input
            type="file"
            accept=".xlsx"
            data-testid="opening-file"
            aria-label={t('fileLabel')}
            className="block w-full text-callout"
            disabled={upload.isPending}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setFailure(null);
              setResult(null);
              upload.mutate({
                fileName: file.name,
                contentBase64: await readFileBase64(file),
              });
              event.target.value = '';
            }}
          />
          {upload.isPending && <p className="mt-3 text-callout text-text-2">{t('checking')}</p>}
          {failure && (
            <p role="alert" className="mt-3 text-callout text-negative">
              {failure}
            </p>
          )}
          {result && (
            <div className="mt-4 flex flex-col gap-3" data-testid="opening-result">
              <Banner
                tone={result.alreadyUploaded ? 'info' : clean ? 'positive' : 'negative'}
                title={
                  result.alreadyUploaded
                    ? t('already')
                    : clean
                      ? t('clean', { rows: result.rowCount, people: result.peopleCount })
                      : t('errors', { count: result.errors.length })
                }
              />
              {result.errors.length > 0 && (
                <ul className="list-disc pl-5 text-callout" data-testid="opening-errors">
                  {result.errors.slice(0, 40).map((issue, i) => (
                    <li key={`${issue.row}-${i}`} className="break-words">
                      {issue.row > 0
                        ? t('rowIssue', { row: issue.row, message: issue.message })
                        : t('fileIssue', { message: issue.message })}
                    </li>
                  ))}
                </ul>
              )}
              {result.warnings.length > 0 && (
                <div className="text-callout text-text-2">
                  <p className="font-medium">{t('warnings')}</p>
                  <ul className="list-disc pl-5">
                    {result.warnings.slice(0, 20).map((issue, i) => (
                      <li key={`${issue.row}-${i}`} className="break-words">
                        {issue.row > 0
                          ? t('rowIssue', { row: issue.row, message: issue.message })
                          : t('fileIssue', { message: issue.message })}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {result.annotatedBase64 && (
                <div>
                  <Button
                    onClick={() =>
                      downloadBase64('earlier-months-problems.xlsx', result.annotatedBase64!)
                    }
                  >
                    {t('annotated')}
                  </Button>
                </div>
              )}
            </div>
          )}
        </Card>
        {clean && result && (
          <Card>
            <CardHeader title={t('step3')} subtitle={t('step3Text')} />
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                loading={submit.isPending}
                onClick={() => submit.mutate({ batchId: result.batchId })}
              >
                {t('send')}
              </Button>
              <Button
                loading={discard.isPending}
                onClick={() => discard.mutate({ batchId: result.batchId })}
              >
                {t('drop')}
              </Button>
            </div>
          </Card>
        )}
      </div>
    </Page>
  );
}
