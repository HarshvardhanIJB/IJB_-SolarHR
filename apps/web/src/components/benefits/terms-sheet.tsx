'use client';

import {
  Banner,
  Button,
  Checkbox,
  DatePicker,
  Field,
  Input,
  MoneyInput,
  Select,
  Sheet,
  SheetContent,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  DEDUCTION_STARTS,
  EXIT_COVER_RULES,
  LEAVER_RULES,
  MEMBER_CLASSES,
  PART_MONTHS,
  UNPAID_LEAVE_RULES,
  type MemberClass,
} from '@solarhr/module-benefits/client';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useBenefitError, type PolicyDetail } from './hooks';

interface RateDraft {
  key: number;
  gradeId: string;
  memberClass: MemberClass;
  sumInsured: bigint | null;
  premium: bigint | null;
  employee: bigint | null;
}

interface CoverDraft {
  on: boolean;
  minAge: string;
  maxAge: string;
  maxCount: string;
}

const EVERY_GRADE = 'all';
const num = (v: string) => (v === '' ? null : Number(v));
const digits = (v: string) => v.replace(/\D/g, '').slice(0, 3);
let nextKey = 1;

/** Who a policy covers, what it costs by grade, and how the employee's share is taken. */
export function TermsSheet({
  open,
  onClose,
  detail,
}: {
  open: boolean;
  onClose: () => void;
  detail: PolicyDetail;
}) {
  const t = useTranslations('benefits.terms');
  const tc = useTranslations('benefits.common');
  const relation = useTranslations('benefits.memberClass');
  const rule = useTranslations('benefits.rule');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const options = trpc.benefits.policies.options.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const latest = detail.versions.at(-1);
  const draft = detail.policy.status === 'draft';

  const [from, setFrom] = useState<string | null>(draft ? detail.policy.periodFrom : today);
  const [covers, setCovers] = useState<Record<MemberClass, CoverDraft>>(
    () =>
      Object.fromEntries(
        MEMBER_CLASSES.map((c) => {
          const found = latest?.covers.find((x) => x.memberClass === c);
          return [
            c,
            {
              on: c === 'self' || Boolean(found),
              minAge: found?.minAge?.toString() ?? '',
              maxAge: found?.maxAge?.toString() ?? '',
              maxCount: found?.maxCount?.toString() ?? '',
            },
          ];
        }),
      ) as Record<MemberClass, CoverDraft>,
  );
  const [rates, setRates] = useState<RateDraft[]>(() =>
    latest
      ? latest.rates.map((r) => ({
          key: nextKey++,
          gradeId: r.gradeId ?? EVERY_GRADE,
          memberClass: r.memberClass,
          sumInsured: BigInt(r.sumInsuredPaise),
          premium: BigInt(r.premiumPaise),
          employee: BigInt(r.employeePaise),
        }))
      : [
          {
            key: nextKey++,
            gradeId: EVERY_GRADE,
            memberClass: 'self',
            sumInsured: null,
            premium: null,
            employee: null,
          },
        ],
  );
  const [rules, setRules] = useState({
    deductionStart: latest?.deductionStart ?? 'cover_month',
    partMonth: latest?.partMonth ?? 'full_month',
    unpaidLeave: latest?.unpaidLeave ?? 'deduct',
    exitCover: latest?.exitCover ?? 'month_end',
    leaverShortfall: latest?.leaverShortfall ?? 'settlement',
  });
  const [error, setError] = useState<string | null>(null);

  const save = trpc.benefits.policies.saveTerms.useMutation({
    onSuccess: () => {
      toast({ title: tc('saved'), tone: 'positive' });
      void utils.benefits.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });

  const setRate = (key: number, patch: Partial<RateDraft>) =>
    setRates((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const submit = () => {
    setError(null);
    if (
      !from ||
      rates.some((r) => r.sumInsured === null || r.premium === null || r.employee === null)
    ) {
      setError(t('incomplete'));
      return;
    }
    save.mutate({
      policyId: detail.policy.id,
      terms: {
        effectiveFrom: from,
        covers: MEMBER_CLASSES.filter((c) => covers[c].on).map((c) => ({
          memberClass: c,
          minAge: num(covers[c].minAge),
          maxAge: num(covers[c].maxAge),
          maxCount: c === 'self' ? null : num(covers[c].maxCount),
        })),
        deductionStart: rules.deductionStart as (typeof DEDUCTION_STARTS)[number],
        partMonth: rules.partMonth as (typeof PART_MONTHS)[number],
        unpaidLeave: rules.unpaidLeave as (typeof UNPAID_LEAVE_RULES)[number],
        exitCover: rules.exitCover as (typeof EXIT_COVER_RULES)[number],
        leaverShortfall: rules.leaverShortfall as (typeof LEAVER_RULES)[number],
        rates: rates.map((r) => ({
          gradeId: r.gradeId === EVERY_GRADE ? null : r.gradeId,
          memberClass: r.memberClass,
          sumInsured: r.sumInsured!.toString(),
          premium: r.premium!.toString(),
          employee: r.employee!.toString(),
        })),
      },
    });
  };

  const gradeOptions = [
    { value: EVERY_GRADE, label: t('everyGrade') },
    ...(options.data?.grades ?? []).map((g) => ({ value: g.id, label: g.code })),
  ];
  const ruleSelect = <K extends keyof typeof rules>(key: K, values: readonly string[]) => (
    <Field label={rule(`${key}.label` as never)} required>
      <Select
        value={rules[key]}
        onValueChange={(v) => setRules((r) => ({ ...r, [key]: v }))}
        options={values.map((v) => ({ value: v, label: rule(`${key}.${v}` as never) }))}
        aria-label={rule(`${key}.label` as never)}
      />
    </Field>
  );

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={draft ? t('draftBody') : t('laterBody')}
        width="lg"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={submit}
              data-testid="terms-submit"
            >
              {tc('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          <Field label={t('effectiveFrom')} required>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              disabled={draft}
              aria-label={t('effectiveFrom')}
            />
          </Field>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-headline">{t('covers')}</legend>
            {MEMBER_CLASSES.map((c) => (
              <div key={c} className="flex flex-col gap-2">
                <Checkbox
                  checked={covers[c].on}
                  disabled={c === 'self'}
                  onCheckedChange={(on) =>
                    setCovers((v) => ({ ...v, [c]: { ...v[c], on: on === true } }))
                  }
                  label={relation(c)}
                />
                {covers[c].on && (
                  <div className="grid grid-cols-3 gap-2 pl-7">
                    {(['minAge', 'maxAge', 'maxCount'] as const)
                      .filter((f) => f !== 'maxCount' || c !== 'self')
                      .map((f) => (
                        <Field key={f} label={t(f)}>
                          <Input
                            inputMode="numeric"
                            value={covers[c][f]}
                            onChange={(e) =>
                              setCovers((v) => ({
                                ...v,
                                [c]: { ...v[c], [f]: digits(e.target.value) },
                              }))
                            }
                            aria-label={`${relation(c)}: ${t(f)}`}
                          />
                        </Field>
                      ))}
                  </div>
                )}
              </div>
            ))}
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-headline">{t('rates')}</legend>
            <p className="text-caption text-text-2">{t('ratesHint')}</p>
            {rates.map((r, i) => (
              <div
                key={r.key}
                className="flex flex-col gap-2 rounded-card border border-border p-3"
                data-testid="rate-row"
              >
                <div className="grid gap-2 sm:grid-cols-2">
                  <Field label={t('grade')}>
                    <Select
                      value={r.gradeId}
                      onValueChange={(v) => setRate(r.key, { gradeId: v })}
                      options={gradeOptions}
                      aria-label={`${t('grade')} ${i + 1}`}
                    />
                  </Field>
                  <Field label={t('member')}>
                    <Select
                      value={r.memberClass}
                      onValueChange={(v) => setRate(r.key, { memberClass: v as MemberClass })}
                      options={MEMBER_CLASSES.map((c) => ({ value: c, label: relation(c) }))}
                      aria-label={`${t('member')} ${i + 1}`}
                    />
                  </Field>
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {(['sumInsured', 'premium', 'employee'] as const).map((f) => (
                    <Field key={f} label={t(f)} required>
                      <MoneyInput
                        value={r[f]}
                        onValueChange={(v) => setRate(r.key, { [f]: v })}
                        aria-label={`${t(f)} ${i + 1}`}
                        data-testid={`rate-${f}-${i}`}
                      />
                    </Field>
                  ))}
                </div>
                {rates.length > 1 && (
                  <div>
                    <Button
                      size="sm"
                      leading={<Trash2 />}
                      onClick={() => setRates((list) => list.filter((x) => x.key !== r.key))}
                    >
                      {t('removeRate')}
                    </Button>
                  </div>
                )}
              </div>
            ))}
            <div>
              <Button
                leading={<Plus />}
                data-testid="add-rate"
                onClick={() =>
                  setRates((list) => [
                    ...list,
                    {
                      key: nextKey++,
                      gradeId: EVERY_GRADE,
                      memberClass: 'spouse',
                      sumInsured: null,
                      premium: null,
                      employee: null,
                    },
                  ])
                }
              >
                {t('addRate')}
              </Button>
            </div>
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-headline">{t('deduction')}</legend>
            {ruleSelect('deductionStart', DEDUCTION_STARTS)}
            {ruleSelect('partMonth', PART_MONTHS)}
            {ruleSelect('unpaidLeave', UNPAID_LEAVE_RULES)}
            {ruleSelect('exitCover', EXIT_COVER_RULES)}
            {ruleSelect('leaverShortfall', LEAVER_RULES)}
          </fieldset>
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
