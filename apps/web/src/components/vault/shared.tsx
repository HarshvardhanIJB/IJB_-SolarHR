'use client';

import { Badge, formatDate, toast } from '@solarhr/ui';
import type { CheckState } from '@solarhr/module-vault/client';
import { useCallback } from 'react';
import type { RouterOutputs } from '../org/hooks';
import { SectionLinks, useNs } from '../records/shared';

export type PersonFile = RouterOutputs['vault']['file'];
export type FileItem = PersonFile['groups'][number]['items'][number];
export type Overview = RouterOutputs['vault']['overview'];
export type Hold = RouterOutputs['vault']['holds']['list'][number];
export type ExportView = RouterOutputs['vault']['exports']['list'][number];

/** A moment, as a calendar day where the reader is. */
export const onDay = (value: Date | string) => formatDate(new Date(value), 'en-IN');

export const personHref = (personId: string) => `/staff/vault/people/${personId}`;

/** Turns an API error (a translation key from the server) into words. */
export function useVaultError() {
  const t = useNs('vault.errors');
  return useCallback(
    (error: unknown): string => {
      const message = error instanceof Error ? error.message : '';
      const [, module, code] = /^errors\.(\w+)\.(\w+)$/.exec(message) ?? [];
      if (module && code && t.has(`${module}_${code}`)) return t(`${module}_${code}`);
      return t('generic');
    },
    [t],
  );
}

export function useVaultFail() {
  const text = useVaultError();
  return useCallback((error: unknown) => toast({ title: text(error), tone: 'negative' }), [text]);
}

export function VaultLinks({
  can,
  inHeader = false,
}: {
  can: (permission: string) => boolean;
  inHeader?: boolean;
}) {
  const t = useNs('vault.nav');
  const items = [
    ...(can('vault.file.read')
      ? [{ href: '/staff/vault', label: t('overview'), exact: true }]
      : []),
    ...(can('vault.hold.place') || can('vault.hold.release')
      ? [{ href: '/staff/vault/holds', label: t('holds') }]
      : []),
    ...(can('vault.export.request') || can('vault.export.approve')
      ? [{ href: '/staff/vault/exports', label: t('exports') }]
      : []),
    ...(can('vault.file.read') || can('vault.policy.manage')
      ? [{ href: '/staff/vault/settings', label: t('settings') }]
      : []),
  ];
  return <SectionLinks label={t('label')} items={items} inHeader={inHeader} />;
}

const tones = {
  present: 'positive',
  missing: 'negative',
  unsigned: 'warning',
  expired: 'negative',
  awaiting_verification: 'accent',
  not_visible: 'neutral',
} as const satisfies Record<CheckState, string>;

export function StateBadge({ state }: { state: CheckState }) {
  const t = useNs('vault.states');
  return <Badge tone={tones[state]}>{t(state)}</Badge>;
}
