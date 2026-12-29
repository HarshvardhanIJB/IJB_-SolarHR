'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Skeleton,
  formatMonth,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useDayLabel, useErrorText, type RunDetail } from './hooks';

/**
 * WP-39: on a draft supplementary run, the former employees of its pay group who can be paid here
 * what fell due after they left (a bonus today). `?add=<personId>` (the bonus run's "Not yet paid"
 * link) ticks that person. Says that a recovery they still owe is not netted from the payment.
 */
export function FormerPanel({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.people.former');
  const te = useTranslations('payrollRun.errors');
  const locale = useLocale();
  const errorText = useErrorText();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  const params = useSearchParams();
  const wanted = params.get('add');
  const options = trpc.payrollRun.runs.formerOptions.useQuery({ runId: run.id }, { retry: false });
  const [picked, setPicked] = useState<string[] | null>(null);
  const list = options.data ?? [];
  const chosen =
    picked ?? (wanted && list.some((o) => o.personId === wanted && !o.blocked) ? [wanted] : []);
  const add = trpc.payrollRun.runs.addFormer.useMutation({
    onSuccess: (count) => {
      toast({ title: t('added', { count }), tone: 'positive' });
      setPicked([]);
      void utils.payrollRun.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Card padding="md" data-testid="former-panel">
      <CardHeader title={t('title')} subtitle={t('text')} />
      <div className="flex flex-col gap-3">
        <Banner tone="info" title={t('recovery')} />
        {/* A death recorded outside offboarding (a typed exit reason) is not known to payroll. */}
        <p className="text-callout text-text-2" data-testid="former-death-note">
          {t('death')}
        </p>
        {options.isLoading && <Skeleton className="h-16" rounded="card" />}
        {options.isError && <LoadError query={options} title={errorText(options.error)} />}
        {options.isSuccess && list.length === 0 && (
          <p className="text-callout text-text-2" data-testid="former-none">
            {t('none')}
          </p>
        )}
        {list.length > 0 && (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-callout font-medium">{t('label')}</legend>
            <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto rounded-control border border-border p-2">
              {list.map((o) => (
                <li key={o.personId} data-testid="former-option" data-person={o.personId}>
                  <Checkbox
                    checked={chosen.includes(o.personId)}
                    disabled={o.blocked}
                    onCheckedChange={(v) =>
                      setPicked(
                        v === true
                          ? [...chosen, o.personId]
                          : chosen.filter((id) => id !== o.personId),
                      )
                    }
                    label={`${o.personName}${o.employeeCode ? ` · ${o.employeeCode}` : ''} · ${t('left', { date: day(o.exitDate) })}${o.noPayRun ? ` · ${t('noPayRun', { month: formatMonth(o.noPayRun.month, locale, true), why: te(`noPayRunWhy.${o.noPayRun.why}` as never) })}` : o.blocked ? ` · ${t('blocked')}` : ''}`}
                  />
                </li>
              ))}
            </ul>
            <div>
              <Button
                variant="primary"
                disabled={chosen.length === 0}
                loading={add.isPending}
                onClick={() => add.mutate({ runId: run.id, personIds: chosen })}
                data-testid="former-add"
              >
                {t('add')}
              </Button>
            </div>
          </fieldset>
        )}
      </div>
    </Card>
  );
}
