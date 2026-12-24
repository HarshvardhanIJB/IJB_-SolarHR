'use client';

import { DENOMINATIONS, countedPaise } from '@solarhr/module-petty-cash/client';
import { Field, Input } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

/** Notes and coins, as typed. */
export type Count = Record<string, string>;

export const toDenominations = (count: Count): Record<string, number> =>
  Object.fromEntries(
    Object.entries(count)
      .filter(([, value]) => /^\d+$/.test(value) && Number(value) > 0)
      .map(([face, value]) => [face, Number(value)]),
  );

export const totalOf = (count: Count): bigint => countedPaise(toDenominations(count));

/** One small number field for each note and coin, two to a row on a phone. */
export function CountFields({
  count,
  onChange,
}: {
  count: Count;
  onChange: (count: Count) => void;
}) {
  const t = useTranslations('pettyCash.dayForm');
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {DENOMINATIONS.map((face) => {
        const label = face === 1 ? t('paise') : t('note', { value: String(face / 100) });
        return (
          <Field key={face} label={label}>
            <Input
              inputMode="numeric"
              pattern="[0-9]*"
              value={count[String(face)] ?? ''}
              onChange={(e) =>
                onChange({ ...count, [String(face)]: e.target.value.replace(/\D/g, '') })
              }
            />
          </Field>
        );
      })}
    </div>
  );
}
