'use client';

import { useCan } from '../org/hooks';
import { SectionLinks, useNs } from '../records/shared';

export function AssetsNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useNs('assets.nav');
  const { can } = useCan();
  return (
    <SectionLinks
      inHeader={inHeader}
      label={t('section')}
      items={[
        { href: '/staff/assets', label: t('register'), exact: true },
        { href: '/staff/assets/handovers', label: t('handovers') },
        { href: '/staff/assets/kits', label: t('kits') },
        { href: '/staff/assets/reports', label: t('reports') },
        ...(can('assets.recovery.read')
          ? [{ href: '/staff/assets/clearance', label: t('clearance') }]
          : []),
      ]}
    />
  );
}
