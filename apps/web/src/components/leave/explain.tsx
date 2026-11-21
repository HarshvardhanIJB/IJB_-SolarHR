'use client';

import { useLocale, useTranslations } from 'next-intl';
import { formatDay } from './hooks';

type Step = {
  code: string;
  params: Record<string, string | number | boolean | null>;
  versionIds: string[];
};

/**
 * One line of "how was this calculated": the step's code is a translation key, its parameters are
 * dates and thousandths of days that are shown as dates and days. The rule versions the step read
 * are listed under it, so a balance can be traced to the policy that produced it.
 */
export function ExplainStep({
  step,
  rules,
  showId = false,
}: {
  step: Step;
  /** The rule versions of the entry in words (resolved on the server). */
  rules: Record<string, { label: string; effectiveFrom: string } | null>;
  /** Holders of `leave.policy.read` may see the version id as a tooltip. */
  showId?: boolean;
}) {
  const t = useTranslations('leave.explain');
  const tr = useTranslations('leave.rounding');
  const locale = useLocale();
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(step.params)) {
    if (value === null || value === undefined) params[key] = '';
    else if (typeof value === 'boolean') params[key] = String(value);
    else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value))
      params[key] = formatDay(value, locale, 'full');
    else params[key] = value;
  }
  // Amounts in thousandths of a day arrive as `...Milli` and are shown as days.
  for (const key of Object.keys(params)) {
    if (key.endsWith('Milli'))
      params[`${key.replace(/Milli$/, '')}Days`] = Number(params[key]) / 1000;
    if (key === 'milliDays') params.days = Number(params[key]) / 1000;
  }
  if (typeof step.params.rounding === 'string')
    params.rounding = tr(step.params.rounding as 'none');
  const key = step.code.replace('.', '_');
  return (
    <span className="flex flex-col gap-0.5">
      <span>{t.has(key as never) ? t(key as never, params as never) : step.code}</span>
      {step.versionIds.length > 0 && (
        <span
          className="text-caption text-text-2"
          title={showId ? step.versionIds.join(', ') : undefined}
        >
          {step.versionIds
            .map((id) => {
              const rule = rules[id];
              return rule
                ? t('ruleInForce', {
                    name: rule.label,
                    date: formatDay(rule.effectiveFrom, locale, 'full'),
                  })
                : t('ruleUnknown');
            })
            .join(' · ')}
        </span>
      )}
    </span>
  );
}
