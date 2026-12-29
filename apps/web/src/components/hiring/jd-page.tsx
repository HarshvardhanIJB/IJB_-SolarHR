'use client';

import {
  Badge,
  Button,
  CollectionPage,
  DataTable,
  Field,
  FirstRun,
  Input,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Switch,
  Textarea,
  createDataTableColumns,
  formatDate,
  toast,
  type DataTableView,
  Page,
  PageHeader,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { useCan, useHiringErrorText, useLookups, type RouterOutputs } from './hooks';
import { NoAccess } from './no-access';
import { HiringSectionNav } from './section-nav';
import { LoadError } from '../load-error';

type Template = RouterOutputs['hiring']['jd']['list'][number];
const helper = createDataTableColumns<Template>();
const NONE = '__none__';

/** Hiring → Job descriptions: reusable templates per role, each save a new version. */
export function JobDescriptionsPage() {
  const t = useTranslations('hiring.jd');
  const errorText = useHiringErrorText();
  const { can } = useCan();
  const list = trpc.hiring.jd.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<{ template: Template | null } | null>(null);
  const [views, setViews] = useState<DataTableView[]>(() => [
    { id: 'all', name: t('views.all'), state: {} },
    {
      id: 'active',
      name: t('views.active'),
      state: { columnFilters: [{ id: 'status', value: ['active'] }] },
    },
  ]);
  const canManage = can('recruitment.jd.manage');

  const rows = useMemo(
    () => (list.data ?? []).map((tpl) => ({ ...tpl, status: tpl.active ? 'active' : 'inactive' })),
    [list.data],
  );
  type Row = (typeof rows)[number];
  const columns = useMemo(() => {
    const h = createDataTableColumns<Row>();
    return [
      h.accessor('name', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
      }),
      h.accessor((r) => r.designationName ?? '', {
        id: 'designation',
        header: t('cols.designation'),
        cell: (c) => c.getValue() || '—',
        meta: { label: t('cols.designation') },
      }),
      h.accessor((r) => r.latest?.version ?? 0, {
        id: 'version',
        header: t('cols.version'),
        cell: (c) => <span className="num">v{c.getValue()}</span>,
        meta: { label: t('cols.version'), width: '96px', align: 'right' },
      }),
      h.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={c.getValue() === 'active' ? 'positive' : 'neutral'}>
            {t(`status.${c.getValue() as 'active'}`)}
          </Badge>
        ),
        meta: {
          label: t('cols.status'),
          filter: {
            options: [
              { value: 'active', label: t('status.active') },
              { value: 'inactive', label: t('status.inactive') },
            ],
          },
        },
      }),
      h.accessor('updatedAt', {
        header: t('cols.updated'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.updated'), align: 'right' },
      }),
    ];
  }, [t]);
  void helper;

  if (list.isError && list.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<HiringSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  const empty = !list.isLoading && rows.length === 0;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: list.data ? t('subtitle', { count: rows.length }) : t('subtitleLoading'),
          tabs: <HiringSectionNav inHeader />,
          actions: canManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setEditing({ template: null })}
            >
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={
          list.isError ? (
            <LoadError query={list} title={t('loadFailed')}>
              {errorText(list.error)}
            </LoadError>
          ) : undefined
        }
        table={
          list.isLoadingError ? null : empty ? (
            <FirstRun
              illustration="inbox"
              title={t('emptyTitle')}
              description={t('emptyBody')}
              action={
                canManage ? (
                  <Button
                    variant="primary"
                    leading={<Plus />}
                    onClick={() => setEditing({ template: null })}
                  >
                    {t('new')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              views={views}
              onSaveView={(v) => {
                setViews((vs) => [...vs, v]);
                toast({ title: t('viewSaved', { name: v.name }) });
              }}
              searchPlaceholder={t('search')}
              selectable={false}
              maxHeight="fill"
              onRowOpen={(r) => setEditing({ template: r })}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.name}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.designationName ?? t('noDesignation')}
                    </span>
                  </span>
                  <span className="num text-callout text-text-2">v{r.latest?.version ?? 0}</span>
                </span>
              )}
            />
          )
        }
      />
      <TemplateSheet editing={editing} canManage={canManage} onClose={() => setEditing(null)} />
    </>
  );
}

/** One template: its fields, its versions, and "save as a new version". */
function TemplateSheet({
  editing,
  canManage,
  onClose,
}: {
  editing: { template: Template | null } | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('hiring.jd');
  const errorText = useHiringErrorText();
  const lookups = useLookups();
  const utils = trpc.useUtils();
  useEscapeClose(editing !== null, onClose);
  const template = editing?.template ?? null;
  const detail = trpc.hiring.jd.get.useQuery(
    { id: template?.id ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: Boolean(template), retry: false },
  );
  const [name, setName] = useState('');
  const [designationId, setDesignationId] = useState(NONE);
  const [summary, setSummary] = useState('');
  const [lines, setLines] = useState('');
  const [requirements, setRequirements] = useState('');
  const [active, setActive] = useState(true);
  const [touched, setTouched] = useState(false);

  const latest = detail.data?.template.latest ?? template?.latest ?? null;
  useEffect(() => {
    if (!editing) return;
    setTouched(false);
    setName(template?.name ?? '');
    setDesignationId(template?.designationId ?? NONE);
    setSummary(latest?.summary ?? '');
    setLines((latest?.responsibilities ?? []).join('\n'));
    setRequirements(latest?.requirements ?? '');
    setActive(template?.active ?? true);
    // Reset when another template (or a new one) opens, or its latest version arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, latest?.id]);

  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const done = () => {
    toast({ title: t('saved'), tone: 'positive' });
    void utils.hiring.jd.invalidate();
    onClose();
  };
  const create = trpc.hiring.jd.create.useMutation({ onSuccess: done, onError });
  const save = trpc.hiring.jd.saveVersion.useMutation({ onSuccess: done, onError });
  const setActiveFlag = trpc.hiring.jd.setActive.useMutation({
    onSuccess: () => void utils.hiring.jd.invalidate(),
    onError,
  });

  const invalid = name.trim().length < 2 || summary.trim().length < 10;
  const submit = () => {
    setTouched(true);
    if (invalid) return;
    const content = {
      summary: summary.trim(),
      responsibilities: lines
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      requirements: requirements.trim() || null,
    };
    const designation = designationId === NONE ? null : designationId;
    if (template)
      save.mutate({
        id: template.id,
        content: { ...content, name: name.trim(), designationId: designation },
      });
    else create.mutate({ ...content, name: name.trim(), designationId: designation });
  };

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={template ? template.name : t('newTitle')}
        description={template ? t('versionNote', { version: latest?.version ?? 1 }) : t('newBody')}
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            {canManage && (
              <Button
                variant="primary"
                loading={create.isPending || save.isPending}
                onClick={submit}
                data-testid="jd-save"
              >
                {template ? t('saveVersion') : t('create')}
              </Button>
            )}
          </>
        }
      >
        {template && detail.isLoading ? (
          <Skeleton className="h-64" rounded="card" />
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <Field
              label={t('name')}
              required
              {...(touched && name.trim().length < 2 ? { error: t('required') } : {})}
            >
              <Input
                value={name}
                disabled={!canManage}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
              />
            </Field>
            <Field label={t('designation')} optionalLabel={t('optional')}>
              <Select
                value={designationId}
                disabled={!canManage}
                onValueChange={setDesignationId}
                options={[
                  { value: NONE, label: t('noDesignation') },
                  ...lookups.designations.map((d) => ({ value: d.id, label: d.name })),
                ]}
              />
            </Field>
            <Field
              label={t('summary')}
              required
              {...(touched && summary.trim().length < 10 ? { error: t('summaryShort') } : {})}
            >
              <Textarea
                value={summary}
                disabled={!canManage}
                onChange={(e) => setSummary(e.target.value)}
                rows={4}
                maxLength={2000}
              />
            </Field>
            <Field
              label={t('responsibilities')}
              hint={t('responsibilitiesHint')}
              optionalLabel={t('optional')}
            >
              <Textarea
                value={lines}
                disabled={!canManage}
                onChange={(e) => setLines(e.target.value)}
                rows={6}
              />
            </Field>
            <Field label={t('requirements')} optionalLabel={t('optional')}>
              <Textarea
                value={requirements}
                disabled={!canManage}
                onChange={(e) => setRequirements(e.target.value)}
                rows={3}
                maxLength={2000}
              />
            </Field>
            {template && canManage && (
              <Switch
                checked={active}
                onCheckedChange={(v) => {
                  setActive(v);
                  setActiveFlag.mutate({ id: template.id, active: v });
                }}
                label={t('active')}
                description={t('activeHint')}
              />
            )}
            {template && (detail.data?.versions.length ?? 0) > 0 && (
              <section aria-label={t('history')} className="flex flex-col gap-2">
                <h3 className="text-headline">{t('history')}</h3>
                <ul className="flex flex-col gap-1.5 text-callout text-text-2">
                  {detail.data!.versions.map((v) => (
                    <li key={v.id}>
                      <span className="num">v{v.version}</span> · {formatDate(v.createdAt)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </form>
        )}
      </SheetContent>
    </Sheet>
  );
}
