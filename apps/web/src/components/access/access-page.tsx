'use client';

import {
  Badge,
  Banner,
  Button,
  Dialog,
  DialogContent,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  EmptyState,
  PageSkeleton,
  SegmentedControl,
  type DataTableColumn,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccessError, when, type AccessRow, type RouterOutputs } from './hooks';
import { LinkDialog, type ShownLink } from './link-dialog';
import { LoginStateBadge } from './state-badge';
import { useUrlParam } from '../org/url-params';
import { RowLink } from '../org/row-link';

type WithoutLogin = RouterOutputs['access']['people']['withoutLogin'][number];
type Created = RouterOutputs['access']['logins']['create'][number];

const col = createDataTableColumns<AccessRow>();
const pcol = createDataTableColumns<WithoutLogin>();

/**
 * Settings › Access: everyone with a staff login (roles, state, second factor, last sign-in), and the
 * current people with no login yet, from whom logins are made in bulk with one-time invitations.
 */
export function AccessPage() {
  const t = useTranslations('access.list');
  const ts = useTranslations('access.skip');
  const errorText = useAccessError();
  const router = useRouter();
  const [view, setView] = useUrlParam<'logins' | 'people'>('view', 'logins', ['logins', 'people']);
  const [links, setLinks] = useState<ShownLink[]>([]);
  const [skipped, setSkipped] = useState<{ name: string; reason: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  // One person, opened from the list: the way to make a login on a phone (no row selection there).
  const [one, setOne] = useState<WithoutLogin | null>(null);
  const logins = trpc.access.people.list.useQuery(undefined, { retry: false });
  const me = trpc.me.get.useQuery(undefined, { retry: false });
  const canCreate = (me.data?.grants ?? []).some(
    (g) =>
      g.scopeType === 'all' &&
      ['*', 'core.*', 'core.user.*', 'core.user.manage'].includes(g.permission),
  );
  const people = trpc.access.people.withoutLogin.useQuery(undefined, {
    retry: false,
    enabled: canCreate,
  });
  const utils = trpc.useUtils();
  const create = trpc.access.logins.create.useMutation({
    onSuccess: (results: Created[]) => {
      const names = new Map((people.data ?? []).map((p) => [p.personId, p.fullName]));
      setLinks(
        results.flatMap((r) =>
          r.status === 'created' && r.invitation
            ? [
                {
                  name: names.get(r.personId) ?? '',
                  link: r.invitation.link,
                  expiresAt: r.invitation.expiresAt,
                  sentTo: r.invitation.sentTo,
                  sendFailed: r.invitation.sendFailed,
                },
              ]
            : [],
        ),
      );
      setSkipped(
        results.flatMap((r) =>
          r.status === 'skipped'
            ? [{ name: names.get(r.personId) ?? '', reason: ts(r.reason as never) }]
            : [],
        ),
      );
      void utils.access.invalidate();
    },
    onError: (e) => setError(errorText(e)),
  });

  const columns = useMemo(
    () =>
      [
        col.accessor('name', {
          id: 'name',
          header: t('name'),
          meta: { label: t('name'), primary: true },
          cell: (info) => (
            <span
              className="flex flex-col"
              data-testid="access-row"
              data-id={info.row.original.userId}
            >
              <RowLink
                href={`/staff/settings/access/${info.row.original.userId}`}
                className="text-callout"
              >
                {info.getValue()}
              </RowLink>
              <span className="text-caption text-text-2">{info.row.original.email}</span>
            </span>
          ),
        }),
        col.accessor((r) => r.roles.map((role) => role.roleName).join(', '), {
          id: 'roles',
          header: t('roles'),
          meta: { label: t('roles') },
          cell: (info) => (
            <span className="flex flex-wrap gap-1">
              {info.row.original.roles.map((role) => (
                <Badge key={`${role.roleKey}-${role.scopeLabel ?? 'all'}`} icon={false}>
                  {role.scopeLabel ? `${role.roleName} · ${role.scopeLabel}` : role.roleName}
                </Badge>
              ))}
            </span>
          ),
        }),
        col.accessor('state', {
          id: 'state',
          header: t('state'),
          meta: { label: t('state') },
          cell: (info) => <LoginStateBadge state={info.getValue()} />,
        }),
        col.accessor((r) => (r.twoFactor ? 'on' : 'off'), {
          id: 'twoFactor',
          header: t('twoFactor'),
          meta: { label: t('twoFactor') },
          cell: (info) => (
            <Badge tone={info.row.original.twoFactor ? 'positive' : 'warning'}>
              {info.row.original.twoFactor ? t('on') : t('off')}
            </Badge>
          ),
        }),
        col.accessor((r) => (r.lastSignInAt ? String(r.lastSignInAt) : ''), {
          id: 'lastSignIn',
          header: t('lastSignIn'),
          meta: { label: t('lastSignIn') },
          cell: (info) => (
            <span className="text-callout">
              {info.row.original.lastSignInAt ? when(info.row.original.lastSignInAt) : t('never')}
            </span>
          ),
        }),
        col.accessor('pending', {
          id: 'pending',
          header: t('pending'),
          meta: { label: t('pending'), align: 'right' },
          cell: (info) =>
            info.getValue() > 0 ? (
              <Badge tone="accent">{t('pendingCount', { count: info.getValue() })}</Badge>
            ) : null,
        }),
      ] as DataTableColumn<AccessRow>[],
    [t],
  );

  const peopleColumns = useMemo(
    () =>
      [
        pcol.accessor('fullName', {
          id: 'name',
          header: t('name'),
          meta: { label: t('name'), primary: true },
          cell: (info) => (
            <span data-testid="person-without-login" data-id={info.row.original.personId}>
              {info.getValue()}
            </span>
          ),
        }),
        pcol.accessor((r) => r.workEmail ?? '', {
          id: 'email',
          header: t('workEmail'),
          meta: { label: t('workEmail') },
          cell: (info) =>
            info.row.original.canCreate ? (
              <span className="text-callout">{info.getValue()}</span>
            ) : (
              <Badge tone="warning">{t('noWorkEmail')}</Badge>
            ),
        }),
      ] as DataTableColumn<WithoutLogin>[],
    [t],
  );

  if (logins.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={logins} />
      </div>
    );
  }
  if (!logins.data) return <PageSkeleton kind="collection" label={t('loading')} />;

  const toggle = canCreate ? (
    <SegmentedControl
      aria-label={t('view')}
      size="sm"
      value={view}
      onValueChange={setView}
      options={[
        { value: 'logins', label: t('withLogin') },
        { value: 'people', label: t('withoutLogin') },
      ]}
    />
  ) : undefined;

  const above = (
    <div className="flex flex-col gap-3">
      {error && (
        <Banner tone="negative" title={t('failed')}>
          {error}
        </Banner>
      )}
      {skipped.length > 0 && (
        <Banner tone="warning" title={t('skippedTitle', { count: skipped.length })}>
          <ul className="flex flex-col gap-1" data-testid="skipped">
            {skipped.map((s) => (
              <li key={s.name}>{`${s.name}: ${s.reason}`}</li>
            ))}
          </ul>
        </Banner>
      )}
    </div>
  );

  return (
    <>
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle'), actions: toggle }}
        above={above}
        table={
          view === 'logins' ? (
            <DataTable<AccessRow>
              data={logins.data}
              columns={columns}
              getRowId={(r) => r.userId}
              label={t('title')}
              selectable={false}
              searchPlaceholder={t('search')}
              rowHref={(r) => `/staff/settings/access/${r.userId}`}
              onRowOpen={(r) => router.push(`/staff/settings/access/${r.userId}`)}
              empty={<EmptyState illustration="people" title={t('emptyTitle')} />}
              renderMobileRow={(r) => (
                <div
                  className="flex flex-col gap-1.5 py-1"
                  data-testid="access-row"
                  data-id={r.userId}
                >
                  <div className="flex items-start justify-between gap-3">
                    <span className="min-w-0 text-callout">{r.name}</span>
                    <LoginStateBadge state={r.state} />
                  </div>
                  <span className="text-caption text-text-2">
                    {r.roles.map((role) => role.roleName).join(', ') || t('noRoles')}
                    {' · '}
                    {r.twoFactor ? t('twoFactorOn') : t('twoFactorOff')}
                  </span>
                </div>
              )}
            />
          ) : (
            <DataTable<WithoutLogin>
              data={people.data ?? []}
              loading={people.isLoading}
              columns={peopleColumns}
              getRowId={(r) => r.personId}
              label={t('withoutLogin')}
              selectable
              onRowOpen={(r) => setOne(r)}
              searchPlaceholder={t('search')}
              bulkActions={(ids, clear) => (
                <Button
                  variant="primary"
                  size="sm"
                  loading={create.isPending}
                  data-testid="create-logins"
                  onClick={() => {
                    setError(null);
                    setSkipped([]);
                    create.mutate({ personIds: ids, invite: true }, { onSuccess: () => clear() });
                  }}
                >
                  {t('createLogins', { count: ids.length })}
                </Button>
              )}
              empty={
                <EmptyState
                  illustration="done"
                  title={t('everyoneHasLogin')}
                  description={t('everyoneHasLoginBody')}
                />
              }
              renderMobileRow={(r) => (
                <div
                  className="flex flex-col gap-1 py-1"
                  data-testid="person-without-login"
                  data-id={r.personId}
                >
                  <span className="text-callout">{r.fullName}</span>
                  <span className="text-caption text-text-2">
                    {r.canCreate ? r.workEmail : t('noWorkEmail')}
                  </span>
                </div>
              )}
            />
          )
        }
      />
      {one && (
        <Dialog open onOpenChange={(open) => !open && setOne(null)}>
          <DialogContent
            title={t('createOneTitle', { name: one.fullName })}
            description={one.canCreate ? t('createOneBody') : t('noWorkEmailBody')}
            footer={
              <>
                <Button variant="ghost" onClick={() => setOne(null)}>
                  {t('cancel')}
                </Button>
                {one.canCreate && (
                  <Button
                    variant="primary"
                    loading={create.isPending}
                    data-testid="create-one-login"
                    onClick={() => {
                      setError(null);
                      setSkipped([]);
                      create.mutate(
                        { personIds: [one.personId], invite: true },
                        { onSettled: () => setOne(null) },
                      );
                    }}
                  >
                    {t('createOne')}
                  </Button>
                )}
              </>
            }
          />
        </Dialog>
      )}
      <LinkDialog links={links} onClose={() => setLinks([])} />
    </>
  );
}
