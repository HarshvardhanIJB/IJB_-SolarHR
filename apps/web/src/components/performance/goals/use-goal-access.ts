'use client';

import { useMemo } from 'react';
import { trpc } from '../../../trpc/client';

/**
 * What the signed-in user holds for goals. The server applies permission and scope again on every
 * call; this only decides which controls to offer. "Wider" means a scope beyond the person's own.
 */
export function useGoalAccess() {
  const me = trpc.me.get.useQuery(undefined, { staleTime: 60_000 });
  return useMemo(() => {
    const grants = me.data?.grants ?? [];
    const matches = (granted: string, permission: string) =>
      granted === '*' ||
      granted === permission ||
      (granted.endsWith('.*') && permission.startsWith(granted.slice(0, -1)));
    const has = (permission: string) => grants.some((g) => matches(g.permission, permission));
    const wider = (permission: string) =>
      grants.some((g) => matches(g.permission, permission) && g.scopeType !== 'self');
    return {
      ready: me.isSuccess,
      userId: me.data?.userId ?? null,
      read: has('performance.goal.read'),
      manage: has('performance.goal.manage'),
      orgManage: has('performance.goal.org.manage'),
      wideRead: wider('performance.goal.read'),
      wideManage: wider('performance.goal.manage'),
    };
  }, [me.data, me.isSuccess]);
}
