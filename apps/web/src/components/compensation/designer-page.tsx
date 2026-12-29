'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Combobox,
  ConfirmDialog,
  DatePicker,
  EmptyState,
  Field,
  IconButton,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { ArrowDown, ArrowUp, Save, Send, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalPanel } from '../org/approval-panel';
import { LoadError } from '../load-error';
import { useAsk } from '../payroll-run/use-ask';
import { BreakdownPanel } from './breakdown-panel';
import { NoAccess } from './no-access';
import { ReportView } from './report-view';
import { STATUS_TONE, SECTION_PATHS, loose, useCan, useCompError, type Report } from './hooks';

interface Row {
  code: string;
  revision: number;
  label: string;
  category: string;
  formula: string;
  eligibility?: string | null | undefined;
  paid: boolean;
  taxable: boolean;
  prorate: boolean;
}

const asRow = (c: Row): Row => ({
  code: c.code,
  revision: c.revision,
  label: c.label,
  category: c.category,
  formula: c.formula,
  eligibility: c.eligibility ?? null,
  paid: c.paid,
  taxable: c.taxable,
  prorate: c.prorate,
});

/**
 * The structure designer: a version of a structure as an ordered list of components with their
 * formulas, checked while you type (formulas, cycles, the wage rule across the bands of the grades
 * it serves) and shown as a worked breakdown computed by the payroll engine. Only a draft can be
 * edited; submitting an invalid structure is refused with the reason.
 */
export function DesignerPage({
  structureId,
  versionId,
}: {
  structureId: string;
  versionId: string;
}) {
  const t = useTranslations('compensation.designer');
  const tc = useTranslations('compensation.common');
  const tcat = loose(useTranslations('compensation.components.categories'));
  const categoryLabel = (key: string) => (tcat.has(key) ? tcat(key) : key.replace(/_/g, ' '));
  const errorText = useCompError();
  const router = useRouter();
  const { can } = useCan();
  const utils = trpc.useUtils();
  const version = trpc.compensation.structures.version.useQuery(
    { id: versionId },
    { retry: false },
  );
  const detail = trpc.compensation.structures.get.useQuery({ id: structureId }, { retry: false });
  const library = trpc.compensation.components.list.useQuery(undefined, { retry: false });
  const gradeList = trpc.compensation.policy.grades.useQuery(undefined, { retry: false });
  const states = trpc.compensation.structures.states.useQuery(undefined, { retry: false });
  const matrix = trpc.compensation.policy.matrix.useQuery(undefined, { retry: false });

  const [rows, setRows] = useState<Row[] | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState<string | null>(null);
  const [changeNote, setChangeNote] = useState('');
  const [servedGrades, setServedGrades] = useState<string[]>([]);
  const [saved, setSaved] = useState<Report | null>(null);
  const [refusal, setRefusal] = useState<Report | null>(null);
  const [adding, setAdding] = useState<string | null>(null);

  useEffect(() => {
    if (!version.data || rows !== null) return;
    setRows(version.data.components.map(asRow));
    setEffectiveFrom(version.data.effectiveFrom);
    setChangeNote(version.data.changeNote);
    setServedGrades(version.data.validation?.grades ?? []);
  }, [version.data, rows]);

  const editable = version.data?.status === 'draft' && can('compensation.structure.manage');
  const draft = useDeferredValue({
    effectiveFrom: effectiveFrom ?? '2000-01-01',
    changeNote,
    components: rows ?? [],
    grades: servedGrades,
    levels: version.data?.validation?.levels ?? [],
  });
  const live = trpc.compensation.structures.check.useQuery(draft, {
    enabled: rows !== null && rows.length > 0 && effectiveFrom !== null,
    retry: false,
    placeholderData: (previous) => previous,
  });
  const report: Report | undefined = live.data ?? refusal ?? saved ?? undefined;

  const payload = () => ({
    effectiveFrom: effectiveFrom!,
    changeNote,
    components: rows!,
    grades: servedGrades,
    levels: version.data?.validation?.levels ?? [],
  });
  const done = () => {
    void utils.compensation.structures.invalidate();
  };
  const discarding = useAsk<true>();
  const save = trpc.compensation.structures.saveDraft.useMutation({
    onSuccess: (r) => {
      setSaved(r);
      setRefusal(null);
      toast({ title: t('saved'), tone: 'positive' });
      done();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const submit = trpc.compensation.structures.submit.useMutation({
    onSuccess: (r) => {
      if (r.ok) {
        toast({ title: t('submitted'), tone: 'positive' });
        done();
        router.push(`${SECTION_PATHS.structures}/${structureId}`);
      } else {
        setRefusal(r.report);
        toast({ title: t('refused'), tone: 'negative' });
      }
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const discard = trpc.compensation.structures.discard.useMutation({
    onSuccess: () => {
      done();
      router.push(`${SECTION_PATHS.structures}/${structureId}`);
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  const saveThenSubmit = async () => {
    setRefusal(null);
    try {
      await save.mutateAsync({ versionId, draft: payload() });
      submit.mutate({ versionId });
    } catch {
      // The save error is already shown.
    }
  };

  const grades = useMemo(() => (gradeList.data ?? []).map((g) => g.code), [gradeList.data]);
  const defaults = useMemo(() => {
    const code = servedGrades[0] ?? grades[Math.floor(grades.length / 2)] ?? '';
    const band = matrix.data?.rows.find((r) => r.grade.code === code)?.band;
    return {
      grade: code,
      annual: band
        ? ((BigInt(band.minPaise) + BigInt(band.maxPaise)) / 2n / 100_000n) * 100_000n
        : null,
    };
  }, [servedGrades, grades, matrix.data]);

  if (version.isError && version.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  if (version.isLoading || rows === null || !version.data) {
    if (version.isError) {
      const code = version.error.data?.code;
      return (
        <Page>
          {code === 'NOT_FOUND' || code === 'BAD_REQUEST' ? (
            <EmptyState illustration="search" title={t('notFound')} />
          ) : (
            <LoadError query={version} />
          )}
        </Page>
      );
    }
    return <PageSkeleton kind="record" label={tc('loading')} />;
  }
  const v = version.data;
  const structure = detail.data?.structure;
  const used = new Set(rows.map((r) => r.code));
  const addable = (library.data ?? [])
    .filter((c) => c.active && !used.has(c.code))
    .map((c) => ({ value: c.code, label: c.label, hint: c.code }));
  const move = (i: number, by: -1 | 1) =>
    setRows((current) => {
      const next = [...(current ?? [])];
      const j = i + by;
      if (j < 0 || j >= next.length) return next;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const update = (i: number, patch: Partial<Row>) =>
    setRows((current) => (current ?? []).map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const blocked = report && !report.ok;

  return (
    <Page>
      <PageHeader
        title={t('title', { name: structure?.name ?? '', version: v.versionNo })}
        subtitle={t('subtitle')}
        back={{ href: `${SECTION_PATHS.structures}/${structureId}`, label: t('back') }}
        meta={
          <>
            <Badge tone={STATUS_TONE[v.status]}>{t(`status.${v.status}` as never)}</Badge>
            {structure && <Badge>{structure.code}</Badge>}
            <span className="text-callout text-text-2">
              {t('effective', { date: formatDate(v.effectiveFrom) })}
            </span>
          </>
        }
        actions={
          editable ? (
            <>
              <Button
                leading={<Save />}
                loading={save.isPending}
                onClick={() => save.mutate({ versionId, draft: payload() })}
              >
                {t('save')}
              </Button>
              <Button
                variant="primary"
                leading={<Send />}
                loading={submit.isPending}
                disabled={rows.length === 0}
                onClick={() => void saveThenSubmit()}
              >
                {t('submit')}
              </Button>
            </>
          ) : undefined
        }
      />
      {v.status === 'pending' && v.approvalRequestId && (
        <div className="mb-6">
          <ApprovalPanel requestId={v.approvalRequestId} onDecided={done} />
        </div>
      )}
      {!editable && v.status === 'draft' && (
        <Banner tone="info" title={t('readOnly')} className="mb-6" />
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,460px)]">
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader title={t('details')} />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('effectiveFrom')} required>
                <DatePicker
                  clearable={false}
                  value={effectiveFrom}
                  onValueChange={(d) => d && setEffectiveFrom(d)}
                  disabled={!editable}
                />
              </Field>
              <Field label={t('changeNote')} optionalLabel={tc('optional')}>
                <Input
                  value={changeNote}
                  disabled={!editable}
                  onChange={(e) => setChangeNote(e.target.value)}
                />
              </Field>
              <Field label={t('servesGrades')} hint={t('servesHint')} className="sm:col-span-2">
                <Combobox
                  multiple
                  value={servedGrades}
                  onValueChange={setServedGrades}
                  disabled={!editable}
                  options={grades.map((g) => ({ value: g, label: g }))}
                  placeholder={t('pickGrades')}
                  searchPlaceholder={t('searchGrades')}
                  aria-label={t('servesGrades')}
                />
              </Field>
            </div>
          </Card>
          <Card>
            <CardHeader title={t('components')} subtitle={t('componentsBody')} />
            {rows.length === 0 ? (
              <EmptyState
                illustration="inbox"
                title={t('noComponents')}
                description={t('noComponentsBody')}
              />
            ) : (
              <ol
                className="divide-y divide-border border-t border-border"
                data-testid="designer-components"
              >
                {rows.map((r, i) => (
                  <li key={r.code} className="py-3" data-testid={`component-${r.code}`}>
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <span className="font-medium">{r.label}</span>
                      <span className="code text-caption text-text-2">{r.code}</span>
                      <span className="text-caption text-text-2">
                        {r.paid ? t('paid') : t('working')}
                      </span>
                      <span className="ml-auto flex gap-1">
                        <IconButton
                          label={t('moveUp', { name: r.label })}
                          disabled={!editable || i === 0}
                          onClick={() => move(i, -1)}
                          icon={<ArrowUp />}
                        />
                        <IconButton
                          label={t('moveDown', { name: r.label })}
                          disabled={!editable || i === rows.length - 1}
                          onClick={() => move(i, 1)}
                          icon={<ArrowDown />}
                        />
                        <IconButton
                          label={t('remove', { name: r.label })}
                          disabled={!editable}
                          onClick={() =>
                            setRows((current) => (current ?? []).filter((_, n) => n !== i))
                          }
                          icon={<Trash2 />}
                        />
                      </span>
                    </div>
                    <Field label={t('formula')} className="mb-2">
                      <Textarea
                        rows={2}
                        value={r.formula}
                        disabled={!editable}
                        onChange={(e) => update(i, { formula: e.target.value })}
                        className="code"
                        aria-label={t('formulaOf', { name: r.label })}
                      />
                    </Field>
                    <p className="text-caption text-text-2">
                      {r.paid ? `${t('category')}: ${categoryLabel(r.category)}` : t('workingHint')}
                      {r.paid
                        ? ` · ${r.taxable ? t('taxable') : t('nonTaxable')} · ${r.prorate ? t('prorated') : t('notProrated')}`
                        : ''}
                    </p>
                  </li>
                ))}
              </ol>
            )}
            {editable && (
              <div className="mt-4 flex items-end gap-2">
                <Field label={t('addComponent')} className="min-w-0 flex-1">
                  <Combobox
                    value={adding}
                    onValueChange={(code) => {
                      const c = (library.data ?? []).find((x) => x.code === code);
                      if (c) setRows((current) => [...(current ?? []), asRow(c)]);
                      setAdding(null);
                    }}
                    options={addable}
                    placeholder={t('pickComponent')}
                    searchPlaceholder={t('searchComponents')}
                    emptyText={t('noMoreComponents')}
                    aria-label={t('addComponent')}
                  />
                </Field>
              </div>
            )}
          </Card>
        </div>
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader
              title={t('validation')}
              subtitle={blocked ? t('validationBlocked') : t('validationBody')}
            />
            {report ? (
              <ReportView report={report} />
            ) : (
              <p className="text-callout text-text-2">{t('validationEmpty')}</p>
            )}
          </Card>
          <BreakdownPanel
            components={rows}
            grades={grades}
            defaultGrade={defaults.grade}
            defaultAnnualPaise={defaults.annual}
            states={states.data ?? []}
          />
          {editable && (
            <Card>
              <CardHeader title={t('discardTitle')} subtitle={t('discardBody')} />
              <Button
                leading={<Trash2 />}
                loading={discard.isPending}
                onClick={() => discarding.ask(true)}
              >
                {t('discard')}
              </Button>
              <ConfirmDialog
                open={discarding.asked !== null}
                onOpenChange={discarding.onOpenChange}
                title={t('discardConfirmTitle')}
                description={t('discardBody')}
                confirmLabel={t('discard')}
                cancelLabel={t('keepDraft')}
                destructive
                onConfirm={() => discard.mutate({ versionId })}
              />
            </Card>
          )}
        </div>
      </div>
    </Page>
  );
}
