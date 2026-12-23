'use client';

import {
  Badge,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  EmptyState,
  PageSkeleton,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import type { RouterOutputs } from './hooks';

type RoleRow = RouterOutputs['access']['roles']['list'][number];
const col = createDataTableColumns<RoleRow>();

/**
 * Settings › Roles: what each role may do, read-only. A sensitive role (it can manage users, roles,
 * organisation settings or approval workflows, or reveal a masked value) is marked: a change to the
 * login of someone who holds one needs a second user. Editing a role's permissions is not here.
 */
export function RolesPage() {
  const t = useTranslations('access.roles');
  const query = trpc.access.roles.list.useQuery(undefined, { retry: false });

  const permissionText = useCallback(
    (p: RoleRow['permissions'][number]) => {
      const base = p.key === '*' ? t('everything') : (p.description ?? p.key);
      return p.scopeLimit ? `${base} (${t(`limit.${p.scopeLimit}` as never)})` : base;
    },
    [t],
  );

  const columns = useMemo(
    () =>
      [
        col.accessor('name', {
          id: 'name',
          header: t('role'),
          meta: { label: t('role'), primary: true },
          cell: (info) => (
            <span
              className="flex flex-col gap-1"
              data-testid="role-row"
              data-key={info.row.original.key}
            >
              <span className="text-callout font-medium">{info.getValue()}</span>
              {info.row.original.sensitive && (
                <Badge tone="warning" className="self-start">
                  {t('sensitive')}
                </Badge>
              )}
            </span>
          ),
        }),
        col.accessor('holders', {
          id: 'holders',
          header: t('holders'),
          meta: { label: t('holders'), align: 'right' },
          cell: (info) => <span className="num">{info.getValue()}</span>,
        }),
        col.accessor((r) => r.permissions.map(permissionText).join('; '), {
          id: 'permissions',
          header: t('mayDo'),
          meta: { label: t('mayDo') },
          cell: (info) => (
            <ul className="flex flex-col gap-0.5 text-callout">
              {info.row.original.permissions.map((p) => (
                <li key={p.key} className={p.sensitive ? 'text-warning-ink' : undefined}>
                  {permissionText(p)}
                </li>
              ))}
            </ul>
          ),
        }),
      ] as DataTableColumn<RoleRow>[],
    [t, permissionText],
  );

  if (query.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={query} />
      </div>
    );
  }
  if (!query.data) return <PageSkeleton kind="collection" label={t('loading')} />;

  return (
    <CollectionPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      table={
        <DataTable<RoleRow>
          data={query.data}
          columns={columns}
          getRowId={(r) => r.key}
          label={t('title')}
          selectable={false}
          searchPlaceholder={t('search')}
          empty={<EmptyState illustration="people" title={t('empty')} />}
          renderMobileRow={(r) => (
            <div className="flex flex-col gap-1.5 py-1" data-testid="role-row" data-key={r.key}>
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-callout font-medium">{r.name}</span>
                <span className="text-caption text-text-2">
                  {t('holdersShort', { count: r.holders })}
                </span>
              </div>
              {r.sensitive && (
                <Badge tone="warning" className="self-start">
                  {t('sensitive')}
                </Badge>
              )}
              <span className="text-caption text-text-2">
                {r.permissions.map(permissionText).join('; ')}
              </span>
            </div>
          )}
        />
      }
    />
  );
}
