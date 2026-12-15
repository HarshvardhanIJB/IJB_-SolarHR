'use client';

import { Field, Select } from '@solarhr/ui';
import { useEffect, useState } from 'react';
import { releasesFor, type HrReason, type Release } from '@solarhr/module-offboarding/pure';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useNs } from '../records/shared';

/**
 * Why the notice is shorter: only what is true for this kind of exit and this last day. Pay in lieu
 * depends on the settlement policy, so it is asked of the server; where the policy does not pay it,
 * one line says so and who can change that.
 */
export function ReleaseField({
  reason,
  lastDay,
  value,
  onChange,
  label,
  hint,
}: {
  reason: string;
  lastDay: string;
  value: Release;
  onChange: (value: Release) => void;
  label: string;
  hint?: string;
}) {
  const tl = useNs('offboarding.release');
  const tn = useNs('offboarding.releaseNote');
  const asks = releasesFor(reason).includes('in_lieu') && lastDay !== '';
  const choices = trpc.offboarding.noticeChoices.useQuery(
    { reason: reason as HrReason, lastDay },
    { enabled: asks, retry: false },
  );
  const options = releasesFor(reason).filter(
    (r) => r !== 'in_lieu' || choices.data?.releases.includes('in_lieu'),
  );
  const blocked = choices.data?.inLieu;
  // A choice the kind or the day no longer allows is cleared, and the form says so.
  const stale = (!asks || choices.isSuccess) && value !== 'none' && !options.includes(value);
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    if (!stale) return;
    onChange('none');
    setCleared(true);
  }, [stale, onChange]);
  return (
    <>
      <Field label={label} {...(hint ? { hint } : {})}>
        <Select
          value={value}
          onValueChange={(x) => {
            setCleared(false);
            onChange(x as Release);
          }}
          options={options.map((r) => ({ value: r, label: tl(r) }))}
          aria-label={label}
        />
      </Field>
      {asks && choices.isError && <LoadError query={choices} />}
      {cleared && value === 'none' && (
        <p className="text-callout text-text-2" role="status" data-testid="release-cleared">
          {tn('cleared')}
        </p>
      )}
      {(blocked === 'policy_off' || blocked === 'no_policy') && (
        <p className="text-callout text-text-2" data-testid="in-lieu-note">
          {tn(blocked)}
        </p>
      )}
    </>
  );
}
