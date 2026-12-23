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

/** State and union territory names for the codes the rule packs use (professional tax, welfare fund). */
export const STATE_NAMES: Record<string, string> = {
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CG: 'Chhattisgarh',
  DL: 'Delhi',
  GA: 'Goa',
  GJ: 'Gujarat',
  HR: 'Haryana',
  HP: 'Himachal Pradesh',
  JH: 'Jharkhand',
  JK: 'Jammu and Kashmir',
  KA: 'Karnataka',
  KL: 'Kerala',
  MP: 'Madhya Pradesh',
  MH: 'Maharashtra',
  MN: 'Manipur',
  ML: 'Meghalaya',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  PB: 'Punjab',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TS: 'Telangana',
  TR: 'Tripura',
  UP: 'Uttar Pradesh',
  UK: 'Uttarakhand',
  WB: 'West Bengal',
};

export const stateOptions = STATE_CODES.map((code) => ({
  value: code,
  label: `${STATE_NAMES[code] ?? code} (${code})`,
}));

export const stateLabel = (code: string) =>
  STATE_NAMES[code] ? `${STATE_NAMES[code]} (${code})` : code;

/** Words for an error from the server: `errors.<group>.<name>` is looked up under `company.errors`. */
export function useCompanyErrorText() {
  const t = useTranslations('company.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof TRPCClientError ? String(error.message) : '';
      const key = message.replace(/^errors\./, '');
      if (key && key !== message && t.has(key as never)) return t(key as never);
      return t('generic');
    },
    [t],
  );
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
