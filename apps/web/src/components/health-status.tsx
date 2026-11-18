'use client';

import { trpc } from '../trpc/client';

export function HealthStatus() {
  const health = trpc.health.useQuery();

  let text = 'Checking…';
  if (health.isError) text = 'API unavailable';
  else if (health.data) {
    const { version, db } = health.data;
    text = `API ok · v${version} · database ${db.ok ? `ok (${db.latencyMs} ms)` : 'down'}`;
  }

  return (
    <p className="mt-4" data-testid="health">
      {text}
    </p>
  );
}
