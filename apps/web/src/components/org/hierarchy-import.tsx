'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  CheckDraw,
  Combobox,
  DatePicker,
  DescriptionList,
  Field,
  Input,
  PageSkeleton,
  Select,
  toast,
} from '@solarhr/ui';
import type { DepartmentTarget, GradeTarget, ImportMapping } from '@solarhr/module-org';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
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
import { LoadError } from '../load-error';
import { ApprovalPanel } from './approval-panel';
import { useErrorText, type RouterOutputs } from './hooks';
import { NoAccess } from './no-access';

type State = RouterOutputs['org']['import']['get'];
type Item = State['plan']['items'][number];

const CREATE = '__create__';
const NONE = '__none__';

const slug = (label: string, taken: Set<string>) => {
  const base =
    label
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 14) || 'DEPT';
  let code = base;
  for (let n = 2; taken.has(code); n += 1) code = `${base}-${n}`;
  taken.add(code);
  return code;
};

/**
 * Organisation → Import: upload the hierarchy workbook, map it to masters, review the gaps,
 * fix or accept each one, send it for approval; a second person approves and it is committed.
 */
export function HierarchyImportWizard({ batchId }: { batchId?: string }) {
  const t = useTranslations('org.imports');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [step, setStep] = useState(0);
  const [initialised, setInitialised] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [already, setAlready] = useState<string | null>(null);
  const batch = trpc.org.import.get.useQuery(
    { id: batchId! },
    { enabled: Boolean(batchId), retry: false },
  );
  const upload = trpc.org.import.upload.useMutation();
  const setMapping = trpc.org.import.setMapping.useMutation();
  const [draft, setDraft] = useState<ImportMapping | null>(null);

  const state = batch.data;
  useEffect(() => {
    if (state && !initialised) {
      setInitialised(true);
      setDraft(state.mapping as ImportMapping);
      setStep(state.status === 'draft' ? 1 : 3);
    }
  }, [state, initialised]);

  const refresh = () => utils.org.import.get.invalidate({ id: batchId! });

  if (batchId && batch.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (batchId && batch.isError) {
    return batch.error.data?.code === 'FORBIDDEN' ? (
      <NoAccess />
    ) : (
      <LoadError query={batch} title={t('loadFailed')}>
        {errorText(batch.error)}
      </LoadError>
    );
  }

  const onFile = async (file: File) => {
    setUploadError(null);
    setAlready(null);
    try {
      const contentBase64 = await readFileBase64(file);
      const result = await upload.mutateAsync({ fileName: file.name, contentBase64 });
      if (result.status === 'already_imported') {
        setAlready(result.batchId);
        return;
      }
      router.push(`/staff/organisation/import/${result.batchId}`);
    } catch (error) {
      setUploadError(errorText(error));
    }
  };

  const mapped = state && draft ? mappingComplete(state, draft) : false;
  const blocking = state?.plan.stats.blocking ?? 0;

  const steps = [
    {
      id: 'upload',
      label: t('steps.upload'),
      noBack: true,
      canContinue: Boolean(batchId),
      content: (
        <ImportFileStep
          title={t('upload.title')}
          description={t('upload.body')}
          onFile={(f) => void onFile(f)}
          busy={upload.isPending}
          error={uploadError}
        >
          {already && (
            <Banner
              tone="info"
              title={t('upload.alreadyTitle')}
              action={
                <Button asChild size="sm">
                  <Link href={`/staff/organisation/import/${already}`}>
                    {t('upload.alreadyOpen')}
                  </Link>
                </Button>
              }
            >
              {t('upload.alreadyBody')}
            </Banner>
          )}
          {!batchId && <EarlierImports />}
        </ImportFileStep>
      ),
    },
    {
      id: 'map',
      label: t('steps.map'),
      canContinue: mapped && state?.status === 'draft',
      content:
        state && draft ? (
          <MapStep state={state} draft={draft} setDraft={setDraft} />
        ) : (
          <p>{t('loading')}</p>
        ),
    },
    {
      id: 'review',
      label: t('steps.review'),
      canContinue: blocking === 0 && state?.status === 'draft',
      content: state ? (
        <ReviewStep state={state} onChanged={() => void refresh()} />
      ) : (
        <p>{t('loading')}</p>
      ),
    },
    {
      id: 'approval',
      label: t('steps.approval'),
      content: state ? (
        <ApprovalStep state={state} onChanged={() => void refresh()} />
      ) : (
        <p>{t('loading')}</p>
      ),
      footerAction: <span />,
    },
  ];

  return (
    <ImportWizard
      header={{
        title: t('title'),
        subtitle: state ? t('subtitleFile', { file: state.fileName }) : t('subtitle'),
        back: { href: '/staff/organisation/import', label: t('backToList') },
      }}
      label={t('title')}
      steps={steps}
      current={step}
      onCurrentChange={setStep}
      onContinue={async (index) => {
        if (index === 1 && draft && batchId && state?.status === 'draft') {
          try {
            await setMapping.mutateAsync({ id: batchId, mapping: draft });
            await refresh();
          } catch (error) {
            toast({ title: errorText(error), tone: 'negative' });
            return false;
          }
        }
        return true;
      }}
      summary={state ? <PlanSummary state={state} /> : undefined}
    />
  );
}

/** Every workbook label has a target. */
function mappingComplete(state: State, draft: ImportMapping): boolean {
  return (
    state.labels.departments.every((l) => draft.departments[l.key]) &&
    state.labels.grades.every((l) => draft.grades[l.key])
  );
}

function PlanSummary({ state }: { state: State }) {
  const t = useTranslations('org.imports.summary');
  const s = state.plan.stats;
  return (
    <Card>
      <CardHeader title={t('title')} subtitle={t(`status.${state.status}`)} />
      <DescriptionList
        items={[
          { label: t('positions'), value: <span className="num">{s.positions - s.existing}</span> },
          { label: t('filled'), value: <span className="num">{s.filled}</span> },
          { label: t('vacant'), value: <span className="num">{s.vacant}</span> },
          { label: t('departments'), value: <span className="num">{s.departments}</span> },
          { label: t('needDecision'), value: <span className="num">{s.blocking}</span> },
        ]}
      />
    </Card>
  );
}

function EarlierImports() {
  const t = useTranslations('org.imports');
  const list = trpc.org.import.list.useQuery(undefined, { retry: false });
  if (list.isLoadingError) return <LoadError query={list} />;
  if (!list.data || list.data.length === 0) return null;
  return (
    <section aria-labelledby="earlier-imports">
      <h3 id="earlier-imports" className="mb-2 text-headline">
        {t('earlier')}
      </h3>
      <ul className="flex flex-col divide-y divide-border rounded-card border border-border">
        {list.data.map((b) => (
          <li key={b.id} className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <Link
                className="truncate text-body text-accent-ink hover:underline"
                href={`/staff/organisation/import/${b.id}`}
              >
                {b.fileName}
              </Link>
              <p className="text-callout text-text-2">{t('earlierRows', { count: b.rowCount })}</p>
            </div>
            <Badge
              tone={
                b.status === 'committed'
                  ? 'positive'
                  : b.status === 'rejected'
                    ? 'negative'
                    : 'neutral'
              }
            >
              {t(`summary.status.${b.status}`)}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ================================================================================== map */

function MapStep({
  state,
  draft,
  setDraft,
}: {
  state: State;
  draft: ImportMapping;
  setDraft: (m: ImportMapping) => void;
}) {
  const t = useTranslations('org.imports.map');
  const readOnly = state.status !== 'draft';
  const created = useRef({
    departments: new Map<string, DepartmentTarget>(),
    grades: new Map<string, GradeTarget>(),
  });
  // Remember the created-master proposals so switching to an existing one and back keeps them.
  useMemo(() => {
    const taken = new Set(state.masters.departments.map((d) => d.code));
    for (const label of state.labels.departments) {
      const original = state.mapping.departments[label.key];
      created.current.departments.set(
        label.key,
        original && 'create' in original
          ? original
          : { create: { code: slug(label.text, taken), name: label.text } },
      );
    }
    for (const label of state.labels.grades) {
      const original = state.mapping.grades[label.key];
      if (original && 'create' in original) created.current.grades.set(label.key, original);
    }
  }, [state]);

  const entityOptions = [
    { value: NONE, label: t('entityNone') },
    ...state.masters.entities.map((e) => ({ value: e.id, label: `${e.code} · ${e.legalName}` })),
  ];
  return (
    <div className="flex flex-col gap-8">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('body')}</p>
      </div>

      <section className="flex flex-col gap-3">
        <h3 className="text-headline">{t('entities')}</h3>
        <p className="text-callout text-text-2">{t('entitiesHint')}</p>
        {state.masters.entities.length === 0 && <Banner tone="warning" title={t('noEntities')} />}
        {state.labels.remarks.map((label) => (
          <Field key={label.key} label={t('remark', { text: label.text, rows: label.rows })}>
            <Select
              disabled={readOnly}
              value={draft.entities[label.key] ?? NONE}
              onValueChange={(v) =>
                setDraft({
                  ...draft,
                  entities: { ...draft.entities, [label.key]: v === NONE ? null : v },
                })
              }
              options={entityOptions}
            />
          </Field>
        ))}
        <Field label={t('defaultEntity')} hint={t('defaultEntityHint')}>
          <Select
            disabled={readOnly}
            value={draft.defaultEntityId ?? NONE}
            onValueChange={(v) => setDraft({ ...draft, defaultEntityId: v === NONE ? null : v })}
            options={entityOptions}
          />
        </Field>
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-headline">{t('departments')}</h3>
        <p className="text-callout text-text-2">{t('departmentsHint')}</p>
        {state.labels.departments.map((label) => {
          const target = draft.departments[label.key];
          const value = !target ? '' : 'id' in target ? target.id : CREATE;
          return (
            <Field
              key={label.key}
              label={t('workbookDept', { text: label.text, rows: label.rows })}
            >
              <Select
                disabled={readOnly}
                value={value}
                placeholder={t('choose')}
                onValueChange={(v) =>
                  setDraft({
                    ...draft,
                    departments: {
                      ...draft.departments,
                      [label.key]:
                        v === CREATE ? created.current.departments.get(label.key)! : { id: v },
                    },
                  })
                }
                options={[
                  { value: CREATE, label: t('createDept', { name: label.text }) },
                  ...state.masters.departments.map((d) => ({
                    value: d.id,
                    label: d.name,
                    meta: d.code,
                  })),
                ]}
              />
            </Field>
          );
        })}
      </section>

      <section className="flex flex-col gap-3">
        <h3 className="text-headline">{t('grades')}</h3>
        <p className="text-callout text-text-2">{t('gradesHint')}</p>
        {state.labels.grades.map((label) => {
          const target = draft.grades[label.key];
          const createTarget = created.current.grades.get(label.key);
          const value = !target ? '' : 'id' in target ? target.id : CREATE;
          return (
            <Field
              key={label.key}
              label={t('workbookGrade', { text: label.text, rows: label.rows })}
            >
              <Select
                disabled={readOnly}
                value={value}
                placeholder={t('choose')}
                onValueChange={(v) =>
                  setDraft({
                    ...draft,
                    grades: {
                      ...draft.grades,
                      [label.key]: v === CREATE ? createTarget! : { id: v },
                    },
                  })
                }
                options={[
                  ...(createTarget && 'create' in createTarget
                    ? [
                        {
                          value: CREATE,
                          label: t('createGrade', {
                            code: createTarget.create.code,
                            rank: createTarget.create.rank,
                          }),
                        },
                      ]
                    : []),
                  ...state.masters.grades.map((g) => ({
                    value: g.id,
                    label: g.label,
                    meta: String(g.rank),
                  })),
                ]}
              />
            </Field>
          );
        })}
      </section>

      <Field label={t('startDate')} hint={t('startDateHint')}>
        <DatePicker
          disabled={readOnly}
          value={draft.effectiveFrom ?? null}
          onValueChange={(v) => {
            const next = { ...draft };
            if (v) next.effectiveFrom = v;
            else delete next.effectiveFrom;
            setDraft(next);
          }}
        />
      </Field>
    </div>
  );
}

/* ================================================================================ review */

function ReviewStep({ state, onChanged }: { state: State; onChanged: () => void }) {
  const t = useTranslations('org.imports.review');
  const tc = useTranslations('org.imports.category');
  const errorText = useErrorText();
  const editable = state.status === 'draft';
  const fix = trpc.org.import.fix.useMutation({
    onSuccess: onChanged,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const decide = trpc.org.import.decide.useMutation({
    onSuccess: onChanged,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const annotated = trpc.org.import.annotated.useMutation({
    onSuccess: (r) => downloadBase64(r.fileName, r.contentBase64),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const seats = state.plan.positions;
  const seatOf = (row: number) => seats.find((p) => p.rowNumber === row);

  const items: IssueItem[] = state.plan.items.map((item) => {
    const seat = seatOf(item.rowNumber);
    return {
      key: item.key,
      category: item.category,
      categoryLabel: tc(item.category),
      severity: item.severity,
      title: t(`items.${item.category}`, {
        ...item.params,
        name: seat?.person?.name ?? '',
        seat: item.seat,
        row: item.rowNumber,
        label: String(item.params.label ?? ''),
      } as never),
      where: t('where', {
        seat: item.seat,
        row: item.rowNumber,
        department: seat?.departmentName || seat?.deptLabel || '',
      }),
      status: item.status,
      requiresDecision: item.requiresDecision,
      ...(editable
        ? {
            actions: (
              <ItemActions
                item={item}
                state={state}
                pending={fix.isPending || decide.isPending}
                onFix={(kind, value, extra) =>
                  fix.mutate({
                    id: state.id,
                    kind,
                    row: item.rowNumber,
                    value,
                    ...(extra?.noItem ? {} : { itemKey: item.key }),
                  })
                }
                onAccept={() =>
                  decide.mutate({ id: state.id, keys: [item.key], status: 'accepted' })
                }
                onReopen={() => decide.mutate({ id: state.id, keys: [item.key], status: 'open' })}
              />
            ),
          }
        : {}),
    };
  });

  const s = state.plan.stats;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('body')}</p>
      </div>
      <dl className="flex flex-wrap gap-x-6 gap-y-1 text-callout">
        {(
          [
            ['positions', s.positions],
            ['vacant', s.vacant],
            ['open', s.blocking],
          ] as const
        ).map(([key, value]) => (
          <div key={key} className="flex items-center gap-1.5">
            <dt className="text-text-2">{t(`stats.${key}`)}</dt>
            <dd className="num font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {s.blocking > 0 ? (
        <Banner tone="warning" title={t('blocked', { count: s.blocking })} />
      ) : (
        <Banner tone="positive" title={t('ready')} />
      )}
      <Banner tone="info" title={t('inferredTitle')}>
        {t('inferredBody')}
      </Banner>
      <ImportIssueList
        items={items}
        emptyText={t('empty')}
        {...(editable
          ? {
              onAcceptOpen: (keys: string[]) =>
                decide.mutate({ id: state.id, keys, status: 'accepted' }),
            }
          : {})}
      />
      <div>
        <DownloadButton
          loading={annotated.isPending}
          onDownload={() => annotated.mutate({ id: state.id })}
        >
          {t('download')}
        </DownloadButton>
      </div>
    </div>
  );
}

function ItemActions({
  item,
  state,
  pending,
  onFix,
  onAccept,
  onReopen,
}: {
  item: Item;
  state: State;
  pending: boolean;
  onFix: (
    kind: 'entity' | 'department' | 'phone' | 'reportsTo' | 'dropPerson',
    value?: unknown,
    extra?: { noItem?: boolean },
  ) => void;
  onAccept: () => void;
  onReopen: () => void;
}) {
  const t = useTranslations('org.imports.review.actions');
  const [phone, setPhone] = useState('');
  const seat = state.plan.positions.find((p) => p.rowNumber === item.rowNumber);
  const accept = (label: string) => (
    <Button size="sm" disabled={pending} onClick={onAccept}>
      {label}
    </Button>
  );
  if (item.status === 'accepted') {
    return (
      <Button size="sm" variant="ghost" disabled={pending} onClick={onReopen}>
        {t('reopen')}
      </Button>
    );
  }
  switch (item.category) {
    case 'missing_entity':
      return (
        <>
          <div className="w-52">
            <Select
              aria-label={t('chooseEntity')}
              value=""
              placeholder={t('chooseEntity')}
              onValueChange={(v) => onFix('entity', v)}
              options={state.masters.entities.map((e) => ({ value: e.id, label: e.code }))}
            />
          </div>
          {item.status === 'open' && accept(t('leaveBlank'))}
        </>
      );
    case 'invalid_phone':
      return (
        <>
          <div className="w-40">
            <Input
              aria-label={t('phone')}
              inputMode="tel"
              placeholder={t('phoneExample')}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <Button
            size="sm"
            disabled={pending || phone.trim().length === 0}
            onClick={() => onFix('phone', phone.trim())}
          >
            {t('apply')}
          </Button>
          {item.status === 'open' && accept(t('withoutPhone'))}
        </>
      );
    case 'department_mismatch':
      return (
        <>
          <div className="w-56">
            <Select
              aria-label={t('moveTo')}
              value=""
              placeholder={t('moveTo')}
              onValueChange={(v) => onFix('department', { id: v })}
              options={state.masters.departments.map((d) => ({ value: d.id, label: d.name }))}
            />
          </div>
          {item.status === 'open' && accept(t('keep'))}
        </>
      );
    case 'possible_duplicate':
      return (
        <>
          {item.status === 'open' && accept(t('differentPeople'))}
          <Button
            size="sm"
            disabled={pending || item.status === 'fixed'}
            onClick={() => onFix('dropPerson')}
          >
            {t('dropPerson')}
          </Button>
        </>
      );
    case 'inferred_reports_to':
      return (
        <div className="w-56">
          <Combobox
            aria-label={t('changeLine')}
            value={seat?.reportsToRow != null ? String(seat.reportsToRow) : null}
            onValueChange={(v) =>
              onFix('reportsTo', v === null ? null : Number(v), { noItem: true })
            }
            options={state.plan.positions
              .filter((p) => p.rowNumber !== item.rowNumber)
              .map((p) => ({
                value: String(p.rowNumber),
                label: p.title,
                hint: p.departmentName || p.deptLabel,
              }))}
            placeholder={t('changeLine')}
            searchPlaceholder={t('search')}
            emptyText={t('noMatches')}
          />
        </div>
      );
    case 'unknown_department':
    case 'unknown_grade':
      return item.status === 'open' && item.params.create === true
        ? accept(t('acceptCreate'))
        : null;
    case 'vacant_seat':
      return null;
    default:
      return item.requiresDecision && item.status === 'open' ? accept(t('accept')) : null;
  }
}

/* ============================================================================== approval */

function ApprovalStep({ state, onChanged }: { state: State; onChanged: () => void }) {
  const t = useTranslations('org.imports.approval');
  const errorText = useErrorText();
  const submit = trpc.org.import.submit.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      onChanged();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const s = state.plan.stats;
  const summary = (state.summary ?? {}) as Record<string, number>;

  if (state.status === 'committed') {
    return (
      <div className="flex flex-col items-center gap-4 py-6 text-center">
        <CheckDraw size={72} label={t('doneTitle')} />
        <h2 className="text-title-2">{t('doneTitle')}</h2>
        <p className="max-w-md text-body text-text-2">
          {t('doneBody', {
            positions: summary.positions ?? 0,
            people: summary.people ?? 0,
            vacant: summary.vacant ?? 0,
            lines: summary.unconfirmedLines ?? 0,
          })}
        </p>
        <Button asChild variant="primary">
          <Link href="/staff/organisation">{t('openPositions')}</Link>
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-title-2">{t('title')}</h2>
        <p className="mt-1 text-body text-text-2">{t('body')}</p>
      </div>
      <DescriptionList
        columns={2}
        items={[
          { label: t('positions'), value: <span className="num">{s.positions - s.existing}</span> },
          { label: t('people'), value: <span className="num">{s.filled}</span> },
          {
            label: t('departmentsCreated'),
            value: <span className="num">{s.departmentsToCreate}</span>,
          },
          { label: t('gradesCreated'), value: <span className="num">{s.gradesToCreate}</span> },
        ]}
      />
      <Banner tone="info" title={t('flagTitle')}>
        {t('flagBody')}
      </Banner>
      {state.status === 'draft' && (
        <div className="flex flex-col gap-3">
          {s.blocking > 0 && <Banner tone="warning" title={t('blocked', { count: s.blocking })} />}
          <div>
            <Button
              variant="primary"
              loading={submit.isPending}
              disabled={s.blocking > 0}
              onClick={() => submit.mutate({ id: state.id })}
            >
              {t('submit')}
            </Button>
          </div>
        </div>
      )}
      {state.status === 'rejected' && <Banner tone="negative" title={t('rejected')} />}
      {state.approval && state.status !== 'draft' && (
        <ApprovalPanel requestId={state.approval.requestId} onDecided={onChanged} />
      )}
    </div>
  );
}
