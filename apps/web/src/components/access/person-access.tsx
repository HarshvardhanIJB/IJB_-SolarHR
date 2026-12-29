'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DescriptionList,
  Dialog,
  DialogContent,
  Field,
  formatDate,
  Input,
  PageSkeleton,
  RecordPage,
  Select,
  TabPanel,
  Textarea,
  Timeline,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccessError, when, type AccessRecordData } from './hooks';
import { LinkDialog, type ShownLink } from './link-dialog';
import { LoginStateBadge } from './state-badge';

type Action =
  | 'disable'
  | 'enable'
  | 'end_sessions'
  | 'reset_two_factor'
  | 'change_phone'
  | 'change_email'
  | 'recover';

type Dialogs =
  | { kind: 'action'; action: Action }
  | { kind: 'remove'; assignmentId: string; roleName: string }
  | { kind: 'grant' }
  | { kind: 'first' }
  | null;

/**
 * One person's access as a Record: roles with their scope, changes waiting for a second user, the
 * sign-in (state, second factor, sessions) with what an administrator may do to it, and the history.
 * Nothing here sets a password or shows a secret; a change to a guarded login waits for a second user.
 */
export function PersonAccess({ userId }: { userId: string }) {
  const t = useTranslations('access.record');
  const ta = useTranslations('access.actions');
  const tk = useTranslations('access.kind');
  const tst = useTranslations('access.status');
  const errorText = useAccessError();
  const record = trpc.access.people.get.useQuery({ userId }, { retry: false });
  const utils = trpc.useUtils();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [links, setLinks] = useState<ShownLink[]>([]);
  const [error, setError] = useState<string | null>(null);

  const after = (result: { status: string }) => {
    setDialog(null);
    setError(null);
    toast({
      title: result.status === 'pending' ? t('waitingToast') : t('doneToast'),
      tone: 'positive',
    });
    void utils.access.invalidate();
  };
  const onError = (e: unknown) => setError(errorText(e));
  const act = trpc.access.account.act.useMutation({ onSuccess: after, onError });
  const grant = trpc.access.roles.grant.useMutation({ onSuccess: after, onError });
  const remove = trpc.access.roles.remove.useMutation({ onSuccess: after, onError });
  const first = trpc.access.roles.appointFirst.useMutation({
    onSuccess: () => after({ status: 'applied' }),
    onError,
  });
  const invite = trpc.access.logins.invite.useMutation({
    onSuccess: (issued) => {
      setLinks([
        {
          name: record.data?.name ?? '',
          link: issued.link,
          expiresAt: issued.expiresAt,
          sentTo: issued.sentTo,
          sendFailed: issued.sendFailed,
        },
      ]);
      void utils.access.invalidate();
    },
    onError,
  });
  const recoveryLink = trpc.access.account.recoveryLink.useMutation({
    onSuccess: (issued) => {
      setLinks([
        {
          name: record.data?.name ?? '',
          link: issued.link,
          expiresAt: issued.expiresAt,
          sentTo: issued.sentTo,
          sendFailed: issued.sendFailed,
        },
      ]);
      void utils.access.invalidate();
    },
    onError,
  });

  if (record.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={record} />
      </div>
    );
  }
  if (!record.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const r = record.data;
  const manage = r.canManageUsers && !r.own;
  const roles = r.canManageRoles && !r.own;

  const actions: { action: Action; show: boolean }[] = [
    { action: 'disable', show: r.state !== 'disabled' },
    { action: 'enable', show: r.state === 'disabled' },
    { action: 'end_sessions', show: r.sessions.length > 0 },
    { action: 'reset_two_factor', show: r.twoFactor },
    { action: 'change_phone', show: true },
    { action: 'change_email', show: true },
    { action: 'recover', show: r.hasPassword },
  ];

  const history = r.history.map((h) => ({
    id: h.id,
    title: (
      <span className="flex flex-wrap items-center gap-1.5">
        <span>
          {h.about ? t('appointedOther', { name: h.about }) : tk(h.kind as never)}
          {h.roleName && !h.about
            ? ` · ${h.roleName}${h.scopeLabel ? ` (${h.scopeLabel})` : ''}`
            : ''}
        </span>
        {h.kind === 'first_appointment' && (
          <Badge tone="warning" icon={false}>
            {t('aloneBadge')}
          </Badge>
        )}
      </span>
    ),
    time: when(h.createdAt),
    ...(h.proposedBy ? { actor: h.proposedBy } : {}),
    body: (
      <span className="text-caption text-text-2">
        {tst(h.status as never)}
        {h.decidedBy ? ` · ${t('approvedBy', { name: h.decidedBy })}` : ''}
        {h.alone ? (
          <span className="mt-1 block" data-testid="alone-words">
            {t('aloneWords')}
          </span>
        ) : null}
      </span>
    ),
    tone: (h.status === 'applied' ? 'positive' : h.status === 'pending' ? 'accent' : 'neutral') as
      'positive' | 'accent' | 'neutral',
  }));

  const waiting = r.history.find((h) => h.linkWaiting);

  return (
    <>
      <RecordPage
        header={{
          title: r.name,
          subtitle: r.email,
          back: { href: '/staff/settings/access', label: t('back') },
          meta: (
            <span className="flex flex-wrap gap-2">
              <LoginStateBadge state={r.state} />
              <Badge tone={r.twoFactor ? 'positive' : 'warning'}>
                {r.twoFactor ? t('twoFactorOn') : t('twoFactorOff')}
              </Badge>
              {r.guarded && <Badge tone="accent">{t('guarded')}</Badge>}
            </span>
          ),
        }}
        tabs={[
          { value: 'roles', label: t('tabRoles'), count: r.roles.length },
          { value: 'sign-in', label: t('tabSignIn') },
          { value: 'history', label: t('tabHistory') },
        ]}
        defaultTab="roles"
        notice={
          <div className="flex flex-col gap-3">
            {error && (
              <Banner tone="negative" title={t('failed')}>
                <span data-testid="access-error">{error}</span>
              </Banner>
            )}
            {r.own && (
              <Banner tone="info" title={t('ownTitle')}>
                {t('ownBody')}
              </Banner>
            )}
            {waiting && (
              <Banner tone="warning" title={t('linkWaitingTitle')}>
                <div className="flex flex-col gap-2">
                  <span>{t('linkWaitingBody')}</span>
                  <Button
                    variant="primary"
                    size="sm"
                    className="self-start"
                    loading={recoveryLink.isPending}
                    onClick={() => recoveryLink.mutate({ changeId: waiting.id })}
                  >
                    {t('showLink')}
                  </Button>
                </div>
              </Banner>
            )}
            {r.pending.length > 0 && (
              <Banner tone="info" title={t('pendingTitle', { count: r.pending.length })}>
                <ul className="flex flex-col gap-1">
                  {r.pending.map((p) => (
                    <li key={p.id}>
                      <Link
                        className="text-accent-ink underline-offset-4 hover:underline"
                        href={`/staff/settings/access/changes/${p.id}`}
                      >
                        {tk(p.kind as never)}
                        {p.roleName ? ` · ${p.roleName}` : ''}
                      </Link>
                      {` · ${t('proposedBy', { name: p.proposedBy ?? '' })}`}
                    </li>
                  ))}
                </ul>
              </Banner>
            )}
            {(manage || roles) && !r.secondUserAvailable && (
              <Banner tone="warning" title={t('noSecondTitle')}>
                <span data-testid="no-second-user">{t('noSecondBody', { name: r.name })}</span>
              </Banner>
            )}
          </div>
        }
        aside={
          <Card>
            <CardHeader title={t('historyTitle')} />
            {history.length > 0 ? (
              <Timeline items={history} />
            ) : (
              <p className="text-callout text-text-2">{t('noHistory')}</p>
            )}
          </Card>
        }
      >
        <TabPanel value="roles">
          <div className="flex flex-col gap-4">
            {r.firstAppointment.available && r.state === 'active' && (
              <Card>
                <CardHeader title={t('firstTitle')} subtitle={t('firstBody', { name: r.name })} />
                <Button
                  variant="primary"
                  size="sm"
                  data-testid="appoint-first"
                  onClick={() => setDialog({ kind: 'first' })}
                >
                  {t('firstAction')}
                </Button>
              </Card>
            )}
            <Card padding="none">
              <ul className="divide-y divide-border">
                {r.roles.map((role) => (
                  <li
                    key={role.assignmentId}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                    data-testid="role-held"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="text-callout font-medium">{role.roleName}</span>
                      <span className="text-caption text-text-2">
                        {role.scopeLabel ? t('scopeOf', { scope: role.scopeLabel }) : t('scopeAll')}
                        {' · '}
                        {t('since', { date: formatDate(role.effectiveFrom) })}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {role.sensitive && <Badge tone="warning">{t('sensitive')}</Badge>}
                      {roles && (
                        <Button
                          size="sm"
                          variant="destructive"
                          onClick={() =>
                            setDialog({
                              kind: 'remove',
                              assignmentId: role.assignmentId,
                              roleName: role.roleName,
                            })
                          }
                        >
                          {t('takeAway')}
                        </Button>
                      )}
                    </span>
                  </li>
                ))}
                {r.roles.length === 0 && (
                  <li className="px-4 py-3 text-callout text-text-2">{t('noRoles')}</li>
                )}
              </ul>
            </Card>
            {roles && r.state !== 'disabled' && (
              <Button
                variant="secondary"
                className="self-start"
                data-testid="give-role"
                onClick={() => setDialog({ kind: 'grant' })}
              >
                {t('giveRole')}
              </Button>
            )}
          </div>
        </TabPanel>
        <TabPanel value="sign-in">
          <div className="flex flex-col gap-4">
            <Card>
              <DescriptionList
                columns={2}
                items={[
                  { label: t('email'), value: r.email },
                  {
                    label: t('phone'),
                    value: r.phone
                      ? `${r.phone} · ${r.phoneVerified ? t('verified') : t('unverified')}`
                      : t('none'),
                  },
                  {
                    label: t('password'),
                    value: r.hasPassword ? t('passwordSet') : t('passwordNotSet'),
                  },
                  {
                    label: t('lastSignIn'),
                    value: r.lastSignInAt ? when(r.lastSignInAt) : t('never'),
                  },
                  {
                    label: t('createdBy'),
                    value: r.createdBy
                      ? t('createdByOn', { name: r.createdBy, date: when(r.createdAt) })
                      : '—',
                  },
                  {
                    label: t('firstUsed'),
                    value: r.firstUsedAt ? when(r.firstUsedAt) : t('never'),
                  },
                  ...(r.invitationExpiresAt
                    ? [{ label: t('invitationOpen'), value: when(r.invitationExpiresAt) }]
                    : []),
                ]}
              />
            </Card>
            {manage && (
              <Card>
                <CardHeader
                  title={t('actionsTitle')}
                  subtitle={r.guarded ? t('guardedBody') : undefined}
                />
                <div className="flex flex-wrap gap-2">
                  {!r.hasPassword && r.state !== 'disabled' && (
                    <Button
                      size="sm"
                      variant="primary"
                      loading={invite.isPending}
                      data-testid="new-invitation"
                      onClick={() => invite.mutate({ userId })}
                    >
                      {r.invitationExpiresAt ? ta('reinvite') : ta('invite')}
                    </Button>
                  )}
                  {actions
                    .filter((a) => a.show)
                    .map((a) => (
                      <Button
                        key={a.action}
                        size="sm"
                        variant={
                          a.action === 'disable' || a.action === 'recover'
                            ? 'destructive'
                            : 'secondary'
                        }
                        data-testid={`action-${a.action}`}
                        onClick={() => setDialog({ kind: 'action', action: a.action })}
                      >
                        {ta(a.action)}
                      </Button>
                    ))}
                </div>
              </Card>
            )}
            <Card>
              <CardHeader title={t('sessionsTitle', { count: r.sessions.length })} />
              {r.sessions.length === 0 ? (
                <p className="text-callout text-text-2">{t('noSessions')}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {r.sessions.map((s) => (
                    <li key={s.id} className="flex flex-col">
                      <span className="text-callout">{s.userAgent ?? t('unknownDevice')}</span>
                      <span className="text-caption text-text-2">
                        {t('sessionLine', { since: when(s.createdAt), until: when(s.expiresAt) })}
                        {s.ipAddress ? ` · ${s.ipAddress}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </TabPanel>
        <TabPanel value="history">
          {history.length > 0 ? (
            <Timeline items={history} />
          ) : (
            <p className="text-callout text-text-2">{t('noHistory')}</p>
          )}
        </TabPanel>
      </RecordPage>

      {dialog?.kind === 'action' && (
        <ActionDialog
          record={r}
          action={dialog.action}
          pending={act.isPending}
          onClose={() => setDialog(null)}
          onSubmit={(value, reason) =>
            act.mutate({
              userId,
              action: dialog.action,
              value: value || null,
              reason: reason || null,
            })
          }
        />
      )}
      {dialog?.kind === 'remove' && (
        <ReasonDialog
          title={t('removeTitle', { role: dialog.roleName, name: r.name })}
          description={t('needsSecond')}
          confirm={t('removeConfirm')}
          destructive
          pending={remove.isPending}
          onClose={() => setDialog(null)}
          onSubmit={(reason) =>
            remove.mutate({ userId, assignmentId: dialog.assignmentId, reason: reason || null })
          }
        />
      )}
      {dialog?.kind === 'grant' && (
        <GrantDialog
          name={r.name}
          enrolled={r.hasPassword && r.twoFactor}
          pending={grant.isPending}
          onClose={() => setDialog(null)}
          onSubmit={(input) => grant.mutate({ userId, ...input })}
        />
      )}
      {dialog?.kind === 'first' && (
        <ReasonDialog
          title={t('firstTitle')}
          description={t('firstConfirmBody', { name: r.name })}
          confirm={t('firstAction')}
          pending={first.isPending}
          withReason={false}
          onClose={() => setDialog(null)}
          onSubmit={() => first.mutate({ userId })}
        />
      )}
      <LinkDialog links={links} onClose={() => setLinks([])} />
    </>
  );
}

function ReasonDialog({
  title,
  description,
  confirm,
  destructive,
  pending,
  withReason = true,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  description: string;
  confirm: string;
  destructive?: boolean;
  pending: boolean;
  withReason?: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => void;
  children?: ReactNode;
}) {
  const t = useTranslations('access.record');
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={title}
        description={description}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              variant={destructive ? 'destructive' : 'primary'}
              loading={pending}
              data-testid="dialog-confirm"
              onClick={() => onSubmit(reason.trim())}
            >
              {confirm}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {children}
          {withReason && (
            <Field label={t('reason')} optionalLabel={t('optional')}>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
            </Field>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ActionDialog({
  record,
  action,
  pending,
  onClose,
  onSubmit,
}: {
  record: AccessRecordData;
  action: Action;
  pending: boolean;
  onClose: () => void;
  onSubmit: (value: string, reason: string) => void;
}) {
  const t = useTranslations('access.record');
  const ta = useTranslations('access.actions');
  const [value, setValue] = useState('');
  const needsValue = action === 'change_phone' || action === 'change_email';
  const second = action === 'recover' || record.guarded;
  return (
    <ReasonDialog
      title={ta(`${action}Title` as 'disableTitle', { name: record.name })}
      description={`${ta(`${action}Body` as 'disableBody')} ${second ? t('needsSecond') : t('atOnce')}`}
      confirm={second ? t('propose') : ta(action)}
      destructive={action === 'disable' || action === 'recover'}
      pending={pending}
      onClose={onClose}
      onSubmit={(reason) => onSubmit(value.trim(), reason)}
    >
      {needsValue && (
        <Field label={action === 'change_phone' ? t('newPhone') : t('newEmail')} required>
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            type={action === 'change_phone' ? 'tel' : 'email'}
            inputMode={action === 'change_phone' ? 'tel' : 'email'}
            placeholder={action === 'change_phone' ? t('phonePlaceholder') : ''}
            autoComplete="off"
            spellCheck={false}
            autoFocus
            data-testid="action-value"
          />
        </Field>
      )}
    </ReasonDialog>
  );
}

function GrantDialog({
  name,
  enrolled,
  pending,
  onClose,
  onSubmit,
}: {
  name: string;
  enrolled: boolean;
  pending: boolean;
  onClose: () => void;
  onSubmit: (input: {
    roleKey: string;
    scope:
      | { scopeType: 'all' }
      | { scopeType: 'entity'; scopeRef: string }
      | { scopeType: 'department'; scopeRef: string };
    reason: string | null;
  }) => void;
}) {
  const t = useTranslations('access.record');
  const rolesQuery = trpc.access.roles.list.useQuery(undefined, { retry: false });
  const entities = trpc.org.entities.list.useQuery(undefined, { retry: false });
  const departments = trpc.org.departments.list.useQuery(undefined, { retry: false });
  const [roleKey, setRoleKey] = useState('');
  const [scopeType, setScopeType] = useState<'all' | 'entity' | 'department'>('all');
  const [scopeRef, setScopeRef] = useState('');
  const choosable = (rolesQuery.data ?? []).filter((role) => role.key !== 'candidate');
  const refs =
    scopeType === 'entity'
      ? (entities.data ?? []).map((e) => ({ value: e.id, label: `${e.code} · ${e.legalName}` }))
      : (departments.data ?? []).map((d) => ({ value: d.id, label: d.name }));
  const ready = roleKey !== '' && (scopeType === 'all' || scopeRef !== '');
  return (
    <ReasonDialog
      title={t('grantTitle', { name })}
      description={`${t('needsSecond')} ${enrolled ? '' : t('notEnrolledHint')}`}
      confirm={t('propose')}
      pending={pending}
      onClose={onClose}
      onSubmit={(reason) => {
        if (!ready) return;
        onSubmit({
          roleKey,
          scope:
            scopeType === 'all'
              ? { scopeType: 'all' }
              : scopeType === 'entity'
                ? { scopeType: 'entity', scopeRef }
                : { scopeType: 'department', scopeRef },
          reason: reason || null,
        });
      }}
    >
      <Field label={t('role')} required>
        <Select
          aria-label={t('role')}
          value={roleKey}
          onValueChange={setRoleKey}
          placeholder={t('chooseRole')}
          options={choosable.map((role) => ({
            value: role.key,
            label: role.name,
            meta: role.sensitive ? t('sensitive') : undefined,
          }))}
        />
      </Field>
      <Field label={t('scope')} required>
        <Select
          aria-label={t('scope')}
          value={scopeType}
          onValueChange={(v) => {
            setScopeType(v as 'all' | 'entity' | 'department');
            setScopeRef('');
          }}
          options={[
            { value: 'all', label: t('scopeAll') },
            { value: 'entity', label: t('scopeEntity') },
            { value: 'department', label: t('scopeDepartment') },
          ]}
        />
      </Field>
      {scopeType !== 'all' && (
        <Field label={scopeType === 'entity' ? t('scopeEntity') : t('scopeDepartment')} required>
          <Select
            aria-label={scopeType === 'entity' ? t('scopeEntity') : t('scopeDepartment')}
            value={scopeRef}
            onValueChange={setScopeRef}
            placeholder={t('choose')}
            options={refs}
          />
        </Field>
      )}
    </ReasonDialog>
  );
}
