'use client';

import { Card, EmptyState, Banner, cn } from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { STATE_CODES } from '../rules/scope';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';

/** State and union territory names come from the messages (`company.states`), one per code. */
export function useStateOptions() {
  const t = useTranslations('company.states');
  return STATE_CODES.map((code) => ({
    value: code,
    label: t.has(code as never) ? `${t(code as never)} (${code})` : code,
  }));
}

export function useStateLabel() {
  const t = useTranslations('company.states');
  return (code: string) => (t.has(code as never) ? `${t(code as never)} (${code})` : code);
}

/**
 * Words for an error from the server: `errors.<group>.<name>` is looked up under `company.errors`.
 * A refused close names what is in the way and how many: `errors.company.closeBlocked:seats=3`,
 * `errors.company.closeBefore:2026-03-01`.
 */
export function useCompanyErrorText() {
  const t = useTranslations('company.errors');
  const parts = useTranslations('company.errors.parts');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const [code, detail] = message.split(':') as [string, string | undefined];
      const key = code.replace(/^errors\./, '');
      if (key === 'company.closeBlocked' && detail) {
        const list = detail
          .split(';')
          .map((part) => part.split('='))
          .filter(([kind]) => kind && parts.has(kind as never))
          .map(([kind, count]) => partText(parts, kind!, Number(count)))
          .join(', ');
        return t('company.closeBlocked', { list });
      }
      if (key === 'company.closeBefore' && detail)
        return t('company.closeBefore', { date: detail });
      if (key && key !== code && t.has(key as never)) return t(key as never);
      return t('generic');
    },
    [t, parts],
  );
}

/** A part of a refused close ("3 open seats") from the messages, with its count. */
function partText(parts: unknown, kind: string, count: number): string {
  return (parts as (key: string, values: { count: number }) => string)(kind, { count });
}

export function forbidden(error: unknown): boolean {
  return (error as { data?: { code?: string } } | null)?.data?.code === 'FORBIDDEN';
}

const items = [
  { id: 'entities', href: '/staff/settings/company', exact: false, needs: 'core.entity.manage' },
  {
    id: 'locations',
    href: '/staff/settings/locations',
    exact: true,
    needs: 'core.location.manage',
  },
  {
    id: 'documentTypes',
    href: '/staff/settings/document-types',
    exact: true,
    needs: 'documents.type.manage',
  },
  {
    id: 'limits',
    href: '/staff/settings/approval-limits',
    exact: true,
    needs: 'approvals.workflow.manage',
  },
  { id: 'overtime', href: '/staff/settings/overtime', exact: true, needs: 'core.entity.manage' },
  {
    id: 'messages',
    href: '/staff/settings/messages',
    exact: true,
    needs: 'notifications.template.manage',
  },
] as const;

/** Links between the company set-up screens, only those the person may open (one row; scrolls on phones). */
export function CompanySectionNav() {
  const t = useTranslations('company.nav');
  const pathname = usePathname();
  const { can } = useCan();
  return (
    <nav
      aria-label={t('section')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items
        .filter((item) => can(item.needs))
        .map((item) => {
          const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
          return (
            <Link
              key={item.id}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'inline-flex h-8 shrink-0 items-center rounded-control px-3 text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
                active ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover',
              )}
            >
              {t(item.id)}
            </Link>
          );
        })}
    </nav>
  );
}

export function NoAccess() {
  const t = useTranslations('company.common');
  return (
    <Card>
      <EmptyState illustration="inbox" title={t('noAccessTitle')} description={t('noAccessBody')} />
    </Card>
  );
}

/** Shown after a change was proposed: nothing has changed yet. */
export function SentBanner({ onDismiss }: { onDismiss: () => void }) {
  const t = useTranslations('company.common');
  return (
    <Banner tone="positive" title={t('sentTitle')} onDismiss={onDismiss}>
      {t('sentBody')}
    </Banner>
  );
}

/**
 * Said at the top of the set-up screens when nobody but the signed-in person could approve a
 * proposal: it would wait without anyone to decide it.
 */
export function NoApproverNotice() {
  const t = useTranslations('company.common');
  const approvers = trpc.company.approvers.useQuery(undefined, { retry: false });
  if (!approvers.data || approvers.data.otherApprovers > 0) return null;
  return (
    <Banner tone="warning" title={t('noApproverTitle')} className="mb-4">
      {t('noApproverBody')}
    </Banner>
  );
}

/** What is in the way of closing something on the chosen day, and how many; nothing when clear. */
export function CloseBlockersNote({
  check,
  closedOn,
}: {
  check: { blocking: { kind: string; count: number }[]; notBefore: string | null } | undefined;
  closedOn: string;
}) {
  const t = useTranslations('company.errors');
  const parts = useTranslations('company.errors.parts');
  if (!check) return null;
  const list = check.blocking
    .filter((b) => parts.has(b.kind as never))
    .map((b) => partText(parts, b.kind, b.count))
    .join(', ');
  if (list) {
    return <Banner tone="warning" title={t('company.closeBlocked', { list })} className="mt-3" />;
  }
  if (check.notBefore && closedOn < check.notBefore) {
    return (
      <Banner
        tone="warning"
        title={t('company.closeBefore', { date: check.notBefore })}
        className="mt-3"
      />
    );
  }
  return null;
}

/** True when the check says the close cannot be proposed for that day. */
export function closeIsBlocked(
  check: { blocking: { kind: string; count: number }[]; notBefore: string | null } | undefined,
  closedOn: string,
): boolean {
  return Boolean(
    check && (check.blocking.length > 0 || (check.notBefore && closedOn < check.notBefore)),
  );
}
