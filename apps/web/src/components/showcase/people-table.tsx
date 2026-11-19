'use client';

import {
  Avatar,
  Badge,
  Button,
  DataTable,
  GradePill,
  createDataTableColumns,
  toast,
  useInspector,
  type DataTableView,
  DescriptionList,
  Timeline,
} from '@solarhr/ui';
import { Mail, MessageSquare, Send, UserMinus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import {
  departmentOf,
  departments,
  grades,
  people as seedPeople,
  type PersonWithPosition,
} from './data/org';

const helper = createDataTableColumns<
  PersonWithPosition & { department: string; grade: string; title: string }
>();

/** People collection used by the data-table group and the collection pattern. */
export function PeopleTable({ loading = false }: { loading?: boolean }) {
  const t = useTranslations('showcase.people');
  const inspector = useInspector();
  const [rows, setRows] = useState(() =>
    seedPeople.map((p) => ({
      ...p,
      department: p.position.departmentId,
      grade: p.position.grade,
      title: p.position.title,
    })),
  );
  const [views, setViews] = useState<DataTableView[]>([
    { id: 'all', name: t('views.all'), state: {} },
    {
      id: 'probation',
      name: t('views.probation'),
      state: { columnFilters: [{ id: 'status', value: ['probation'] }] },
    },
    {
      id: 'projects',
      name: t('views.projects'),
      state: {
        columnFilters: [{ id: 'department', value: ['proj'] }],
        sorting: [{ id: 'grade', desc: false }],
      },
    },
  ]);

  const statusTone = { active: 'positive', probation: 'accent', notice: 'warning' } as const;

  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        cell: (c) => (
          <span className="flex items-center gap-3">
            <Avatar name={c.getValue()} size="sm" decorative />
            <span className="min-w-0">
              <span className="block truncate font-medium">{c.getValue()}</span>
              <span className="block truncate text-callout text-text-2">
                {c.row.original.email}
              </span>
            </span>
          </span>
        ),
        enableHiding: false,
      }),
      helper.accessor('title', {
        header: t('cols.title'),
        meta: {
          label: t('cols.title'),
          editable: {
            kind: 'text',
            onCommit: (id, v) => {
              setRows((r) => r.map((x) => (x.id === id ? { ...x, title: v } : x)));
              toast({ title: t('saved') });
            },
          },
        },
      }),
      helper.accessor('department', {
        header: t('cols.department'),
        cell: (c) => departmentOf(c.getValue()).name,
        filterFn: 'inSet',
        meta: {
          label: t('cols.department'),
          filter: { options: departments.map((d) => ({ value: d.id, label: d.name })) },
          exportValue: (r) => departmentOf((r as { department: string }).department).name,
        },
      }),
      helper.accessor('grade', {
        header: t('cols.grade'),
        cell: (c) => <GradePill grade={c.getValue()} />,
        sortFn: (a, b) =>
          grades.indexOf(a.original.grade as never) - grades.indexOf(b.original.grade as never),
        filterFn: 'inSet',
        meta: {
          label: t('cols.grade'),
          filter: { options: grades.map((g) => ({ value: g, label: g })) },
          width: '96px',
        },
      }),
      helper.accessor('location', {
        header: t('cols.location'),
        meta: {
          label: t('cols.location'),
          editable: {
            kind: 'select',
            options: ['Pune HQ', 'Bengaluru', 'Jodhpur site', 'Anantapur site'].map((v) => ({
              value: v,
              label: v,
            })),
            onCommit: (id, v) =>
              setRows((r) => r.map((x) => (x.id === id ? { ...x, location: v } : x))),
          },
        },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        cell: (c) => <Badge tone={statusTone[c.getValue()]}>{t(`status.${c.getValue()}`)}</Badge>,
        filterFn: 'inSet',
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['active', 'probation', 'notice'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            })),
          },
        },
      }),
      helper.accessor('joined', {
        header: t('cols.joined'),
        meta: { label: t('cols.joined'), align: 'right' },
        cell: (c) => <span className="num">{c.getValue()}</span>,
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );

  return (
    <DataTable
      label={t('label')}
      data={rows}
      columns={columns}
      getRowId={(r) => r.id}
      loading={loading}
      views={views}
      onSaveView={(v) => {
        setViews((vs) => [...vs, v]);
        toast({ title: t('viewSaved', { name: v.name }) });
      }}
      searchPlaceholder={t('search')}
      exportFileName="people"
      activeRowId={inspector.current?.key ?? null}
      onRowOpen={(p) =>
        inspector.open({
          key: p.id,
          title: p.name,
          description: p.title,
          content: (
            <div className="flex flex-col gap-6">
              <div className="flex items-center gap-3">
                <Avatar name={p.name} size="lg" status={p.status === 'notice' ? 'away' : 'in'} />
                <div>
                  <p className="text-headline">{p.name}</p>
                  <p className="text-callout text-text-2">{departmentOf(p.department).name}</p>
                </div>
              </div>
              <div className="flex gap-2">
                <Button size="sm" leading={<Mail />}>
                  {t('email')}
                </Button>
                <Button size="sm" leading={<MessageSquare />}>
                  {t('message')}
                </Button>
              </div>
              <DescriptionList
                columns={2}
                items={[
                  { label: t('cols.grade'), value: <GradePill grade={p.grade} /> },
                  { label: t('cols.location'), value: p.location },
                  { label: t('cols.joined'), value: <span className="num">{p.joined}</span> },
                  { label: t('phone'), value: <span className="num">{p.phone}</span> },
                ]}
              />
              <Timeline
                items={[
                  { id: 'a', actor: 'Kabir Malhotra', title: t('tl.review'), time: t('tl.t1') },
                  { id: 'b', title: t('tl.joined'), time: p.joined, tone: 'positive' },
                ]}
              />
            </div>
          ),
        })
      }
      mobileActions={(p) => [
        {
          label: t('email'),
          icon: <Mail />,
          tone: 'accent',
          onAction: () => toast({ title: t('emailing', { name: p.name }) }),
        },
        {
          label: t('offboard'),
          icon: <UserMinus />,
          tone: 'negative',
          onAction: () => toast({ title: t('offboarding', { name: p.name }), tone: 'info' }),
        },
      ]}
      renderMobileRow={(p) => (
        <span className="flex items-center gap-3">
          <Avatar name={p.name} size="md" decorative />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-medium">{p.name}</span>
            <span className="block truncate text-callout text-text-2">{p.title}</span>
          </span>
          <GradePill grade={p.grade} />
        </span>
      )}
      bulkActions={(ids, clear) => (
        <>
          <Button
            size="sm"
            leading={<Send />}
            onClick={() => {
              toast({ title: t('bulkSent', { count: ids.length }) });
              clear();
            }}
          >
            {t('bulkMessage')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              toast({ title: t('bulkExported', { count: ids.length }) });
              clear();
            }}
          >
            {t('bulkExport')}
          </Button>
        </>
      )}
    />
  );
}
