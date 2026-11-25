'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMoney } from './hooks';
import type { BillView } from './hooks';

/**
 * What policy found on a bill, shown to the claimant before submitting and to everyone after:
 * over a limit (how much, against which limit), outside the claim window, a file missing. A line
 * that is blocked cannot be submitted; one that needs an exception goes to an extra approver.
 */
export function BillFlags({
  flags,
  inline,
}: {
  flags: BillView['flags'];
  /** Sit among other chips in the parent's row instead of making a row of their own. */
  inline?: boolean;
}) {
  const t = useTranslations('expenses.flags');
  const say = t as unknown as (key: string, values?: Record<string, string>) => string;
  const money = useMoney();
  if (flags.length === 0) return null;
  return (
    <ul
      className={inline ? 'contents' : 'flex flex-wrap gap-1.5'}
      data-testid="bill-flags"
      aria-label={t('label')}
    >
      {flags.map((flag) => (
        <li key={flag.code}>
          <Badge
            tone={
              flag.action === 'block'
                ? 'negative'
                : flag.action === 'exception'
                  ? 'warning'
                  : 'neutral'
            }
            icon={false}
            className="h-auto min-h-6 whitespace-normal py-0.5 text-left"
          >
            <span data-flag={flag.code} data-action={flag.action}>
              {say(`${flag.code}.${flag.action}`, {
                over: flag.overPaise ? money(flag.overPaise) : '',
                limit:
                  flag.code === 'outside_window'
                    ? (flag.limitPaise ?? '')
                    : flag.limitPaise
                      ? money(flag.limitPaise)
                      : '',
              })}
            </span>
          </Badge>
        </li>
      ))}
    </ul>
  );
}
