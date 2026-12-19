'use client';

import { birthDateStart, Banner, Button, formatDate } from '@solarhr/ui';
import { useEffect, useState } from 'react';
import { FormSignPanel } from './form-sign';
import { ConsentRow, Repeater, SectionCard, SelectField, TextField, YesNoField } from './fields';
import { useFlow } from './flow';
import { useT } from './hooks';
import { orNull, str, useSectionForm } from './section-form';
import { FULL_SHARE, isMinor, shareTotal, splitEvenly } from '@solarhr/module-onboarding/client';

/*
 * The four statutory declarations. Only what the record does not already hold is asked; the form is
 * made from the whole record and signed by the candidate. A form is signed on the data as it stands:
 * if the data changes later, the form is made again and signed again.
 */

type Rec = Record<string, unknown>;
interface FamilyOption {
  id: string;
  fullName: string;
  relation: string;
  dateOfBirth: string | null;
}
const RELATIONS = ['spouse', 'child', 'father', 'mother', 'brother', 'sister', 'other'] as const;

// ------------------------------------------------------------------------------------ nominees

/*
 * A nominee is someone from the family list entered earlier (their name, relation and date of birth are
 * shown, not typed again) or someone else, who is added to the family list as well. Only the share, and
 * the guardian of a minor, are asked here.
 */
interface NomineeRow {
  /** The family member this nominee is, or '' for someone new. */
  familyId: string;
  fullName: string;
  relation: string;
  dateOfBirth: string;
  share: string;
  guardianName: string;
  guardianRelation: string;
  guardianAddress: string;
}
const nomineeBlank = (): NomineeRow => ({
  familyId: '',
  fullName: '',
  relation: '',
  dateOfBirth: '',
  share: '',
  guardianName: '',
  guardianRelation: '',
  guardianAddress: '',
});
const shareFromBp = (bp: number) => (bp % 100 === 0 ? String(bp / 100) : (bp / 100).toFixed(2));
const bpFromShare = (s: string) => Math.round(Number(s.replace(',', '.')) * 100) || 0;
const nomineeFrom = (r: Rec, family: FamilyOption[]): NomineeRow => {
  const match = family.find((m) => m.fullName === r.fullName && m.relation === r.relation);
  return {
    familyId: match?.id ?? '',
    fullName: str(r.fullName as string),
    relation: str(r.relation as string),
    dateOfBirth: str(r.dateOfBirth as string),
    share: shareFromBp(Number(r.shareBp ?? 0)),
    guardianName: str(r.guardianName as string),
    guardianRelation: str(r.guardianRelation as string),
    guardianAddress: str((r as { guardianAddress?: string }).guardianAddress),
  };
};
const nomineePayload = (r: NomineeRow) => ({
  ...(r.familyId
    ? { familyId: r.familyId }
    : {
        newMember: {
          fullName: r.fullName,
          relation: r.relation || 'other',
          dateOfBirth: orNull(r.dateOfBirth),
        },
      }),
  shareBp: bpFromShare(r.share),
  guardianName: orNull(r.guardianName),
  guardianRelation: orNull(r.guardianRelation),
  guardianAddress: orNull(r.guardianAddress),
});

function NomineeEditor({
  rows,
  setRows,
  family,
  minorAge,
  today,
}: {
  rows: NomineeRow[];
  setRows: (r: NomineeRow[]) => void;
  family: FamilyOption[];
  minorAge: number;
  today: string;
}) {
  const t = useT('s.nominees');
  const f = useT('f');
  const r = useT('relation');
  const total = shareTotal(rows.map((n) => ({ shareBp: bpFromShare(n.share) })));
  const options = RELATIONS.map((x) => ({ value: x, label: r(x) }));
  const taken = new Set(rows.map((n) => n.familyId).filter(Boolean));
  const free = family.filter((m) => !taken.has(m.id));
  const label = (m: { fullName: string; relation: string }) =>
    `${m.fullName} (${r.has(m.relation) ? r(m.relation) : m.relation})`;
  return (
    <div className="flex flex-col gap-4" data-testid="nominees">
      {free.length > 0 && (
        <SelectField
          label={t('fromFamily')}
          value=""
          onChange={(id) => {
            const m = family.find((x) => x.id === id);
            if (!m) return;
            setRows([
              ...rows,
              {
                ...nomineeBlank(),
                familyId: m.id,
                fullName: m.fullName,
                relation: m.relation,
                dateOfBirth: str(m.dateOfBirth),
              },
            ]);
          }}
          options={free.map((m) => ({ value: m.id, label: label(m) }))}
          placeholder={t('pickFamily')}
        />
      )}
      {family.length === 0 && rows.length === 0 && (
        <p className="text-callout text-text-2">{t('noFamilyYet')}</p>
      )}
      <Repeater
        rows={rows}
        setRows={setRows}
        blank={nomineeBlank}
        max={10}
        addLabel={t('addSomeoneElse')}
        rowLabel={(n) => t('row', { n })}
        renderRow={(row, set) => {
          const minor = row.dateOfBirth !== '' && isMinor(row.dateOfBirth, today, minorAge);
          return (
            <>
              {row.familyId ? (
                <div className="flex flex-col gap-0.5" data-testid="nominee-from-family">
                  <p className="text-headline">{row.fullName}</p>
                  <p className="text-callout text-text-2">
                    {r.has(row.relation) ? r(row.relation) : row.relation}
                    {row.dateOfBirth ? ` · ${formatDate(row.dateOfBirth)}` : ''}
                  </p>
                  <p className="text-caption text-text-2">{t('fromFamilyNote')}</p>
                </div>
              ) : (
                <>
                  <p className="text-caption text-text-2">{t('newMemberHint')}</p>
                  <TextField
                    label={f('fullName')}
                    value={row.fullName}
                    onChange={(x) => set({ fullName: x })}
                    testId="new-nominee-name"
                  />
                  <SelectField
                    label={f('relation')}
                    value={row.relation}
                    onChange={(x) => set({ relation: x })}
                    options={options}
                  />
                  <TextField
                    label={f('dateOfBirth')}
                    type="date"
                    max={today}
                    today={today}
                    openOn={birthDateStart(today)}
                    value={row.dateOfBirth}
                    onChange={(x) => set({ dateOfBirth: x })}
                  />
                </>
              )}
              <TextField
                label={t('share')}
                hint={t('shareHint')}
                inputMode="decimal"
                value={row.share}
                onChange={(x) => set({ share: x.replace(/[^\d.,]/g, '').slice(0, 6) })}
                testId="nominee-share"
              />
              {minor && (
                <div
                  className="flex flex-col gap-4 rounded-card border border-border p-4"
                  data-testid="guardian"
                >
                  <p className="text-callout font-medium">{t('guardianTitle')}</p>
                  <p className="text-caption text-text-2">{t('guardianWhy')}</p>
                  <TextField
                    label={t('guardianName')}
                    value={row.guardianName}
                    onChange={(x) => set({ guardianName: x })}
                    testId="guardian-name"
                  />
                  <TextField
                    label={t('guardianRelation')}
                    value={row.guardianRelation}
                    onChange={(x) => set({ guardianRelation: x })}
                  />
                  <TextField
                    label={t('guardianAddress')}
                    value={row.guardianAddress}
                    onChange={(x) => set({ guardianAddress: x })}
                    optional
                  />
                </div>
              )}
            </>
          );
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            setRows(
              rows.map((n, i) => ({ ...n, share: shareFromBp(splitEvenly(rows.length)[i] ?? 0) })),
            )
          }
        >
          {t('splitEvenly')}
        </Button>
        <p
          className={
            total === FULL_SHARE
              ? 'text-callout text-positive-ink'
              : 'text-callout text-negative-ink'
          }
          data-testid="share-total"
          aria-live="polite"
        >
          {t('total', { value: shareFromBp(total) })}
        </p>
      </div>
    </div>
  );
}

function FamilyMembersEditor({
  family,
  value,
  onChange,
  residence,
}: {
  family: FamilyOption[];
  value: Record<string, { on: boolean; residing: boolean | null; place: string }>;
  onChange: (v: Record<string, { on: boolean; residing: boolean | null; place: string }>) => void;
  residence?: boolean;
}) {
  const t = useT('s.members');
  const r = useT('relation');
  if (family.length === 0) return <p className="text-callout text-text-2">{t('noFamily')}</p>;
  return (
    <ul className="flex flex-col gap-3" data-testid="members">
      {family.map((m) => {
        const cur = value[m.id] ?? { on: false, residing: null, place: '' };
        return (
          <li key={m.id} className="flex flex-col gap-3 rounded-card border border-border p-4">
            <ConsentRow
              checked={cur.on}
              onChange={(on) => onChange({ ...value, [m.id]: { ...cur, on } })}
              label={`${m.fullName} (${r.has(m.relation) ? r(m.relation) : m.relation})`}
              testId={`member-${m.id}`}
            />
            {residence && cur.on && (
              <>
                <YesNoField
                  label={t('residing')}
                  value={cur.residing}
                  onChange={(x) => onChange({ ...value, [m.id]: { ...cur, residing: x } })}
                />
                <TextField
                  label={t('place')}
                  value={cur.place}
                  onChange={(x) => onChange({ ...value, [m.id]: { ...cur, place: x } })}
                  optional
                />
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ------------------------------------------------------------------------------------ declaration

interface PfState {
  relativeName: string;
  relativeRelation: 'father' | 'husband';
  previousMember: boolean | null;
  previousAccount: string;
  previousEstablishment: string;
  dateOfLeaving: string;
  schemeCertificateNo: string;
  pensionWithdrawn: boolean | null;
  internationalWorker: boolean | null;
  country: string;
  passportNumber: string;
  passportExpiry: string;
}
const pfBlank: PfState = {
  relativeName: '',
  relativeRelation: 'father',
  previousMember: null,
  previousAccount: '',
  previousEstablishment: '',
  dateOfLeaving: '',
  schemeCertificateNo: '',
  pensionWithdrawn: null,
  internationalWorker: null,
  country: '',
  passportNumber: '',
  passportExpiry: '',
};

export function PfDeclarationSection() {
  const t = useT('s.pfDeclaration');
  const flow = useFlow();
  const form = useSectionForm<PfState>(
    'pf_declaration',
    (d) => {
      const x = d as {
        relativeName: string | null;
        relativeRelation: string | null;
        pf: Rec | null;
      };
      const pf = x.pf;
      return {
        relativeName: str(x.relativeName),
        relativeRelation: x.relativeRelation === 'Husband' ? 'husband' : 'father',
        previousMember: pf ? pf.previousMember === true : null,
        previousAccount: '',
        previousEstablishment: str(pf?.previousEstablishment as string),
        dateOfLeaving: str(pf?.dateOfLeaving as string),
        schemeCertificateNo: str(pf?.schemeCertificateNo as string),
        pensionWithdrawn: pf ? ((pf.pensionWithdrawn as boolean | null) ?? null) : null,
        internationalWorker: pf ? pf.internationalWorker === true : null,
        country: str(pf?.country as string),
        passportNumber: '',
        passportExpiry: '',
      };
    },
    pfBlank,
  );
  const v = form.value;
  const data = form.view?.data as
    | {
        pf: { previousAccountLast4: string | null } | null;
        passport: { masked: string; expiryDate: string | null } | null;
        uanOnFile: boolean;
      }
    | undefined;
  // The father's or the husband's name is taken from the family list when it is there.
  const family = (form.view?.data as { family?: FamilyOption[] } | undefined)?.family ?? [];
  const relativeFrom = (kind: 'father' | 'husband') =>
    family.find((m) => m.relation === (kind === 'father' ? 'father' : 'spouse'))?.fullName ?? '';
  const [prefilled, setPrefilled] = useState(false);
  useEffect(() => {
    if (prefilled || !form.view) return;
    setPrefilled(true);
    if (form.value.relativeName === '') {
      const name = relativeFrom(form.value.relativeRelation);
      if (name) form.patch({ relativeName: name });
    }
    // once, when the data first arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.view]);
  const save = async () => {
    if (v.previousMember === null || v.internationalWorker === null) {
      throw new Error('answers');
    }
    await form.save({
      relativeName: v.relativeName,
      relativeRelation: v.relativeRelation,
      previousMember: v.previousMember,
      previousAccount: v.previousMember ? orNull(v.previousAccount) : null,
      previousEstablishment: v.previousMember ? orNull(v.previousEstablishment) : null,
      dateOfLeaving: v.previousMember ? orNull(v.dateOfLeaving) : null,
      schemeCertificateNo: v.previousMember ? orNull(v.schemeCertificateNo) : null,
      pensionWithdrawn: v.previousMember ? v.pensionWithdrawn : null,
      internationalWorker: v.internationalWorker,
      country: v.internationalWorker ? orNull(v.country) : null,
      passport:
        v.internationalWorker && v.passportNumber
          ? { number: v.passportNumber, expiryDate: v.passportExpiry }
          : null,
    });
  };
  return (
    <SectionCard
      itemKey="pf_declaration"
      title={t('title')}
      description={t('why')}
      onSave={save}
      hideActions
    >
      <TextField
        label={t('relativeName')}
        hint={
          v.relativeName !== '' && family.some((m) => m.fullName === v.relativeName)
            ? t('relativeFromFamily')
            : undefined
        }
        value={v.relativeName}
        onChange={(x) => form.patch({ relativeName: x })}
        testId="relative-name"
      />
      <SelectField
        label={t('relativeRelation')}
        value={v.relativeRelation}
        onChange={(x) => {
          const kind = x as 'father' | 'husband';
          const auto = family.some((m) => m.fullName === v.relativeName);
          form.patch({
            relativeRelation: kind,
            ...((v.relativeName === '' || auto) && relativeFrom(kind)
              ? { relativeName: relativeFrom(kind) }
              : {}),
          });
        }}
        options={[
          { value: 'father', label: t('father') },
          { value: 'husband', label: t('husband') },
        ]}
      />
      <YesNoField
        label={t('previousMember')}
        hint={t('previousMemberHint')}
        value={v.previousMember}
        onChange={(x) => form.patch({ previousMember: x })}
        testId="previous-member"
      />
      {v.previousMember === true && (
        <>
          {!data?.uanOnFile && (
            <Banner tone="warning" title={t('uanNeededTitle')}>
              {t('uanNeededBody')}
            </Banner>
          )}
          <TextField
            label={t('previousAccount')}
            hint={
              data?.pf?.previousAccountLast4
                ? t('previousAccountFiled', { last4: data.pf.previousAccountLast4 })
                : undefined
            }
            value={v.previousAccount}
            onChange={(x) => form.patch({ previousAccount: x.toUpperCase().slice(0, 30) })}
            testId="previous-account"
          />
          <TextField
            label={t('previousEstablishment')}
            value={v.previousEstablishment}
            onChange={(x) => form.patch({ previousEstablishment: x })}
          />
          <TextField
            label={t('dateOfLeaving')}
            type="date"
            max={flow.today}
            today={flow.today}
            value={v.dateOfLeaving}
            onChange={(x) => form.patch({ dateOfLeaving: x })}
          />
          <TextField
            label={t('schemeCertificate')}
            value={v.schemeCertificateNo}
            onChange={(x) => form.patch({ schemeCertificateNo: x })}
            optional
          />
          <YesNoField
            label={t('pensionWithdrawn')}
            value={v.pensionWithdrawn}
            onChange={(x) => form.patch({ pensionWithdrawn: x })}
          />
        </>
      )}
      <YesNoField
        label={t('international')}
        hint={t('internationalHint')}
        value={v.internationalWorker}
        onChange={(x) => form.patch({ internationalWorker: x })}
        testId="international"
      />
      {v.internationalWorker === true && (
        <>
          <TextField
            label={t('country')}
            value={v.country}
            onChange={(x) => form.patch({ country: x })}
          />
          <TextField
            label={t('passportNumber')}
            hint={data?.passport ? t('passportFiled', { masked: data.passport.masked }) : undefined}
            value={v.passportNumber}
            onChange={(x) => form.patch({ passportNumber: x.toUpperCase().slice(0, 20) })}
          />
          <TextField
            label={t('passportExpiry')}
            type="date"
            min={flow.today}
            today={flow.today}
            value={v.passportExpiry}
            onChange={(x) => form.patch({ passportExpiry: x })}
          />
        </>
      )}
      <FormSignPanel kind="pf_declaration" itemKey="pf_declaration" saveFirst={save} />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ nominations

interface NominationState {
  nominees: NomineeRow[];
  pension: Record<string, { on: boolean; residing: boolean | null; place: string }>;
}

export function PfNominationSection() {
  const t = useT('s.pfNomination');
  const flow = useFlow();
  const form = useSectionForm<NominationState>(
    'pf_nomination',
    (d) => {
      const x = d as { nominees: Rec[]; pension: Rec[]; family: FamilyOption[] };
      const pension: NominationState['pension'] = {};
      for (const m of x.pension) {
        const match = x.family.find((f) => f.fullName === m.fullName && f.relation === m.relation);
        if (match) pension[match.id] = { on: true, residing: null, place: '' };
      }
      return { nominees: x.nominees.map((n) => nomineeFrom(n, x.family)), pension };
    },
    { nominees: [], pension: {} },
  );
  const data = form.view?.data as { family: FamilyOption[]; minorAgeYears: number } | undefined;
  const family = data?.family ?? [];
  const save = async () => {
    await form.save({
      nominees: form.value.nominees
        .filter((n) => n.familyId || n.fullName.trim() !== '')
        .map(nomineePayload),
      pension: family
        .filter((m) => form.value.pension[m.id]?.on)
        .map((m) => ({ fullName: m.fullName, relation: m.relation, dateOfBirth: m.dateOfBirth })),
    });
  };
  return (
    <SectionCard
      itemKey="pf_nomination"
      title={t('title')}
      description={t('why')}
      onSave={save}
      hideActions
    >
      <NomineeEditor
        rows={form.value.nominees}
        setRows={(rows) => form.setValue({ ...form.value, nominees: rows })}
        family={family}
        minorAge={data?.minorAgeYears ?? 18}
        today={flow.today}
      />
      <h3 className="text-headline">{t('pensionTitle')}</h3>
      <p className="text-callout text-text-2">{t('pensionWhy')}</p>
      <FamilyMembersEditor
        family={family}
        value={form.value.pension}
        onChange={(pension) => form.setValue({ ...form.value, pension })}
      />
      <FormSignPanel kind="pf_nomination" itemKey="pf_nomination" saveFirst={save} />
    </SectionCard>
  );
}

export function GratuityNominationSection() {
  const t = useT('s.gratuityNomination');
  const flow = useFlow();
  const form = useSectionForm<{ nominees: NomineeRow[] }>(
    'gratuity_nomination',
    (d) => {
      const x = d as { nominees: Rec[]; family: FamilyOption[] };
      return { nominees: (x.nominees ?? []).map((n) => nomineeFrom(n, x.family ?? [])) };
    },
    { nominees: [] },
  );
  const data = form.view?.data as { family: FamilyOption[]; minorAgeYears: number } | undefined;
  const save = () =>
    form.save({
      nominees: form.value.nominees
        .filter((n) => n.familyId || n.fullName.trim() !== '')
        .map(nomineePayload),
    });
  return (
    <SectionCard
      itemKey="gratuity_nomination"
      title={t('title')}
      description={t('why')}
      onSave={save}
      hideActions
    >
      <NomineeEditor
        rows={form.value.nominees}
        setRows={(rows) => form.setValue({ nominees: rows })}
        family={data?.family ?? []}
        minorAge={data?.minorAgeYears ?? 18}
        today={flow.today}
      />
      <FormSignPanel kind="gratuity_nomination" itemKey="gratuity_nomination" saveFirst={save} />
    </SectionCard>
  );
}

export function EsiDeclarationSection() {
  const t = useT('s.esiDeclaration');
  const form = useSectionForm<{ previousEmployer: string; members: NominationState['pension'] }>(
    'esi_declaration',
    (d) => {
      const x = d as { previousEmployer: string | null; members: Rec[]; family: FamilyOption[] };
      const members: NominationState['pension'] = {};
      for (const m of x.members) {
        const match = x.family.find((f) => f.fullName === m.fullName && f.relation === m.relation);
        if (match)
          members[match.id] = {
            on: true,
            residing: (m.residingWithMember as boolean | null) ?? null,
            place: str(m.residence as string),
          };
      }
      return { previousEmployer: str(x.previousEmployer), members };
    },
    { previousEmployer: '', members: {} },
  );
  const data = form.view?.data as { family: FamilyOption[]; esicOnFile: boolean } | undefined;
  const family = data?.family ?? [];
  const save = () =>
    form.save({
      previousEmployer: orNull(form.value.previousEmployer),
      members: family
        .filter((m) => form.value.members[m.id]?.on)
        .map((m) => ({
          fullName: m.fullName,
          relation: m.relation,
          dateOfBirth: m.dateOfBirth,
          residingWithMember: form.value.members[m.id]!.residing,
          residence: orNull(form.value.members[m.id]!.place),
        })),
    });
  return (
    <SectionCard
      itemKey="esi_declaration"
      title={t('title')}
      description={t('why')}
      onSave={save}
      hideActions
    >
      <Banner tone="info" title={t('appliesTitle')}>
        {t('appliesBody')}
      </Banner>
      <TextField
        label={t('previousEmployer')}
        value={form.value.previousEmployer}
        onChange={(x) => form.patch({ previousEmployer: x })}
        optional
      />
      <h3 className="text-headline">{t('familyTitle')}</h3>
      <FamilyMembersEditor
        family={family}
        value={form.value.members}
        onChange={(members) => form.patch({ members })}
        residence
      />
      <FormSignPanel kind="esi_declaration" itemKey="esi_declaration" saveFirst={save} />
    </SectionCard>
  );
}
