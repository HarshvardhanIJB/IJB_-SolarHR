'use client';

import {
  birthDateStart,
  Banner,
  Button,
  Checkbox,
  ConfirmDialog,
  DatePicker,
  DescriptionList,
  Field,
  IconButton,
  Input,
  Select,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { RECORD_COLUMNS, RecordSection } from '../org/record-section';
import { EMAIL, isMobile, PINCODE, useFormState, type FormRules } from './form';
import { EditSheet } from './edit-sheet';
import { useErrorText, useLooseT, type FullProfile } from './hooks';

type Section = 'family' | 'emergency' | 'education' | 'experience';
type NominationType = 'pf' | 'gratuity' | 'insurance';

const dash = <span className="text-text-2">—</span>;
const show = (value: string | null | undefined) => (value ? value : dash);

/** Profile: personal, contact, addresses, family, nominees, emergency contacts, education, experience. */
export function ProfileTab({ personId, profile }: { personId: string; profile: FullProfile }) {
  const manage = profile.access.manageProfile;
  return (
    <div>
      <PersonalCard personId={personId} profile={profile} manage={manage} />
      <AddressesCard personId={personId} profile={profile} manage={manage} />
      <ListCard section="family" personId={personId} manage={manage} rows={profile.family} />
      <NomineesCard personId={personId} profile={profile} manage={manage} />
      <ListCard
        section="emergency"
        personId={personId}
        manage={manage}
        rows={profile.emergencyContacts}
      />
      <ListCard section="education" personId={personId} manage={manage} rows={profile.education} />
      <ListCard
        section="experience"
        personId={personId}
        manage={manage}
        rows={profile.experience}
      />
    </div>
  );
}

function useSave() {
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [failure, setFailure] = useState<string | null>(null);
  const t = useTranslations('people.common');
  return {
    failure,
    clear: () => setFailure(null),
    run: async (work: () => Promise<unknown>, done: () => void) => {
      setFailure(null);
      try {
        await work();
        toast({ title: t('saved'), tone: 'positive' });
        done();
        void utils.people.profile.invalidate();
        void utils.people.directory.invalidate();
      } catch (error) {
        setFailure(errorText(error));
      }
    },
  };
}

/* ------------------------------------------------------------------------------- Personal */
const GENDERS = ['female', 'male', 'other', 'undisclosed'] as const;
const MARITAL = ['single', 'married', 'divorced', 'widowed', 'undisclosed'] as const;
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
const NONE = '__none__';

function PersonalCard({
  personId,
  profile,
  manage,
}: {
  personId: string;
  profile: FullProfile;
  manage: boolean;
}) {
  const t = useTranslations('people.profile');
  const tc = useTranslations('people.common');
  const [editing, setEditing] = useState(false);
  const d = profile.details;
  return (
    <RecordSection
      title={t('personal')}
      action={
        manage ? (
          <Button size="sm" leading={<Pencil />} onClick={() => setEditing(true)}>
            {tc('edit')}
            <span className="sr-only"> {t('personal')}</span>
          </Button>
        ) : undefined
      }
    >
      <DescriptionList
        columns={2}
        className={RECORD_COLUMNS}
        items={[
          { label: t('fullName'), value: profile.summary.fullName },
          { label: t('preferredName'), value: show(d?.preferredName) },
          {
            label: t('dateOfBirth'),
            value: d?.dateOfBirth ? <span className="num">{formatDate(d.dateOfBirth)}</span> : dash,
          },
          { label: t('gender'), value: d?.gender ? t(`genders.${d.gender}` as never) : dash },
          {
            label: t('maritalStatus'),
            value: d?.maritalStatus ? t(`marital.${d.maritalStatus}` as never) : dash,
          },
          { label: t('bloodGroup'), value: show(d?.bloodGroup) },
          { label: t('nationality'), value: show(d?.nationality) },
          { label: t('workEmail'), value: show(profile.summary.workEmail) },
          {
            label: t('phone'),
            value: profile.summary.phone ? (
              <span className="num">{profile.summary.phone}</span>
            ) : (
              dash
            ),
          },
          { label: t('personalEmail'), value: show(d?.personalEmail) },
          {
            label: t('alternatePhone'),
            value: d?.alternatePhone ? <span className="num">{d.alternatePhone}</span> : dash,
          },
        ]}
      />
      {manage && (
        <DetailsSheet
          open={editing}
          onOpenChange={setEditing}
          personId={personId}
          profile={profile}
        />
      )}
    </RecordSection>
  );
}

function DetailsSheet({
  open,
  onOpenChange,
  personId,
  profile,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  personId: string;
  profile: FullProfile;
}) {
  const orgToday = useOrgToday();
  const t = useTranslations('people.profile');
  const save = useSave();
  const mutation = trpc.people.profile.updateDetails.useMutation();
  const d = profile.details;
  const initial = {
    preferredName: d?.preferredName ?? '',
    dateOfBirth: d?.dateOfBirth ?? '',
    gender: d?.gender ?? NONE,
    maritalStatus: d?.maritalStatus ?? NONE,
    bloodGroup: d?.bloodGroup ?? NONE,
    nationality: d?.nationality ?? '',
    personalEmail: d?.personalEmail ?? '',
    alternatePhone: d?.alternatePhone ?? '',
    workEmail: profile.summary.workEmail ?? '',
    phone:
      profile.summary.phone && !profile.summary.phone.includes('•') ? profile.summary.phone : '',
  };
  const form = useFormState(initial, {
    personalEmail: (v) => (!v || EMAIL.test(v.trim()) ? undefined : 'badEmail'),
    workEmail: (v) => (!v || EMAIL.test(v.trim()) ? undefined : 'badEmail'),
    phone: (v) => (!v || isMobile(v) ? undefined : 'badPhone'),
    alternatePhone: (v) => (!v || isMobile(v) ? undefined : 'badPhone'),
  });
  const err = (key: keyof typeof initial) => {
    const message = form.error(key);
    return message ? t(`errors.${message}` as never) : undefined;
  };
  const choice = (v: string) => (v === NONE ? null : v);
  const submit = () => {
    if (!form.attempt()) return;
    void save.run(
      () =>
        mutation.mutateAsync({
          personId,
          values: {
            preferredName: form.values.preferredName,
            dateOfBirth: form.values.dateOfBirth || null,
            gender: choice(form.values.gender),
            maritalStatus: choice(form.values.maritalStatus),
            bloodGroup: choice(form.values.bloodGroup),
            nationality: form.values.nationality,
            personalEmail: form.values.personalEmail || null,
            alternatePhone: form.values.alternatePhone || null,
            workEmail: form.values.workEmail || null,
            // A masked phone (no contact permission) is never sent back.
            ...(initial.phone || form.values.phone ? { phone: form.values.phone || null } : {}),
          },
        }),
      () => onOpenChange(false),
    );
  };
  const options = (list: readonly string[], key: string) => [
    { value: NONE, label: t('notSet') },
    ...list.map((value) => ({ value, label: key ? t(`${key}.${value}` as never) : value })),
  ];
  return (
    <EditSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('editPersonal')}
      onSubmit={submit}
      saving={mutation.isPending}
      failure={save.failure}
    >
      <Field label={t('preferredName')} optionalLabel={t('optional')}>
        <Input
          value={form.values.preferredName}
          onChange={(e) => form.set('preferredName', e.target.value)}
        />
      </Field>
      <Field label={t('dateOfBirth')} optionalLabel={t('optional')}>
        <DatePicker
          openOn={birthDateStart(orgToday)}
          max={orgToday}
          value={form.values.dateOfBirth || null}
          onValueChange={(v) => form.set('dateOfBirth', v ?? '')}
        />
      </Field>
      <Field label={t('gender')}>
        <Select
          value={form.values.gender}
          onValueChange={(v) => form.set('gender', v)}
          options={options(GENDERS, 'genders')}
        />
      </Field>
      <Field label={t('maritalStatus')}>
        <Select
          value={form.values.maritalStatus}
          onValueChange={(v) => form.set('maritalStatus', v)}
          options={options(MARITAL, 'marital')}
        />
      </Field>
      <Field label={t('bloodGroup')}>
        <Select
          value={form.values.bloodGroup}
          onValueChange={(v) => form.set('bloodGroup', v)}
          options={options(BLOOD, '')}
        />
      </Field>
      <Field label={t('nationality')} optionalLabel={t('optional')}>
        <Input
          value={form.values.nationality}
          onChange={(e) => form.set('nationality', e.target.value)}
        />
      </Field>
      <Field label={t('workEmail')} error={err('workEmail')}>
        <Input
          type="email"
          value={form.values.workEmail}
          onChange={(e) => form.set('workEmail', e.target.value)}
        />
      </Field>
      <Field label={t('phone')} hint={t('phoneHint')} error={err('phone')}>
        <Input
          inputMode="tel"
          value={form.values.phone}
          onChange={(e) => form.set('phone', e.target.value)}
        />
      </Field>
      <Field label={t('personalEmail')} error={err('personalEmail')}>
        <Input
          type="email"
          value={form.values.personalEmail}
          onChange={(e) => form.set('personalEmail', e.target.value)}
        />
      </Field>
      <Field label={t('alternatePhone')} error={err('alternatePhone')}>
        <Input
          inputMode="tel"
          value={form.values.alternatePhone}
          onChange={(e) => form.set('alternatePhone', e.target.value)}
        />
      </Field>
    </EditSheet>
  );
}

/* ------------------------------------------------------------------------------ Addresses */
const STATES = [
  'AP',
  'AR',
  'AS',
  'BR',
  'CG',
  'GA',
  'GJ',
  'HR',
  'HP',
  'JH',
  'KA',
  'KL',
  'MP',
  'MH',
  'MN',
  'ML',
  'MZ',
  'NL',
  'OD',
  'PB',
  'RJ',
  'SK',
  'TN',
  'TS',
  'TR',
  'UP',
  'UK',
  'WB',
  'AN',
  'CH',
  'DN',
  'DL',
  'JK',
  'LA',
  'LD',
  'PY',
];

function AddressesCard({
  personId,
  profile,
  manage,
}: {
  personId: string;
  profile: FullProfile;
  manage: boolean;
}) {
  const t = useTranslations('people.profile');
  const tc = useTranslations('people.common');
  const [editing, setEditing] = useState<'current' | 'permanent' | null>(null);
  return (
    <RecordSection title={t('addresses')} subtitle={t('addressesHint')}>
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {(['current', 'permanent'] as const).map((kind) => {
          const row = profile.addresses.find((a) => a.kind === kind);
          return (
            <div key={kind} className="flex min-w-0 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-callout font-medium text-text-2">{t(`address.${kind}`)}</h4>
                {manage && (
                  <Button
                    size="sm"
                    leading={row ? <Pencil /> : <Plus />}
                    onClick={() => setEditing(kind)}
                  >
                    {row ? tc('edit') : tc('add')}
                    <span className="sr-only"> {t(`address.${kind}`)}</span>
                  </Button>
                )}
              </div>
              {row ? (
                <address className="text-body not-italic">
                  {row.line1}
                  {row.line2 ? <>, {row.line2}</> : null}
                  <br />
                  {row.city}, {row.stateCode} <span className="num">{row.pincode}</span>
                  <span className="mt-1 block text-callout text-text-2">
                    {t('since', { date: formatDate(row.effectiveFrom) })}
                  </span>
                </address>
              ) : (
                <p className="text-body text-text-2">{t('noAddress')}</p>
              )}
            </div>
          );
        })}
      </div>
      {profile.addressHistory.length > 0 && (
        <details className="mt-4 text-callout">
          <summary className="cursor-pointer rounded-control py-1 font-medium text-text-2">
            {t('addressHistory', { count: profile.addressHistory.length })}
          </summary>
          <ul className="mt-2 flex flex-col gap-1 text-text-2">
            {profile.addressHistory.map((row) => (
              <li key={row.id}>
                {t(`address.${row.kind}`)}: {row.line1}, {row.city}{' '}
                <span className="num">{row.pincode}</span> ·{' '}
                <span className="num">
                  {formatDate(row.effectiveFrom)}
                  {row.effectiveTo ? ` → ${formatDate(row.effectiveTo)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {manage && editing && (
        <AddressSheet
          key={editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          personId={personId}
          kind={editing}
          current={profile.addresses.find((a) => a.kind === editing)}
        />
      )}
    </RecordSection>
  );
}

function AddressSheet({
  open,
  onOpenChange,
  personId,
  kind,
  current,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  personId: string;
  kind: 'current' | 'permanent';
  current: FullProfile['addresses'][number] | undefined;
}) {
  const orgToday = useOrgToday();
  const t = useTranslations('people.profile');
  const save = useSave();
  const mutation = trpc.people.profile.setAddress.useMutation();
  const form = useFormState(
    {
      line1: current?.line1 ?? '',
      line2: current?.line2 ?? '',
      city: current?.city ?? '',
      stateCode: current?.stateCode ?? '',
      pincode: current?.pincode ?? '',
      effectiveFrom: orgToday,
    },
    {
      line1: (v) => (v.trim() ? undefined : 'required'),
      city: (v) => (v.trim() ? undefined : 'required'),
      stateCode: (v) => (v ? undefined : 'required'),
      pincode: (v) => (PINCODE.test(v.trim()) ? undefined : 'badPincode'),
    },
  );
  const err = (key: 'line1' | 'city' | 'stateCode' | 'pincode') => {
    const message = form.error(key);
    return message ? t(`errors.${message}` as never) : undefined;
  };
  const submit = () => {
    if (!form.attempt()) return;
    void save.run(
      () =>
        mutation.mutateAsync({
          personId,
          values: { kind, ...form.values, line2: form.values.line2 || null },
        }),
      () => onOpenChange(false),
    );
  };
  return (
    <EditSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t(`editAddress.${kind}`)}
      description={t('addressNote')}
      onSubmit={submit}
      saving={mutation.isPending}
      failure={save.failure}
    >
      <Field label={t('line1')} required error={err('line1')}>
        <Input value={form.values.line1} onChange={(e) => form.set('line1', e.target.value)} />
      </Field>
      <Field label={t('line2')} optionalLabel={t('optional')}>
        <Input value={form.values.line2} onChange={(e) => form.set('line2', e.target.value)} />
      </Field>
      <Field label={t('city')} required error={err('city')}>
        <Input value={form.values.city} onChange={(e) => form.set('city', e.target.value)} />
      </Field>
      <Field label={t('state')} required error={err('stateCode')}>
        <Select
          value={form.values.stateCode}
          onValueChange={(v) => form.set('stateCode', v)}
          placeholder={t('choose')}
          options={STATES.map((code) => ({ value: code, label: code }))}
        />
      </Field>
      <Field label={t('pincode')} required error={err('pincode')}>
        <Input
          inputMode="numeric"
          maxLength={6}
          value={form.values.pincode}
          onChange={(e) => form.set('pincode', e.target.value)}
        />
      </Field>
      <Field label={t('effectiveFrom')} required hint={t('effectiveHint')}>
        <DatePicker
          clearable={false}
          value={form.values.effectiveFrom}
          onValueChange={(v) => form.set('effectiveFrom', v ?? orgToday)}
        />
      </Field>
    </EditSheet>
  );
}

/* ------------------------------------------------------------------------------- Nominees */
type Nominee = { fullName: string; relation: string; dateOfBirth: string; share: string };

/** Share typed as a percentage with up to two decimals → basis points, or null when not a share. */
function toBp(share: string): number | null {
  const text = share.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) return null;
  const bp = Math.round(Number(text) * 100);
  return bp >= 1 && bp <= 10000 ? bp : null;
}

function NomineesCard({
  personId,
  profile,
  manage,
}: {
  personId: string;
  profile: FullProfile;
  manage: boolean;
}) {
  const t = useTranslations('people.nominees');
  const tc = useTranslations('people.common');
  const [editing, setEditing] = useState<NominationType | null>(null);
  return (
    <RecordSection title={t('title')} subtitle={t('subtitle')}>
      <div className="grid gap-x-6 gap-y-5 xl:grid-cols-3">
        {(['pf', 'gratuity', 'insurance'] as const).map((type) => {
          const rows = profile.nominations[type];
          return (
            <div key={type} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-callout font-medium text-text-2">{t(`types.${type}`)}</h4>
                {manage && (
                  <Button
                    size="sm"
                    leading={rows.length ? <Pencil /> : <Plus />}
                    onClick={() => setEditing(type)}
                  >
                    {rows.length ? tc('edit') : tc('add')}
                    <span className="sr-only"> {t(`types.${type}`)}</span>
                  </Button>
                )}
              </div>
              {rows.length === 0 ? (
                <p className="text-body text-text-2">{t('none')}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {rows.map((row) => (
                    <li key={row.id} className="flex items-center justify-between gap-3 text-body">
                      <span className="min-w-0 truncate">
                        {row.fullName} <span className="text-text-2">· {row.relation}</span>
                      </span>
                      <span className="num">{(row.shareBp / 100).toFixed(2)}%</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
      {manage && editing && (
        <NominationSheet
          key={editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          personId={personId}
          type={editing}
          rows={profile.nominations[editing]}
          family={profile.family}
        />
      )}
    </RecordSection>
  );
}

function NominationSheet({
  open,
  onOpenChange,
  personId,
  type,
  rows,
  family,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  personId: string;
  type: NominationType;
  rows: FullProfile['nominations'][NominationType];
  family: FullProfile['family'];
}) {
  const orgToday = useOrgToday();
  const t = useTranslations('people.nominees');
  const save = useSave();
  const mutation = trpc.people.profile.saveNomination.useMutation();
  const [list, setList] = useState<Nominee[]>(
    rows.length > 0
      ? rows.map((row) => ({
          fullName: row.fullName,
          relation: row.relation,
          dateOfBirth: row.dateOfBirth ?? '',
          share: (row.shareBp / 100).toString(),
        }))
      : [{ fullName: '', relation: '', dateOfBirth: '', share: '100' }],
  );
  const [effectiveFrom, setEffectiveFrom] = useState(orgToday);
  const [attempted, setAttempted] = useState(false);
  const shares = list.map((row) => toBp(row.share));
  const total = shares.reduce<number>((sum, bp) => sum + (bp ?? 0), 0);
  const complete = list.every((row) => row.fullName.trim() && row.relation.trim());
  const totalOk = total === 10000 && shares.every((bp) => bp !== null);
  const update = (index: number, patch: Partial<Nominee>) =>
    setList((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const submit = () => {
    setAttempted(true);
    if (list.length > 0 && (!totalOk || !complete)) return;
    void save.run(
      () =>
        mutation.mutateAsync({
          personId,
          values: {
            nominationType: type,
            effectiveFrom,
            nominees: list.map((row, i) => ({
              fullName: row.fullName,
              relation: row.relation,
              dateOfBirth: row.dateOfBirth || null,
              shareBp: shares[i],
            })),
          },
        }),
      () => onOpenChange(false),
    );
  };
  return (
    <EditSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t('edit', { type: t(`types.${type}`) })}
      description={t('editHint')}
      onSubmit={submit}
      saving={mutation.isPending}
      failure={save.failure}
    >
      <ul className="flex flex-col gap-4">
        {list.map((row, index) => (
          <li key={index} className="flex flex-col gap-3 rounded-card border border-border p-4">
            <div className="flex items-center justify-between">
              <span className="text-callout font-medium">
                {t('nominee', { number: index + 1 })}
              </span>
              <IconButton
                size="sm"
                label={t('removeNominee', { number: index + 1 })}
                icon={<Trash2 />}
                onClick={() => setList((c) => c.filter((_, i) => i !== index))}
              />
            </div>
            {family.length > 0 && (
              <Field label={t('fromFamily')} optionalLabel={t('optional')}>
                <Select
                  value=""
                  placeholder={t('choose')}
                  onValueChange={(id) => {
                    const member = family.find((f) => f.id === id);
                    if (member)
                      update(index, {
                        fullName: member.fullName,
                        relation: member.relation,
                        dateOfBirth: member.dateOfBirth ?? '',
                      });
                  }}
                  options={family.map((f) => ({
                    value: f.id,
                    label: `${f.fullName} · ${f.relation}`,
                  }))}
                />
              </Field>
            )}
            <Field
              label={t('name')}
              required
              error={attempted && !row.fullName.trim() ? t('errors.required') : undefined}
            >
              <Input
                value={row.fullName}
                onChange={(e) => update(index, { fullName: e.target.value })}
              />
            </Field>
            <Field
              label={t('relation')}
              required
              error={attempted && !row.relation.trim() ? t('errors.required') : undefined}
            >
              <Input
                value={row.relation}
                onChange={(e) => update(index, { relation: e.target.value })}
              />
            </Field>
            <Field
              label={t('share')}
              required
              error={
                row.share !== '' && toBp(row.share) === null ? t('errors.badShare') : undefined
              }
              hint={t('shareHint')}
            >
              <Input
                inputMode="decimal"
                value={row.share}
                onChange={(e) => update(index, { share: e.target.value })}
              />
            </Field>
          </li>
        ))}
      </ul>
      <Button
        leading={<Plus />}
        onClick={() =>
          setList((c) => [...c, { fullName: '', relation: '', dateOfBirth: '', share: '' }])
        }
      >
        {t('addNominee')}
      </Button>
      {list.length > 0 && (
        <div role="status" aria-live="polite">
          <Banner
            tone={totalOk ? 'positive' : 'warning'}
            title={t('total', { total: (total / 100).toFixed(2) })}
          >
            {totalOk ? t('totalOk') : t('totalMust')}
          </Banner>
        </div>
      )}
      <Field label={t('effectiveFrom')} required>
        <DatePicker
          clearable={false}
          value={effectiveFrom}
          onValueChange={(v) => setEffectiveFrom(v ?? orgToday)}
        />
      </Field>
    </EditSheet>
  );
}

/* ----------------------------------------------------------------------------- List cards */
type ListRow = Record<string, unknown> & { id: string };

function ListCard({
  section,
  personId,
  manage,
  rows,
}: {
  section: Section;
  personId: string;
  manage: boolean;
  rows: ListRow[];
}) {
  const t = useLooseT(`people.${section}`);
  const tc = useTranslations('people.common');
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  const [editing, setEditing] = useState<ListRow | 'new' | null>(null);
  const [removing, setRemoving] = useState<ListRow | null>(null);
  const remove = trpc.people.profile.removeRow.useMutation({
    onSuccess: () => {
      setRemoving(null);
      toast({ title: tc('saved'), tone: 'positive' });
      void utils.people.profile.invalidate();
      void utils.people.directory.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const line = (row: ListRow): { title: string; body: string; badge?: string } => {
    const s = (key: string) => String(row[key] ?? '');
    switch (section) {
      case 'family':
        return {
          title: s('fullName'),
          body: [s('relation'), row.dateOfBirth ? formatDate(s('dateOfBirth')) : '']
            .filter(Boolean)
            .join(' · '),
          ...(row.isDependent ? { badge: t('dependent') } : {}),
        };
      case 'emergency':
        return { title: s('fullName'), body: `${s('relation')} · ${s('phone')}` };
      case 'education':
        return {
          title: s('qualification'),
          body: [s('institution'), row.yearOfPassing ? s('yearOfPassing') : '']
            .filter(Boolean)
            .join(' · '),
        };
      case 'experience':
        return {
          title: `${s('designation')} · ${s('employer')}`,
          body: `${formatDate(s('fromDate'))} → ${row.toDate ? formatDate(s('toDate')) : tc('present')}`,
        };
    }
  };
  return (
    <RecordSection
      title={t('title')}
      subtitle={t('subtitle')}
      action={
        manage ? (
          <Button size="sm" leading={<Plus />} onClick={() => setEditing('new')}>
            {tc('add')}
            <span className="sr-only"> {t('title')}</span>
          </Button>
        ) : undefined
      }
    >
      {rows.length === 0 ? (
        <p className="text-body text-text-2">{t('none')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((row) => {
            const info = line(row);
            return (
              <li key={row.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body font-medium">{info.title}</p>
                  <p className="truncate text-callout text-text-2">{info.body}</p>
                </div>
                {info.badge && (
                  <span className="shrink-0 text-callout text-text-2">{info.badge}</span>
                )}
                {manage && (
                  <>
                    <IconButton
                      size="sm"
                      label={tc('editItem', { name: info.title })}
                      icon={<Pencil />}
                      onClick={() => setEditing(row)}
                    />
                    <IconButton
                      size="sm"
                      label={tc('removeItem', { name: info.title })}
                      icon={<Trash2 />}
                      onClick={() => setRemoving(row)}
                    />
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {manage && editing && (
        <RowSheet
          key={editing === 'new' ? 'new' : editing.id}
          section={section}
          personId={personId}
          row={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={tc('removeTitle')}
        description={tc('removeBody', { name: removing ? line(removing).title : '' })}
        confirmLabel={tc('remove')}
        destructive
        onConfirm={() => removing && remove.mutate({ personId, section, rowId: removing.id })}
      />
    </RecordSection>
  );
}

const LEVELS = [
  'secondary',
  'higher_secondary',
  'diploma',
  'graduate',
  'post_graduate',
  'doctorate',
  'other',
] as const;

function RowSheet({
  section,
  personId,
  row,
  onClose,
}: {
  section: Section;
  personId: string;
  row: ListRow | null;
  onClose: () => void;
}) {
  const orgToday = useOrgToday();
  const t = useLooseT(`people.${section}`);
  const save = useSave();
  const mutation = trpc.people.profile.saveRow.useMutation();
  const s = (key: string) => String(row?.[key] ?? '');
  const initial = {
    relation: s('relation'),
    fullName: s('fullName'),
    dateOfBirth: s('dateOfBirth'),
    isDependent: Boolean(row?.isDependent),
    phone: s('phone'),
    alternatePhone: s('alternatePhone'),
    level: s('level') || 'graduate',
    qualification: s('qualification'),
    institution: s('institution'),
    boardOrUniversity: s('boardOrUniversity'),
    yearOfPassing: s('yearOfPassing'),
    result: s('result'),
    employer: s('employer'),
    designation: s('designation'),
    fromDate: s('fromDate'),
    toDate: s('toDate'),
    reasonForLeaving: s('reasonForLeaving'),
  };
  const need = (v: string) => (v.trim() ? undefined : 'required');
  const rules: FormRules<typeof initial> = {
    alternatePhone: (v) => (!v || isMobile(v) ? undefined : 'badPhone'),
  };
  if (section === 'family' || section === 'emergency') {
    rules.relation = need;
    rules.fullName = need;
  }
  if (section === 'emergency') rules.phone = (v) => (isMobile(v) ? undefined : 'badPhone');
  if (section === 'education') {
    rules.qualification = need;
    rules.institution = need;
    rules.yearOfPassing = (v) =>
      !v || (/^\d{4}$/.test(v) && Number(v) >= 1950 && Number(v) <= 2100) ? undefined : 'badYear';
  }
  if (section === 'experience') {
    rules.employer = need;
    rules.designation = need;
    rules.fromDate = need;
    rules.toDate = (v, all) => (v && all.fromDate && v < all.fromDate ? 'badRange' : undefined);
  }
  const form = useFormState(initial, rules);
  const err = (key: keyof typeof initial) => {
    const message = form.error(key);
    return message ? t(`errors.${message}`) : undefined;
  };
  const v = form.values;
  const values = (): Record<string, unknown> => {
    switch (section) {
      case 'family':
        return {
          relation: v.relation,
          fullName: v.fullName,
          dateOfBirth: v.dateOfBirth || null,
          isDependent: v.isDependent,
        };
      case 'emergency':
        return {
          relation: v.relation,
          fullName: v.fullName,
          phone: v.phone,
          alternatePhone: v.alternatePhone || null,
          priority: 1,
        };
      case 'education':
        return {
          level: v.level,
          qualification: v.qualification,
          institution: v.institution,
          boardOrUniversity: v.boardOrUniversity,
          yearOfPassing: v.yearOfPassing ? Number(v.yearOfPassing) : null,
          result: v.result,
        };
      case 'experience':
        return {
          employer: v.employer,
          designation: v.designation,
          fromDate: v.fromDate,
          toDate: v.toDate || null,
          reasonForLeaving: v.reasonForLeaving,
        };
    }
  };
  const submit = () => {
    if (!form.attempt()) return;
    void save.run(
      () =>
        mutation.mutateAsync({
          personId,
          section,
          values: { ...(row ? { id: row.id } : {}), ...values() },
        }),
      onClose,
    );
  };
  return (
    <EditSheet
      open
      onOpenChange={(open) => !open && onClose()}
      title={row ? t('editTitle') : t('addTitle')}
      onSubmit={submit}
      saving={mutation.isPending}
      failure={save.failure}
    >
      {(section === 'family' || section === 'emergency') && (
        <>
          <Field label={t('name')} required error={err('fullName')}>
            <Input value={v.fullName} onChange={(e) => form.set('fullName', e.target.value)} />
          </Field>
          <Field label={t('relation')} required error={err('relation')}>
            <Input value={v.relation} onChange={(e) => form.set('relation', e.target.value)} />
          </Field>
        </>
      )}
      {section === 'family' && (
        <>
          <Field label={t('dateOfBirth')} optionalLabel={t('optional')}>
            <DatePicker
              openOn={birthDateStart(orgToday)}
              max={orgToday}
              value={v.dateOfBirth || null}
              onValueChange={(d) => form.set('dateOfBirth', d ?? '')}
            />
          </Field>
          <Checkbox
            checked={v.isDependent}
            onCheckedChange={(c) => form.set('isDependent', c === true)}
            label={t('dependent')}
          />
        </>
      )}
      {section === 'emergency' && (
        <>
          <Field label={t('phone')} required error={err('phone')}>
            <Input
              inputMode="tel"
              value={v.phone}
              onChange={(e) => form.set('phone', e.target.value)}
            />
          </Field>
          <Field
            label={t('alternatePhone')}
            optionalLabel={t('optional')}
            error={err('alternatePhone')}
          >
            <Input
              inputMode="tel"
              value={v.alternatePhone}
              onChange={(e) => form.set('alternatePhone', e.target.value)}
            />
          </Field>
        </>
      )}
      {section === 'education' && (
        <>
          <Field label={t('level')} required>
            <Select
              value={v.level}
              onValueChange={(x) => form.set('level', x)}
              options={LEVELS.map((l) => ({ value: l, label: t(`levels.${l}` as never) }))}
            />
          </Field>
          <Field label={t('qualification')} required error={err('qualification')}>
            <Input
              value={v.qualification}
              onChange={(e) => form.set('qualification', e.target.value)}
            />
          </Field>
          <Field label={t('institution')} required error={err('institution')}>
            <Input
              value={v.institution}
              onChange={(e) => form.set('institution', e.target.value)}
            />
          </Field>
          <Field label={t('board')} optionalLabel={t('optional')}>
            <Input
              value={v.boardOrUniversity}
              onChange={(e) => form.set('boardOrUniversity', e.target.value)}
            />
          </Field>
          <Field label={t('year')} optionalLabel={t('optional')} error={err('yearOfPassing')}>
            <Input
              inputMode="numeric"
              maxLength={4}
              value={v.yearOfPassing}
              onChange={(e) => form.set('yearOfPassing', e.target.value)}
            />
          </Field>
          <Field label={t('result')} optionalLabel={t('optional')}>
            <Input value={v.result} onChange={(e) => form.set('result', e.target.value)} />
          </Field>
        </>
      )}
      {section === 'experience' && (
        <>
          <Field label={t('employer')} required error={err('employer')}>
            <Input value={v.employer} onChange={(e) => form.set('employer', e.target.value)} />
          </Field>
          <Field label={t('designation')} required error={err('designation')}>
            <Input
              value={v.designation}
              onChange={(e) => form.set('designation', e.target.value)}
            />
          </Field>
          <Field label={t('from')} required error={err('fromDate')}>
            <DatePicker
              value={v.fromDate || null}
              onValueChange={(d) => form.set('fromDate', d ?? '')}
            />
          </Field>
          <Field label={t('to')} optionalLabel={t('optional')} error={err('toDate')}>
            <DatePicker
              value={v.toDate || null}
              onValueChange={(d) => form.set('toDate', d ?? '')}
            />
          </Field>
          <Field label={t('reason')} optionalLabel={t('optional')}>
            <Input
              value={v.reasonForLeaving}
              onChange={(e) => form.set('reasonForLeaving', e.target.value)}
            />
          </Field>
        </>
      )}
    </EditSheet>
  );
}
