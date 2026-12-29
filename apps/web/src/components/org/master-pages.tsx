'use client';

import { GradePill } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { useCan, type RouterOutputs } from './hooks';
import { ActiveBadge, MasterPage, createMasterColumns } from './master-page';

type Grade = RouterOutputs['org']['grades']['list'][number];
type Designation = RouterOutputs['org']['designations']['list'][number];
type CostCentre = RouterOutputs['org']['costCentres']['list'][number];
type Department = RouterOutputs['org']['departments']['list'][number];

const forbidden = (error: unknown) =>
  (error as { data?: { code?: string } } | null)?.data?.code === 'FORBIDDEN';

/** Settings → Grades: code, rank (0 = most senior) and label. The policy matrix lives in rule packs. */
export function GradesPage() {
  const t = useTranslations('org.master.grades');
  const { can } = useCan();
  const utils = trpc.useUtils();
  const list = trpc.org.grades.list.useQuery(undefined, { retry: false });
  const create = trpc.org.grades.create.useMutation();
  const update = trpc.org.grades.update.useMutation();
  const helper = createMasterColumns<Grade>();
  const columns = useMemo(
    () => [
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code'), primary: true },
        enableHiding: false,
        cell: (c) => <GradePill grade={c.getValue()} />,
      }),
      helper.accessor('label', { header: t('cols.label'), meta: { label: t('cols.label') } }),
      helper.accessor('rank', {
        header: t('cols.rank'),
        meta: { label: t('cols.rank'), align: 'right' },
        cell: (c) => <span className="code">{c.getValue()}</span>,
      }),
      helper.accessor('active', {
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) => <ActiveBadge active={c.getValue()} />,
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );
  return (
    <MasterPage<Grade>
      id="grades"
      rows={list.data}
      loading={list.isLoading}
      onRetry={list.refetch}
      error={list.error}
      forbidden={forbidden(list.error)}
      canManage={can('org.grade.manage')}
      searchPlaceholder={t('search')}
      columns={columns}
      fields={[
        {
          key: 'code',
          label: t('fields.code'),
          type: 'text',
          required: true,
          createOnly: true,
          hint: t('fields.codeHint'),
        },
        { key: 'label', label: t('fields.label'), type: 'text', required: true },
        {
          key: 'rank',
          label: t('fields.rank'),
          type: 'number',
          required: true,
          hint: t('fields.rankHint'),
        },
      ]}
      initial={(row) => ({
        code: row?.code ?? '',
        label: row?.label ?? '',
        rank: row ? String(row.rank) : '',
      })}
      save={async ({ id, values, active }) => {
        const rank = Number(values.rank);
        if (id) await update.mutateAsync({ id, label: values.label!.trim(), rank, active });
        else
          await create.mutateAsync({
            code: values.code!.trim(),
            label: values.label!.trim(),
            rank,
          });
        await utils.org.grades.invalidate();
      }}
    />
  );
}

/** Settings → Designations. */
export function DesignationsPage() {
  const t = useTranslations('org.master.designations');
  const { can } = useCan();
  const utils = trpc.useUtils();
  const list = trpc.org.designations.list.useQuery(undefined, { retry: false });
  const create = trpc.org.designations.create.useMutation();
  const update = trpc.org.designations.update.useMutation();
  const helper = createMasterColumns<Designation>();
  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
      }),
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code') },
        cell: (c) => <span className="code">{c.getValue()}</span>,
      }),
      helper.accessor('active', {
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) => <ActiveBadge active={c.getValue()} />,
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );
  return (
    <MasterPage<Designation>
      id="designations"
      rows={list.data}
      loading={list.isLoading}
      onRetry={list.refetch}
      error={list.error}
      forbidden={forbidden(list.error)}
      canManage={can('org.designation.manage')}
      searchPlaceholder={t('search')}
      columns={columns}
      fields={[
        { key: 'code', label: t('fields.code'), type: 'text', required: true, createOnly: true },
        { key: 'name', label: t('fields.name'), type: 'text', required: true },
      ]}
      initial={(row) => ({ code: row?.code ?? '', name: row?.name ?? '' })}
      save={async ({ id, values, active }) => {
        if (id) await update.mutateAsync({ id, name: values.name!.trim(), active });
        else await create.mutateAsync({ code: values.code!.trim(), name: values.name!.trim() });
        await utils.org.designations.invalidate();
      }}
    />
  );
}

/** Settings → Cost centres. */
export function CostCentresPage() {
  const t = useTranslations('org.master.costCentres');
  const { can } = useCan();
  const utils = trpc.useUtils();
  const list = trpc.org.costCentres.list.useQuery(undefined, { retry: false });
  const create = trpc.org.costCentres.create.useMutation();
  const update = trpc.org.costCentres.update.useMutation();
  const helper = createMasterColumns<CostCentre>();
  const columns = useMemo(
    () => [
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code'), primary: true },
        enableHiding: false,
        cell: (c) => <span className="code font-medium">{c.getValue()}</span>,
      }),
      helper.accessor('name', { header: t('cols.name'), meta: { label: t('cols.name') } }),
      helper.accessor('active', {
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) => <ActiveBadge active={c.getValue()} />,
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );
  return (
    <MasterPage<CostCentre>
      id="costCentres"
      rows={list.data}
      loading={list.isLoading}
      onRetry={list.refetch}
      error={list.error}
      forbidden={forbidden(list.error)}
      canManage={can('org.cost_centre.manage')}
      searchPlaceholder={t('search')}
      columns={columns}
      fields={[
        { key: 'code', label: t('fields.code'), type: 'text', required: true, createOnly: true },
        { key: 'name', label: t('fields.name'), type: 'text', required: true },
      ]}
      initial={(row) => ({ code: row?.code ?? '', name: row?.name ?? '' })}
      save={async ({ id, values, active }) => {
        if (id) await update.mutateAsync({ id, name: values.name!.trim(), active });
        else await create.mutateAsync({ code: values.code!.trim(), name: values.name!.trim() });
        await utils.org.costCentres.invalidate();
      }}
    />
  );
}

/** Organisation → Departments (core table; heads are the seats flagged as head). */
export function DepartmentsPage() {
  const t = useTranslations('org.master.departments');
  const { can } = useCan();
  const utils = trpc.useUtils();
  const list = trpc.org.departments.list.useQuery(undefined, { retry: false });
  const create = trpc.org.departments.create.useMutation();
  const update = trpc.org.departments.update.useMutation();
  const helper = createMasterColumns<Department>();
  const byId = useMemo(() => new Map((list.data ?? []).map((d) => [d.id, d.name])), [list.data]);
  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
      }),
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code') },
        cell: (c) => <span className="code">{c.getValue()}</span>,
      }),
      helper.accessor('parentId', {
        header: t('cols.parent'),
        meta: { label: t('cols.parent') },
        cell: (c) =>
          c.getValue() ? (byId.get(c.getValue()!) ?? '') : <span className="text-text-2">—</span>,
      }),
      helper.accessor('active', {
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) => <ActiveBadge active={c.getValue()} />,
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, byId],
  );
  return (
    <MasterPage<Department>
      id="departments"
      rows={list.data}
      loading={list.isLoading}
      onRetry={list.refetch}
      error={list.error}
      forbidden={forbidden(list.error)}
      canManage={can('core.department.manage')}
      searchPlaceholder={t('search')}
      columns={columns}
      fields={[
        { key: 'code', label: t('fields.code'), type: 'text', required: true, createOnly: true },
        { key: 'name', label: t('fields.name'), type: 'text', required: true },
      ]}
      initial={(row) => ({ code: row?.code ?? '', name: row?.name ?? '' })}
      save={async ({ id, values, active }) => {
        if (id) await update.mutateAsync({ id, name: values.name!.trim(), active });
        else await create.mutateAsync({ code: values.code!.trim(), name: values.name!.trim() });
        await utils.org.departments.invalidate();
      }}
    />
  );
}
