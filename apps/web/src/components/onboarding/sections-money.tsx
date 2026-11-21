'use client';

import { Banner } from '@solarhr/ui';
import { Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConsentRow, SectionCard, SelectField, TextField, YesNoField } from './fields';
import { useFlow } from './flow';
import { fromPaise, toPaise, useT } from './hooks';
import { orNull, str, useSectionForm } from './section-form';

/*
 * Tax and insurance. The tax step holds amounts, so they are sealed on the server, shown to the person
 * themselves only (HR sees that they are there, masked), and fetched with a call that carries no amount
 * in a URL. No tax is computed here: the regime and the declared amounts wait for the tax package.
 */

interface TaxHead {
  key: string;
  label: string;
  hint: string;
  regimes: string[];
  paise: string | null;
  declared: boolean;
}
interface TaxData {
  regimes: string[];
  defaultRegime: string | null;
  regime: string | null;
  heads: TaxHead[];
  joinsMidYear: boolean;
  hasPreviousEmployer: boolean | null;
  previous: {
    employerName: string | null;
    income: string | null;
    taxDeducted: string | null;
    declared: boolean;
  } | null;
}
interface TaxState {
  regime: string;
  heads: Record<string, string>;
  hasPreviousEmployer: boolean | null;
  employerName: string;
  income: string;
  taxDeducted: string;
}
const taxBlank: TaxState = {
  regime: '',
  heads: {},
  hasPreviousEmployer: null,
  employerName: '',
  income: '',
  taxDeducted: '',
};

export function TaxSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.tax');
  const flow = useFlow();
  const form = useSectionForm<TaxState>(
    'tax',
    (d) => {
      const x = d as TaxData;
      return {
        regime: str(x.regime),
        heads: {},
        hasPreviousEmployer: x.hasPreviousEmployer,
        employerName: str(x.previous?.employerName),
        income: '',
        taxDeducted: '',
      };
    },
    taxBlank,
  );
  const data = form.view?.data as TaxData | undefined;
  const v = form.value;
  // The person's own amounts come in through a call that is not a URL; filled once.
  const [filled, setFilled] = useState(false);
  useEffect(() => {
    if (filled || flow.mode !== 'candidate' || !data || !flow.taxAmounts) return;
    setFilled(true);
    void flow.taxAmounts().then((full) => {
      const x = full as unknown as TaxData;
      const heads: Record<string, string> = {};
      for (const h of x.heads) if (h.paise) heads[h.key] = fromPaise(h.paise);
      form.setValue((cur) => ({
        ...cur,
        heads,
        income: fromPaise(x.previous?.income),
        taxDeducted: fromPaise(x.previous?.taxDeducted),
      }));
    });
    // fill once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  const regime = v.regime || '';
  const heads = (data?.heads ?? []).filter((h) => regime !== '' && h.regimes.includes(regime));
  return (
    <SectionCard
      itemKey="tax"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={async () => {
        const out: Record<string, string | null> = {};
        for (const h of heads) {
          const paise = toPaise(v.heads[h.key] ?? '');
          out[h.key] = paise && paise !== '0' ? paise : null;
        }
        const midYear = data?.joinsMidYear === true;
        await form.save({
          regime,
          heads: out,
          hasPreviousEmployer: midYear ? v.hasPreviousEmployer : null,
          previous:
            midYear && v.hasPreviousEmployer
              ? {
                  employerName: orNull(v.employerName),
                  income: toPaise(v.income) ?? '',
                  taxDeducted: toPaise(v.taxDeducted) ?? '',
                }
              : null,
        });
      }}
    >
      <Banner tone="info" title={t('sealedTitle')}>
        <span className="inline-flex items-center gap-1">
          <Lock aria-hidden="true" className="size-3" />
          {t('sealedBody')}
        </span>
      </Banner>
      {(data?.regimes.length ?? 0) === 0 && data && (
        <Banner tone="warning" title={t('noRulesTitle')}>
          {t('noRulesBody')}
        </Banner>
      )}
      <SelectField
        label={t('regime')}
        hint={t('regimeHint')}
        value={regime}
        onChange={(x) => form.patch({ regime: x })}
        options={(data?.regimes ?? []).map((r) => ({
          value: r,
          label: `${t(`regimes.${r}`)}${r === data?.defaultRegime ? ` · ${t('default')}` : ''}`,
        }))}
      />
      {regime !== '' && heads.length > 0 && <h3 className="text-headline">{t('declaration')}</h3>}
      {heads.map((h) => (
        <TextField
          key={h.key}
          label={h.label}
          hint={h.hint || undefined}
          inputMode="decimal"
          value={v.heads[h.key] ?? ''}
          onChange={(x) =>
            form.setValue({ ...v, heads: { ...v.heads, [h.key]: x.replace(/[^\d.,]/g, '') } })
          }
          optional
          testId={`head-${h.key}`}
        />
      ))}
      {data?.joinsMidYear && (
        <>
          <h3 className="text-headline">{t('previousTitle')}</h3>
          <YesNoField
            label={t('previousQuestion')}
            hint={t('previousHint')}
            value={v.hasPreviousEmployer}
            onChange={(x) => form.patch({ hasPreviousEmployer: x })}
            testId="previous-employer"
          />
          {v.hasPreviousEmployer === true && (
            <>
              <TextField
                label={t('employerName')}
                value={v.employerName}
                onChange={(x) => form.patch({ employerName: x })}
                optional
              />
              <TextField
                label={t('previousIncome')}
                hint={t('rupees')}
                inputMode="decimal"
                value={v.income}
                onChange={(x) => form.patch({ income: x.replace(/[^\d.,]/g, '') })}
                testId="previous-income"
              />
              <TextField
                label={t('previousTax')}
                hint={t('rupees')}
                inputMode="decimal"
                value={v.taxDeducted}
                onChange={(x) => form.patch({ taxDeducted: x.replace(/[^\d.,]/g, '') })}
                testId="previous-tax"
              />
            </>
          )}
        </>
      )}
    </SectionCard>
  );
}

// ---------------------------------------------------------------------------------- insurance

interface Member {
  id: string;
  relation: string;
  fullName: string;
  dateOfBirth: string | null;
  eligible: boolean;
  reason: string | null;
  age: number | null;
}
interface InsuranceData {
  members: Member[];
  coverSelf: boolean;
  coveredFamilyIds: string[];
  nominee: { familyId: string | null; name: string | null; relation: string | null };
}
interface InsuranceState {
  coverSelf: boolean;
  covered: string[];
  nomineeFamilyId: string;
  nomineeName: string;
  nomineeRelation: string;
}

export function InsuranceSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.insurance');
  const f = useT('f');
  const r = useT('relation');
  const form = useSectionForm<InsuranceState>(
    'insurance',
    (d) => {
      const x = d as InsuranceData;
      return {
        coverSelf: x.coverSelf,
        covered: x.coveredFamilyIds,
        nomineeFamilyId: str(x.nominee.familyId) || (x.nominee.name ? 'other' : ''),
        nomineeName: x.nominee.familyId ? '' : str(x.nominee.name),
        nomineeRelation: x.nominee.familyId ? '' : str(x.nominee.relation),
      };
    },
    { coverSelf: true, covered: [], nomineeFamilyId: '', nomineeName: '', nomineeRelation: '' },
  );
  const data = form.view?.data as InsuranceData | undefined;
  const v = form.value;
  const members = data?.members ?? [];
  return (
    <SectionCard
      itemKey="insurance"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          coverSelf: v.coverSelf,
          coveredFamilyIds: v.covered,
          nomineeFamilyId:
            v.nomineeFamilyId && v.nomineeFamilyId !== 'other' ? v.nomineeFamilyId : null,
          nomineeName: v.nomineeFamilyId === 'other' ? orNull(v.nomineeName) : null,
          nomineeRelation: v.nomineeFamilyId === 'other' ? orNull(v.nomineeRelation) : null,
        })
      }
    >
      <ConsentRow
        checked={v.coverSelf}
        onChange={(x) => form.patch({ coverSelf: x })}
        label={t('self')}
      />
      <h3 className="text-headline">{t('dependants')}</h3>
      {members.length === 0 ? (
        <p className="text-callout text-text-2">{t('noFamily')}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="cover-members">
          {members.map((m) => (
            <li key={m.id} className="flex flex-col gap-1 rounded-card border border-border p-4">
              <ConsentRow
                checked={v.covered.includes(m.id)}
                disabled={!m.eligible}
                onChange={(on) =>
                  form.patch({
                    covered: on ? [...v.covered, m.id] : v.covered.filter((id) => id !== m.id),
                  })
                }
                label={`${m.fullName} (${r.has(m.relation) ? r(m.relation) : m.relation})`}
                testId={`cover-${m.id}`}
              />
              {!m.eligible && (
                <p className="text-caption text-text-2">{t(`reason.${m.reason ?? 'relation'}`)}</p>
              )}
            </li>
          ))}
        </ul>
      )}
      <h3 className="text-headline">{t('nominee')}</h3>
      <SelectField
        label={t('nomineeWho')}
        value={v.nomineeFamilyId}
        onChange={(x) => form.patch({ nomineeFamilyId: x })}
        options={[
          ...members.map((m) => ({ value: m.id, label: m.fullName })),
          { value: 'other', label: t('someoneElse') },
        ]}
      />
      {v.nomineeFamilyId === 'other' && (
        <>
          <TextField
            label={f('fullName')}
            value={v.nomineeName}
            onChange={(x) => form.patch({ nomineeName: x })}
          />
          <TextField
            label={f('relation')}
            value={v.nomineeRelation}
            onChange={(x) => form.patch({ nomineeRelation: x })}
          />
        </>
      )}
    </SectionCard>
  );
}
