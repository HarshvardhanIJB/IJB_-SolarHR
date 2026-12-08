'use client';

import {
  Banner,
  Button,
  CheckDraw,
  DatePicker,
  Field,
  Select,
  StatTile,
  Textarea,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  DownloadButton,
  downloadBase64,
  ImportFileStep,
  ImportIssueList,
  ImportWizard,
  readFileBase64,
  type IssueItem,
} from '../imports/import-wizard';
import { STATE_CODES, useRulesError, type ReadScope } from './hooks';
import { IssueText } from './issues';
import { NoAccess } from './no-access';
import { ValueView } from './value-view';
import { LoadError } from '../load-error';

const SAME = '*';
type Report = {
  ok: boolean;
  rowCount: number;
  errors: { row: number; column?: string | undefined; code: string; message: string }[];
  warnings: { row: number; column?: string | undefined; code: string; message: string }[];
  annotatedBase64: string | null;
  value: unknown;
};

/**
 * Upload a rule table from Excel (slabs, lookup, calendar): choose the table and when it applies,
 * download the template (or the current table), upload, check row by row, and create a draft
 * version. The draft goes through the same submission and approval as any edit.
 */
export function UploadTablePage({
  packKey,
  scope,
  baseVersionId,
}: {
  packKey: string;
  scope: ReadScope;
  baseVersionId?: string | undefined;
}) {
  const t = useTranslations('rules.upload');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const router = useRouter();
  const pack = trpc.rules.packs.get.useQuery(
    { key: packKey, asOf: scope.asOf, ...(scope.state ? { state: scope.state } : {}) },
    { retry: false },
  );
  const [step, setStep] = useState(0);
  const [field, setField] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [state, setState] = useState(SAME);
  const [note, setNote] = useState('');
  const [file, setFile] = useState<{ name: string; base64: string } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [problems, setProblems] = useState<Parameters<typeof IssueText>[0]['issue'][]>([]);
  const dryRun = trpc.rules.table.dryRun.useMutation();
  const upload = trpc.rules.table.upload.useMutation();
  const template = trpc.rules.table.template.useMutation();
  const exportTable = trpc.rules.table.export.useMutation();

  if (pack.isError && pack.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const def = pack.data?.pack;
  const tables = (def?.fields ?? []).filter(
    (f) => f.kind === 'slabs' || f.kind === 'lookup' || f.kind === 'calendar',
  );
  const chosen = field ?? tables[0]?.name ?? null;
  const baseId = baseVersionId ?? pack.data?.resolved.version?.id;
  const stateChoice = state === SAME ? undefined : state;

  const check = async (picked: File) => {
    if (!chosen) return;
    setFailure(null);
    try {
      const base64 = await readFileBase64(picked);
      setFile({ name: picked.name, base64 });
      const result = await dryRun.mutateAsync({
        packKey,
        field: chosen,
        fileName: picked.name,
        contentBase64: base64,
      });
      setReport(result as Report);
      setStep(2);
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  const create = async () => {
    if (!chosen || !file || !from || !baseId) return;
    setFailure(null);
    setProblems([]);
    try {
      const result = await upload.mutateAsync({
        packKey,
        field: chosen,
        baseVersionId: baseId,
        effectiveFrom: from,
        ...(stateChoice ? { scope: { country: 'IN' as const, state: stateChoice } } : {}),
        ...(note.trim() ? { changeNote: note.trim() } : {}),
        fileName: file.name,
        contentBase64: file.base64,
      });
      if (!result.ok) {
        setProblems(result.issues);
        if (result.issues.length === 0) setStep(2);
        return;
      }
      router.push(`/staff/settings/rules/versions/${result.draft.id}`);
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  const items: IssueItem[] = report
    ? [...report.errors, ...report.warnings].map((issue, index) => ({
        key: `${issue.code}:${issue.row}:${issue.column ?? ''}:${index}`,
        category: report.errors.includes(issue) ? 'error' : 'warning',
        categoryLabel: report.errors.includes(issue) ? t('errorsLabel') : t('warningsLabel'),
        severity: report.errors.includes(issue) ? ('error' as const) : ('warning' as const),
        title: issue.message,
        where:
          issue.row > 0 ? t('where', { row: issue.row, column: issue.column ?? '—' }) : t('file'),
        status: 'open' as const,
        requiresDecision: report.errors.includes(issue),
      }))
    : [];
  const label = def?.label ?? packKey;

  return (
    <ImportWizard
      header={{
        title: t('title', { pack: label }),
        subtitle: t('subtitle'),
        back: { href: `/staff/settings/rules/${packKey}`, label: t('back') },
      }}
      label={t('title', { pack: label })}
      current={step}
      onCurrentChange={setStep}
      steps={[
        {
          id: 'choose',
          label: t('steps.choose'),
          canContinue: !!chosen && !!from && !!baseId,
          content: (
            <div className="flex flex-col gap-5">
              <h2 className="text-title-2">{t('chooseTitle')}</h2>
              {pack.isLoadingError ? (
                <LoadError query={pack} />
              ) : tables.length === 0 ? (
                <Banner tone="warning" title={t('noTables')} />
              ) : (
                <>
                  <Field label={t('table')}>
                    <Select
                      value={chosen ?? ''}
                      onValueChange={(v) => setField(v)}
                      options={tables.map((f) => ({
                        value: f.name,
                        label: `${f.label ?? f.name} (${t(`kind.${f.kind as 'slabs' | 'lookup' | 'calendar'}`)})`,
                      }))}
                    />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={t('effectiveFrom')} required>
                      <DatePicker
                        value={from}
                        onValueChange={setFrom}
                        placeholder={t('pickDate')}
                      />
                    </Field>
                    <Field label={t('state')} hint={t('stateHint')}>
                      <Select
                        value={state}
                        onValueChange={setState}
                        options={[
                          { value: SAME, label: t('sameScope') },
                          ...STATE_CODES.map((code) => ({
                            value: code,
                            label: `${ts(code)} (${code})`,
                          })),
                        ]}
                      />
                    </Field>
                  </div>
                  <Field label={t('note')} optionalLabel={t('optional')}>
                    <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
                  </Field>
                  {!baseId && <Banner tone="warning" title={t('noBase')} />}
                </>
              )}
            </div>
          ),
        },
        {
          id: 'upload',
          label: t('steps.upload'),
          canContinue: report !== null,
          content: (
            <ImportFileStep
              title={t('uploadTitle')}
              description={t('uploadBody')}
              onFile={(f) => void check(f)}
              busy={dryRun.isPending}
              error={failure}
            >
              <div className="flex flex-wrap gap-2">
                <DownloadButton
                  loading={template.isPending}
                  onDownload={() =>
                    chosen &&
                    template.mutate(
                      { packKey, field: chosen },
                      { onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64) },
                    )
                  }
                >
                  {t('template')}
                </DownloadButton>
                {baseId && (
                  <DownloadButton
                    loading={exportTable.isPending}
                    onDownload={() =>
                      chosen &&
                      exportTable.mutate(
                        { versionId: baseId, field: chosen },
                        { onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64) },
                      )
                    }
                  >
                    {t('current')}
                  </DownloadButton>
                )}
              </div>
            </ImportFileStep>
          ),
        },
        {
          id: 'check',
          label: t('steps.check'),
          canContinue: report?.ok === true,
          footerAction: (
            <Button
              variant="primary"
              loading={upload.isPending}
              disabled={!report?.ok || !from || !baseId}
              onClick={() => void create()}
            >
              {t('createDraft')}
            </Button>
          ),
          content: report && (
            <div className="flex flex-col gap-5">
              <div className="grid gap-3 sm:grid-cols-3">
                <StatTile label={t('rows')} value={report.rowCount} />
                <StatTile label={t('errors')} value={report.errors.length} />
                <StatTile label={t('warnings')} value={report.warnings.length} />
              </div>
              {report.ok ? (
                <Banner tone="positive" title={t('clean')}>
                  {t('cleanBody')}
                </Banner>
              ) : (
                <Banner tone="negative" title={t('fixFirst')} />
              )}
              {failure && <Banner tone="negative" title={failure} />}
              {problems.length > 0 && (
                <ul
                  role="alert"
                  className="flex flex-col gap-2 rounded-control bg-negative-soft px-3 py-2 text-callout text-negative-ink"
                >
                  {problems.map((p, i) => (
                    <li key={i}>
                      <IssueText issue={p} />
                    </li>
                  ))}
                </ul>
              )}
              <ImportIssueList items={items} emptyText={t('noIssues')} />
              {report.annotatedBase64 && (
                <div>
                  <DownloadButton
                    onDownload={() => downloadBase64('review.xlsx', report.annotatedBase64!)}
                  >
                    {t('annotated')}
                  </DownloadButton>
                </div>
              )}
              {report.ok && report.value ? (
                <div className="flex flex-col gap-2">
                  <h3 className="text-headline">{t('preview')}</h3>
                  <ValueView
                    value={report.value as Parameters<typeof ValueView>[0]['value']}
                    label={t('preview')}
                  />
                </div>
              ) : null}
              {upload.isSuccess && upload.data.ok && (
                <CheckDraw size={48} label={t('createDraft')} />
              )}
            </div>
          ),
        },
      ]}
    />
  );
}
