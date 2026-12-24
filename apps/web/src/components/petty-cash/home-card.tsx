'use client';

import { Card, CardHeader } from '@solarhr/ui';
import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { useDay } from './hooks';

/**
 * The custodian's cash work, on the home screen. It asks for itself, so the home's own load does
 * not carry it, and shows nothing at all when nothing waits (or for someone who holds no float).
 */
export function PettyCashWaiting() {
  const t = useTranslations('pettyCash.home');
  const day = useDay();
  const work = trpc.pettyCash.home.waiting.useQuery(undefined, { retry: false });
  const data = work.data;
  if (!data) return null;
  const rows = (['receive', 'post', 'close', 'sign'] as const).flatMap((kind) => {
    const item = data[kind];
    return item ? [{ kind, ...item }] : [];
  });
  if (rows.length === 0) return null;
  return (
    <Card data-testid="home-petty-cash">
      <CardHeader title={t('title')} />
      <ul className="flex flex-col divide-y divide-border">
        {rows.map((row) => (
          <li key={row.kind}>
            <Link
              href={row.href}
              data-testid={`petty-need-${row.kind}`}
              className="flex min-h-14 items-center justify-between gap-3 py-2 focus-visible:outline-2"
            >
              <span className="flex flex-col">
                <span className="text-body font-medium">{t(row.kind, { count: row.count })}</span>
                {'oldest' in row && row.oldest ? (
                  <span className="text-callout text-warning-ink">
                    {t('since', { day: day(row.oldest) })}
                  </span>
                ) : null}
              </span>
              <ChevronRight aria-hidden="true" className="size-4 text-text-3" />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
