'use client';

import { Page, PageHeader } from '@solarhr/ui';
import { generateOrg } from '@solarhr/module-org/chart';
import { useEffect, useMemo, useState } from 'react';
import { ChartCanvas } from './chart-canvas';

const noop = () => {};

/**
 * A generated organisation of any size (`?seats=500`) on the real chart surface, with no server:
 * the fixture the performance test pans and zooms.
 */
export function StressChart() {
  const [seats, setSeats] = useState<number | null>(null);
  useEffect(() => {
    const n = Number(new URLSearchParams(window.location.search).get('seats') ?? 500);
    setSeats(Number.isFinite(n) ? Math.min(2000, Math.max(2, Math.round(n))) : 500);
  }, []);
  const org = useMemo(() => (seats ? generateOrg({ seats }) : null), [seats]);
  const [collapsedSeats, setCollapsedSeats] = useState<ReadonlySet<string>>(new Set());
  const [collapsedDepartments, setCollapsedDepartments] = useState<ReadonlySet<string>>(new Set());
  const toggle = (set: ReadonlySet<string>, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  };
  return (
    <Page width="full" fill className="pb-4">
      <PageHeader title="Chart stress test" subtitle={`${seats ?? ''} generated seats`} />
      {org && (
        <ChartCanvas
          nodes={org.nodes}
          departments={org.departments}
          collapsedSeats={collapsedSeats}
          collapsedDepartments={collapsedDepartments}
          onToggleSeat={(id) => setCollapsedSeats((s) => toggle(s, id))}
          onToggleDepartment={(id) => setCollapsedDepartments((s) => toggle(s, id))}
          selectedId={null}
          highlightId={null}
          canManage
          onOpen={noop}
          onHire={noop}
          onMove={noop}
          onConfirmLine={noop}
          className="max-md:h-[70dvh] max-md:min-h-[420px] md:min-h-0 md:flex-1"
        />
      )}
    </Page>
  );
}
