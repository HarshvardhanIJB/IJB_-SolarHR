'use client';

import { Banner, Button, CheckDraw, StatTile, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from '../org/hooks';
import {
  DownloadButton,
  downloadBase64,
  ImportFileStep,
  ImportIssueList,
  ImportWizard,
  readFileBase64,
  type IssueItem,
} from './import-wizard';

type Report = {
  ok: boolean;
  rowCount: number;
  errors: { row: number; column?: string | undefined; code: string; message: string }[];
  warnings: { row: number; column?: string | undefined; code: string; message: string }[];
  annotatedBase64: string | null;
};

/**
 * The ready-made driver for any WP-04 import spec: upload → dry run with the issue list and the
 * annotated workbook → commit (one transaction; the same file never imports twice).
 *
 *   <KitImportWizard specKey="core.departments" title="Import departments" />
 */
export function KitImportWizard({ specKey, title }: { specKey: string; title: string }) {
  const t = useTranslations('org.imports');
  const errorText = useErrorText();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [outcome, setOutcome] = useState<'committed' | 'already' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const dryRun = trpc.imports.dryRun.useMutation();
  const commit = trpc.imports.commit.useMutation();
  const template = trpc.imports.template.useMutation();

  const items: IssueItem[] = report
    ? [...report.errors, ...report.warnings].map((issue, index) => ({
        key: `${issue.code}:${issue.row}:${issue.column ?? ''}:${index}`,
        category: issue.code,
        categoryLabel: t('kit.row', { row: issue.row }),
        severity: report.errors.includes(issue) ? ('error' as const) : ('warning' as const),
        title: issue.message,
        where:
          issue.row > 0
            ? t('kit.where', { row: issue.row, column: issue.column ?? '—' })
            : t('kit.file'),
        status: 'open' as const,
        requiresDecision: false,
      }))
    : [];

  const upload = async (picked: File) => {
    setFailure(null);
    try {
      const base64 = await readFileBase64(picked);
      setFile({ name: picked.name, base64 });
      const result = await dryRun.mutateAsync({
        specKey,
        fileName: picked.name,
        contentBase64: base64,
      });
      setReport(result as Report);
      setStep(1);
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  const run = async () => {
    if (!file) return;
    try {
      const result = await commit.mutateAsync({
        specKey,
        fileName: file.name,
        contentBase64: file.base64,
      });
      if (result.status === 'rejected') {
        setReport(result.report as Report);
        setStep(1);
        return;
      }
      setOutcome(result.status === 'committed' ? 'committed' : 'already');
      toast({ title: t('kit.done'), tone: 'positive' });
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  return (
    <ImportWizard
      header={{ title, subtitle: t('kit.subtitle') }}
      label={title}
      current={step}
      onCurrentChange={setStep}
      steps={[
        {
          id: 'upload',
          label: t('kit.steps.upload'),
          canContinue: report !== null,
          content: (
            <ImportFileStep
              title={t('kit.uploadTitle')}
              description={t('kit.uploadBody')}
              onFile={(f) => void upload(f)}
              busy={dryRun.isPending}
              error={failure}
            >
              <div>
                <DownloadButton
                  loading={template.isPending}
                  onDownload={() =>
                    template.mutate(
                      { specKey },
                      { onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64) },
                    )
                  }
                >
                  {t('kit.template')}
                </DownloadButton>
              </div>
            </ImportFileStep>
          ),
        },
        {
          id: 'results',
          label: t('kit.steps.results'),
          canContinue: report?.ok === true,
          content: report && (
            <div className="flex flex-col gap-5">
              <div className="grid gap-3 sm:grid-cols-3">
                <StatTile label={t('kit.rows')} value={report.rowCount} />
                <StatTile label={t('kit.errors')} value={report.errors.length} />
                <StatTile label={t('kit.warnings')} value={report.warnings.length} />
              </div>
              {report.ok ? (
                <Banner tone="positive" title={t('kit.clean')} />
              ) : (
                <Banner tone="negative" title={t('kit.fixFirst')} />
              )}
              <ImportIssueList items={items} emptyText={t('kit.noIssues')} defaultFilter="all" />
              {report.annotatedBase64 && (
                <div>
                  <DownloadButton
                    onDownload={() => downloadBase64('review.xlsx', report.annotatedBase64!)}
                  >
                    {t('annotated')}
                  </DownloadButton>
                </div>
              )}
            </div>
          ),
        },
        {
          id: 'commit',
          label: t('kit.steps.commit'),
          noBack: outcome !== null,
          footerAction: outcome ? (
            <span />
          ) : (
            <Button
              variant="primary"
              loading={commit.isPending}
              disabled={!report?.ok}
              onClick={() => void run()}
            >
              {t('kit.commit')}
            </Button>
          ),
          content: outcome ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <CheckDraw size={72} label={t('kit.done')} />
              <h2 className="text-title-2">
                {outcome === 'committed' ? t('kit.done') : t('kit.already')}
              </h2>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <h2 className="text-title-2">{t('kit.commitTitle')}</h2>
              <p className="text-body text-text-2">
                {t('kit.commitBody', { count: report?.rowCount ?? 0 })}
              </p>
              {failure && <Banner tone="negative" title={failure} />}
            </div>
          ),
        },
      ]}
    />
  );
}
