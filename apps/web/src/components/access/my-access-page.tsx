'use client';

import {
  Badge,
  Card,
  CardHeader,
  DescriptionList,
  formatDate,
  Page,
  PageHeader,
  PageSkeleton,
  Timeline,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { when } from './hooks';

/**
 * Your own access: the roles you hold, who created your login and when it was first used, and every
 * change made to your access. If something here is not what you expect, tell an administrator.
 */
export function MyAccessPage() {
  const t = useTranslations('access.mine');
  const tk = useTranslations('access.kind');
  const tst = useTranslations('access.status');
  const query = trpc.access.mine.useQuery(undefined, { retry: false });
  if (query.isLoadingError) {
    return (
      <div className="p-6">
        <LoadError query={query} />
      </div>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={t('loading')} />;
  const me = query.data;
  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="flex flex-col gap-4">
        <Card>
          <p className="text-body" data-testid="login-origin">
            {me.createdBy
              ? t('createdBy', { name: me.createdBy, date: when(me.createdAt) })
              : t('createdUnknown')}{' '}
            {me.firstUsedAt ? t('firstUsed', { date: when(me.firstUsedAt) }) : t('neverUsed')}
          </p>
        </Card>
        <Card>
          <CardHeader title={t('rolesTitle')} />
          <ul className="flex flex-col gap-2">
            {me.roles.map((role) => (
              <li key={role.assignmentId} className="flex flex-wrap items-center gap-2">
                <span className="text-callout font-medium">{role.roleName}</span>
                <span className="text-caption text-text-2">
                  {role.scopeLabel ? t('scopeOf', { scope: role.scopeLabel }) : t('scopeAll')}
                  {' · '}
                  {t('since', { date: formatDate(role.effectiveFrom) })}
                </span>
                {role.sensitive && <Badge tone="warning">{t('sensitive')}</Badge>}
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <DescriptionList
            items={[
              { label: t('email'), value: me.email },
              { label: t('twoFactor'), value: me.twoFactor ? t('on') : t('off') },
            ]}
          />
        </Card>
        <Card>
          <CardHeader title={t('changesTitle')} />
          {me.changes.length === 0 ? (
            <p className="text-callout text-text-2">{t('noChanges')}</p>
          ) : (
            <Timeline
              items={me.changes.map((c) => ({
                id: c.id,
                title: c.about
                  ? t('appointedOther', { name: c.about })
                  : `${tk(c.kind as never)}${c.roleName ? ` · ${c.roleName}` : ''}`,
                time: when(c.createdAt),
                ...(c.proposedBy ? { actor: c.proposedBy } : {}),
                body: (
                  <span className="text-caption text-text-2">
                    {tst(c.status as never)}
                    {c.alone ? (
                      <span className="mt-1 block" data-testid="alone-words">
                        {t('aloneWords')}
                      </span>
                    ) : null}
                  </span>
                ),
              }))}
            />
          )}
        </Card>
      </div>
    </Page>
  );
}
