'use client';

import { birthDateStart, Button, Card, Banner, formatDate } from '@solarhr/ui';
import { useState } from 'react';
import {
  ConsentRow,
  NoteField,
  Repeater,
  SectionCard,
  SelectField,
  TextField,
  YesNoField,
} from './fields';
import { useFlow } from './flow';
import { useT } from './hooks';
import { orNull, str, useSectionForm } from './section-form';

/*
 * The plain sections of the person's record. Each is a form in a card; "save and continue" writes it
 * through the people module on the server and sends the item for checking.
 */

type Rec = Record<string, unknown>;
const rows = (data: unknown): Rec[] => ((data as { rows?: Rec[] } | null)?.rows ?? []) as Rec[];

const RELATIONS = ['spouse', 'child', 'father', 'mother', 'brother', 'sister', 'other'] as const;

function useRelationOptions() {
  const t = useT('relation');
  return RELATIONS.map((r) => ({ value: r, label: t(r) }));
}

// ------------------------------------------------------------------------------------ personal

interface PersonalState {
  preferredName: string;
  dateOfBirth: string;
  gender: string;
  maritalStatus: string;
  dateOfMarriage: string;
  bloodGroup: string;
  nationality: string;
  personalEmail: string;
  alternatePhone: string;
  firstJob: boolean | null;
}
const personalBlank: PersonalState = {
  preferredName: '',
  dateOfBirth: '',
  gender: '',
  maritalStatus: '',
  dateOfMarriage: '',
  bloodGroup: '',
  nationality: 'Indian',
  personalEmail: '',
  alternatePhone: '',
  firstJob: null,
};

export function PersonalSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.personal');
  const f = useT('f');
  const flow = useFlow();
  const form = useSectionForm<PersonalState>(
    'personal',
    (d) => {
      const x = d as Rec;
      return {
        preferredName: str(x.preferredName as string),
        dateOfBirth: str(x.dateOfBirth as string),
        gender: str(x.gender as string),
        maritalStatus: str(x.maritalStatus as string),
        dateOfMarriage: str(x.dateOfMarriage as string),
        bloodGroup: str(x.bloodGroup as string),
        nationality: str(x.nationality as string) || 'Indian',
        personalEmail: str(x.personalEmail as string),
        alternatePhone: str(x.alternatePhone as string),
        firstJob: (x.firstJob as boolean | null) ?? null,
      };
    },
    personalBlank,
  );
  const v = form.value;
  const d = form.view?.data as { fullName?: string; phone?: string | null } | undefined;
  return (
    <SectionCard
      itemKey="personal"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          preferredName: orNull(v.preferredName),
          dateOfBirth: orNull(v.dateOfBirth),
          gender: orNull(v.gender),
          maritalStatus: orNull(v.maritalStatus),
          dateOfMarriage: v.maritalStatus === 'married' ? orNull(v.dateOfMarriage) : null,
          bloodGroup: orNull(v.bloodGroup),
          nationality: orNull(v.nationality),
          personalEmail: orNull(v.personalEmail),
          alternatePhone: orNull(v.alternatePhone),
          firstJob: v.firstJob,
        })
      }
    >
      <div className="grid gap-1 rounded-card bg-surface-2 p-4">
        <p className="text-caption text-text-2">{t('nameOnRecord')}</p>
        <p className="text-headline" data-testid="person-name">
          {d?.fullName ?? ''}
        </p>
        <p className="text-callout text-text-2">{d?.phone ?? ''}</p>
      </div>
      <TextField
        label={f('preferredName')}
        value={v.preferredName}
        onChange={(x) => form.patch({ preferredName: x })}
        optional
      />
      <TextField
        label={f('dateOfBirth')}
        type="date"
        max={flow.today}
        today={flow.today}
        openOn={birthDateStart(flow.today)}
        value={v.dateOfBirth}
        onChange={(x) => form.patch({ dateOfBirth: x })}
        testId="dob"
      />
      <SelectField
        label={f('gender')}
        value={v.gender}
        onChange={(x) => form.patch({ gender: x })}
        options={(['female', 'male', 'other', 'undisclosed'] as const).map((g) => ({
          value: g,
          label: t(`gender.${g}`),
        }))}
      />
      <SelectField
        label={f('maritalStatus')}
        value={v.maritalStatus}
        onChange={(x) => form.patch({ maritalStatus: x })}
        options={(['single', 'married', 'divorced', 'widowed', 'undisclosed'] as const).map(
          (g) => ({ value: g, label: t(`marital.${g}`) }),
        )}
      />
      {v.maritalStatus === 'married' && (
        <TextField
          label={f('dateOfMarriage')}
          type="date"
          max={flow.today}
          today={flow.today}
          value={v.dateOfMarriage}
          onChange={(x) => form.patch({ dateOfMarriage: x })}
          testId="date-of-marriage"
        />
      )}
      <SelectField
        label={f('bloodGroup')}
        value={v.bloodGroup}
        onChange={(x) => form.patch({ bloodGroup: x })}
        options={['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((g) => ({
          value: g,
          label: g,
        }))}
        optional
      />
      <TextField
        label={f('nationality')}
        value={v.nationality}
        onChange={(x) => form.patch({ nationality: x })}
      />
      <TextField
        label={f('personalEmail')}
        type="email"
        inputMode="email"
        value={v.personalEmail}
        onChange={(x) => form.patch({ personalEmail: x })}
        optional
      />
      <TextField
        label={f('alternatePhone')}
        type="tel"
        inputMode="tel"
        value={v.alternatePhone}
        onChange={(x) => form.patch({ alternatePhone: x })}
        optional
      />
      <YesNoField
        label={t('firstJob')}
        hint={t('firstJobHint')}
        value={v.firstJob}
        onChange={(x) => form.patch({ firstJob: x })}
        testId="first-job"
      />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ address

interface AddressPart {
  line1: string;
  line2: string;
  city: string;
  stateCode: string;
  pincode: string;
}
const addressBlank = (): AddressPart => ({
  line1: '',
  line2: '',
  city: '',
  stateCode: '',
  pincode: '',
});
const addressFrom = (a: Rec | null | undefined): AddressPart =>
  a
    ? {
        line1: str(a.line1 as string),
        line2: str(a.line2 as string),
        city: str(a.city as string),
        stateCode: str(a.stateCode as string),
        pincode: str(a.pincode as string),
      }
    : addressBlank();

function AddressFields({
  value,
  onChange,
}: {
  value: AddressPart;
  onChange: (p: Partial<AddressPart>) => void;
}) {
  const f = useT('f');
  return (
    <>
      <TextField
        label={f('line1')}
        value={value.line1}
        onChange={(x) => onChange({ line1: x })}
        autoComplete="address-line1"
      />
      <TextField
        label={f('line2')}
        value={value.line2}
        onChange={(x) => onChange({ line2: x })}
        optional
      />
      <TextField label={f('city')} value={value.city} onChange={(x) => onChange({ city: x })} />
      <TextField
        label={f('stateCode')}
        hint={f('stateCodeHint')}
        value={value.stateCode}
        onChange={(x) => onChange({ stateCode: x.toUpperCase().slice(0, 2) })}
      />
      <TextField
        label={f('pincode')}
        inputMode="numeric"
        value={value.pincode}
        onChange={(x) => onChange({ pincode: x.replace(/\D/g, '').slice(0, 6) })}
      />
    </>
  );
}

export function AddressSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.address');
  const form = useSectionForm<{ current: AddressPart; permanent: AddressPart; same: boolean }>(
    'address',
    (d) => {
      const x = d as { current: Rec | null; permanent: Rec | null; sameAsCurrent: boolean };
      return {
        current: addressFrom(x.current),
        permanent: addressFrom(x.permanent),
        same: x.current === null ? true : x.sameAsCurrent,
      };
    },
    { current: addressBlank(), permanent: addressBlank(), same: true },
  );
  const v = form.value;
  const clean = (a: AddressPart) => ({
    line1: a.line1,
    line2: orNull(a.line2),
    city: a.city,
    stateCode: a.stateCode,
    pincode: a.pincode,
  });
  return (
    <SectionCard
      itemKey="address"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          current: clean(v.current),
          sameAsCurrent: v.same,
          permanent: v.same ? null : clean(v.permanent),
        })
      }
    >
      <h3 className="text-headline">{t('current')}</h3>
      <AddressFields
        value={v.current}
        onChange={(p) => form.setValue({ ...v, current: { ...v.current, ...p } })}
      />
      <ConsentRow
        checked={v.same}
        onChange={(x) => form.setValue({ ...v, same: x })}
        label={t('same')}
        testId="same-address"
      />
      {!v.same && (
        <>
          <h3 className="text-headline">{t('permanent')}</h3>
          <AddressFields
            value={v.permanent}
            onChange={(p) => form.setValue({ ...v, permanent: { ...v.permanent, ...p } })}
          />
        </>
      )}
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ emergency

interface EmergencyRow {
  id?: string;
  fullName: string;
  relation: string;
  phone: string;
  alternatePhone: string;
}

export function EmergencySection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.emergency');
  const f = useT('f');
  const relations = useRelationOptions();
  const form = useSectionForm<{ rows: EmergencyRow[] }>(
    'emergency',
    (d) => ({
      rows: rows(d).map((r) => ({
        id: r.id as string,
        fullName: str(r.fullName as string),
        relation: str(r.relation as string),
        phone: str(r.phone as string),
        alternatePhone: str(r.alternatePhone as string),
      })),
    }),
    { rows: [] },
  );
  const list =
    form.value.rows.length === 0
      ? [{ fullName: '', relation: '', phone: '', alternatePhone: '' }]
      : form.value.rows;
  return (
    <SectionCard
      itemKey="emergency"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          rows: list
            .filter((r) => r.fullName.trim() !== '')
            .map((r, i) => ({
              ...(r.id ? { id: r.id } : {}),
              fullName: r.fullName,
              relation: r.relation || 'other',
              phone: r.phone,
              alternatePhone: orNull(r.alternatePhone),
              priority: Math.min(i + 1, 5),
            })),
        })
      }
    >
      <Repeater
        rows={list}
        setRows={(r) => form.setValue({ rows: r })}
        blank={() => ({ fullName: '', relation: '', phone: '', alternatePhone: '' })}
        max={3}
        minRows={1}
        addLabel={t('add')}
        rowLabel={(n) => t('row', { n })}
        renderRow={(row, set) => (
          <>
            <TextField
              label={f('fullName')}
              value={row.fullName}
              onChange={(x) => set({ fullName: x })}
            />
            <SelectField
              label={f('relation')}
              value={row.relation}
              onChange={(x) => set({ relation: x })}
              options={relations}
            />
            <TextField
              label={f('phone')}
              type="tel"
              inputMode="tel"
              value={row.phone}
              onChange={(x) => set({ phone: x })}
            />
            <TextField
              label={f('alternatePhone')}
              type="tel"
              inputMode="tel"
              value={row.alternatePhone}
              onChange={(x) => set({ alternatePhone: x })}
              optional
            />
          </>
        )}
      />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ family

interface FamilyRow {
  id?: string;
  relation: string;
  fullName: string;
  dateOfBirth: string;
  isDependent: boolean;
  occupation: string;
}

export function FamilySection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.family');
  const f = useT('f');
  const flow = useFlow();
  const relations = useRelationOptions();
  const form = useSectionForm<{ rows: FamilyRow[] }>(
    'family',
    (d) => ({
      rows: rows(d).map((r) => ({
        id: r.id as string,
        relation: str(r.relation as string),
        fullName: str(r.fullName as string),
        dateOfBirth: str(r.dateOfBirth as string),
        isDependent: r.isDependent === true,
        occupation: str(r.occupation as string),
      })),
    }),
    { rows: [] },
  );
  return (
    <SectionCard
      itemKey="family"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      sendLabel={form.value.rows.length === 0 ? t('sendNone') : undefined}
      onSave={() =>
        form.save({
          rows: form.value.rows.map((r) => ({
            ...(r.id ? { id: r.id } : {}),
            relation: r.relation || 'other',
            fullName: r.fullName,
            dateOfBirth: orNull(r.dateOfBirth),
            isDependent: r.isDependent,
            occupation: orNull(r.occupation),
          })),
        })
      }
    >
      <p className="text-callout text-text-2">{t('hint')}</p>
      <Repeater
        rows={form.value.rows}
        setRows={(r) => form.setValue({ rows: r })}
        blank={() => ({
          relation: '',
          fullName: '',
          dateOfBirth: '',
          isDependent: false,
          occupation: '',
        })}
        max={12}
        addLabel={t('add')}
        rowLabel={(n) => t('row', { n })}
        testId="family-rows"
        renderRow={(row, set) => (
          <>
            <SelectField
              label={f('relation')}
              value={row.relation}
              onChange={(x) => set({ relation: x })}
              options={relations}
            />
            <TextField
              label={f('fullName')}
              value={row.fullName}
              onChange={(x) => set({ fullName: x })}
            />
            <TextField
              label={f('dateOfBirth')}
              type="date"
              max={flow.today}
              today={flow.today}
              openOn={birthDateStart(flow.today)}
              value={row.dateOfBirth}
              onChange={(x) => set({ dateOfBirth: x })}
            />
            <TextField
              label={f('occupation')}
              value={row.occupation}
              onChange={(x) => set({ occupation: x })}
              optional
            />
            <ConsentRow
              checked={row.isDependent}
              onChange={(x) => set({ isDependent: x })}
              label={t('dependent')}
            />
          </>
        )}
      />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ education

interface EducationRow {
  id?: string;
  level: string;
  qualification: string;
  institution: string;
  boardOrUniversity: string;
  yearOfPassing: string;
  result: string;
}

export function EducationSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.education');
  const f = useT('f');
  const form = useSectionForm<{ rows: EducationRow[] }>(
    'education',
    (d) => ({
      rows: rows(d).map((r) => ({
        id: r.id as string,
        level: str(r.level as string),
        qualification: str(r.qualification as string),
        institution: str(r.institution as string),
        boardOrUniversity: str(r.boardOrUniversity as string),
        yearOfPassing: r.yearOfPassing ? String(r.yearOfPassing) : '',
        result: str(r.result as string),
      })),
    }),
    { rows: [] },
  );
  const blank = (): EducationRow => ({
    level: '',
    qualification: '',
    institution: '',
    boardOrUniversity: '',
    yearOfPassing: '',
    result: '',
  });
  const list = form.value.rows.length === 0 ? [blank()] : form.value.rows;
  return (
    <SectionCard
      itemKey="education"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          rows: list
            .filter((r) => r.qualification.trim() !== '')
            .map((r) => ({
              ...(r.id ? { id: r.id } : {}),
              level: r.level || 'other',
              qualification: r.qualification,
              institution: r.institution,
              boardOrUniversity: orNull(r.boardOrUniversity),
              yearOfPassing: r.yearOfPassing ? Number(r.yearOfPassing) : null,
              result: orNull(r.result),
            })),
        })
      }
    >
      <Repeater
        rows={list}
        setRows={(r) => form.setValue({ rows: r })}
        blank={blank}
        max={8}
        minRows={1}
        addLabel={t('add')}
        rowLabel={(n) => t('row', { n })}
        renderRow={(row, set) => (
          <>
            <SelectField
              label={t('level')}
              value={row.level}
              onChange={(x) => set({ level: x })}
              options={(
                [
                  'secondary',
                  'higher_secondary',
                  'diploma',
                  'graduate',
                  'post_graduate',
                  'doctorate',
                  'other',
                ] as const
              ).map((l) => ({ value: l, label: t(`levels.${l}`) }))}
            />
            <TextField
              label={t('qualification')}
              value={row.qualification}
              onChange={(x) => set({ qualification: x })}
            />
            <TextField
              label={t('institution')}
              value={row.institution}
              onChange={(x) => set({ institution: x })}
            />
            <TextField
              label={t('board')}
              value={row.boardOrUniversity}
              onChange={(x) => set({ boardOrUniversity: x })}
              optional
            />
            <TextField
              label={t('year')}
              inputMode="numeric"
              value={row.yearOfPassing}
              onChange={(x) => set({ yearOfPassing: x.replace(/\D/g, '').slice(0, 4) })}
            />
            <TextField
              label={f('result')}
              value={row.result}
              onChange={(x) => set({ result: x })}
              optional
            />
          </>
        )}
      />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ experience

interface ExperienceRow {
  id?: string;
  employer: string;
  designation: string;
  fromDate: string;
  toDate: string;
  reasonForLeaving: string;
}

export function ExperienceSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.experience');
  const flow = useFlow();
  const blank = (): ExperienceRow => ({
    employer: '',
    designation: '',
    fromDate: '',
    toDate: '',
    reasonForLeaving: '',
  });
  const form = useSectionForm<{ rows: ExperienceRow[] }>(
    'experience',
    (d) => ({
      rows: rows(d).map((r) => ({
        id: r.id as string,
        employer: str(r.employer as string),
        designation: str(r.designation as string),
        fromDate: str(r.fromDate as string),
        toDate: str(r.toDate as string),
        reasonForLeaving: str(r.reasonForLeaving as string),
      })),
    }),
    { rows: [] },
  );
  const list = form.value.rows.length === 0 ? [blank()] : form.value.rows;
  return (
    <SectionCard
      itemKey="experience"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          rows: list
            .filter((r) => r.employer.trim() !== '')
            .map((r) => ({
              ...(r.id ? { id: r.id } : {}),
              employer: r.employer,
              designation: r.designation,
              fromDate: r.fromDate,
              toDate: orNull(r.toDate),
              reasonForLeaving: orNull(r.reasonForLeaving),
            })),
        })
      }
    >
      <Repeater
        rows={list}
        setRows={(r) => form.setValue({ rows: r })}
        blank={blank}
        max={8}
        minRows={1}
        addLabel={t('add')}
        rowLabel={(n) => t('row', { n })}
        renderRow={(row, set) => (
          <>
            <TextField
              label={t('employer')}
              value={row.employer}
              onChange={(x) => set({ employer: x })}
            />
            <TextField
              label={t('designation')}
              value={row.designation}
              onChange={(x) => set({ designation: x })}
            />
            <TextField
              label={t('from')}
              type="date"
              max={flow.today}
              today={flow.today}
              value={row.fromDate}
              onChange={(x) => set({ fromDate: x })}
            />
            <TextField
              label={t('to')}
              type="date"
              max={flow.today}
              today={flow.today}
              value={row.toDate}
              onChange={(x) => set({ toDate: x })}
              optional
            />
            <TextField
              label={t('reason')}
              value={row.reasonForLeaving}
              onChange={(x) => set({ reasonForLeaving: x })}
              optional
            />
          </>
        )}
      />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ references

interface ReferenceRow {
  id?: string;
  fullName: string;
  relationship: string;
  organisation: string;
  phone: string;
  email: string;
}

export function ReferencesSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.references');
  const f = useT('f');
  const blank = (): ReferenceRow => ({
    fullName: '',
    relationship: '',
    organisation: '',
    phone: '',
    email: '',
  });
  const form = useSectionForm<{ rows: ReferenceRow[] }>(
    'references',
    (d) => ({
      rows: rows(d).map((r) => ({
        id: r.id as string,
        fullName: str(r.fullName as string),
        relationship: str(r.relationship as string),
        organisation: str(r.organisation as string),
        phone: str(r.phone as string),
        email: str(r.email as string),
      })),
    }),
    { rows: [] },
  );
  const list =
    form.value.rows.length < 2
      ? [...form.value.rows, ...Array.from({ length: 2 - form.value.rows.length }, blank)]
      : form.value.rows;
  return (
    <SectionCard
      itemKey="references"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() =>
        form.save({
          rows: list
            .filter((r) => r.fullName.trim() !== '')
            .map((r) => ({
              ...(r.id ? { id: r.id } : {}),
              fullName: r.fullName,
              relationship: r.relationship,
              organisation: orNull(r.organisation),
              phone: r.phone,
              email: orNull(r.email),
            })),
        })
      }
    >
      <Repeater
        rows={list}
        setRows={(r) => form.setValue({ rows: r })}
        blank={blank}
        max={3}
        minRows={2}
        addLabel={t('add')}
        rowLabel={(n) => t('row', { n })}
        renderRow={(row, set) => (
          <>
            <TextField
              label={f('fullName')}
              value={row.fullName}
              onChange={(x) => set({ fullName: x })}
            />
            <TextField
              label={t('relationship')}
              value={row.relationship}
              onChange={(x) => set({ relationship: x })}
            />
            <TextField
              label={t('organisation')}
              value={row.organisation}
              onChange={(x) => set({ organisation: x })}
              optional
            />
            <TextField
              label={f('phone')}
              type="tel"
              inputMode="tel"
              value={row.phone}
              onChange={(x) => set({ phone: x })}
            />
            <TextField
              label={f('email')}
              type="email"
              inputMode="email"
              value={row.email}
              onChange={(x) => set({ email: x })}
              optional
            />
          </>
        )}
      />
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ declarations

interface DeclState {
  health: { hasItems: boolean | null; details: string };
  legal: { hasItems: boolean | null; details: string };
}

export function DeclarationsSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.declarations');
  const form = useSectionForm<DeclState>(
    'declarations',
    (d) => {
      const x = d as { health: Rec | null; legal: Rec | null };
      const part = (r: Rec | null) => ({
        hasItems: r ? r.hasItems === true : null,
        details: str(r?.details as string),
      });
      return { health: part(x.health), legal: part(x.legal) };
    },
    { health: { hasItems: null, details: '' }, legal: { hasItems: null, details: '' } },
  );
  const v = form.value;
  const part = (kind: 'health' | 'legal') => ({
    hasItems: v[kind].hasItems === true,
    details: v[kind].hasItems ? orNull(v[kind].details) : null,
  });
  return (
    <SectionCard
      itemKey="declarations"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={() => {
        if (v.health.hasItems === null || v.legal.hasItems === null) {
          return form.save({ health: part('health'), legal: part('legal') });
        }
        return form.save({ health: part('health'), legal: part('legal') });
      }}
    >
      {(['health', 'legal'] as const).map((kind) => (
        <div key={kind} className="flex flex-col gap-3" data-testid={`declaration-${kind}`}>
          <YesNoField
            label={t(`${kind}.question`)}
            hint={t(`${kind}.hint`)}
            value={v[kind].hasItems}
            onChange={(x) => form.setValue({ ...v, [kind]: { ...v[kind], hasItems: x } })}
          />
          {v[kind].hasItems === true && (
            <NoteField
              label={t('details')}
              value={v[kind].details}
              onChange={(x) => form.setValue({ ...v, [kind]: { ...v[kind], details: x } })}
            />
          )}
        </div>
      ))}
    </SectionCard>
  );
}

// ------------------------------------------------------------------------------------ consents

type ConsentData = {
  consents: {
    kind: 'background_verification' | 'data_protection';
    wording: { title: string; body: string; version: string };
    accepted: { at: string; via: string } | null;
  }[];
};

export function ConsentsSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.consents');
  const flow = useFlow();
  const query = flow.useSection('consents');
  const data = (query.data?.data ?? { consents: [] }) as ConsentData;
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState<string | null>(null);
  const all = data.consents.every((c) => c.accepted || ticked[c.kind]);
  return (
    <SectionCard
      itemKey="consents"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={async () => {
        await flow.save('consents', {
          accept: data.consents.filter((c) => c.accepted || ticked[c.kind]).map((c) => c.kind),
        });
      }}
      always={
        <div className="flex flex-col gap-5">
          {data.consents.map((c) => (
            <Card
              key={c.kind}
              padding="md"
              className="flex flex-col gap-3 bg-surface-2"
              data-testid={`consent-${c.kind}`}
            >
              <h3 className="text-headline">{c.wording.title}</h3>
              <p className="text-caption text-text-2">
                {t('version', { version: c.wording.version })}
              </p>
              <Button
                variant="link"
                className="self-start"
                onClick={() => setOpen(open === c.kind ? null : c.kind)}
              >
                {open === c.kind ? t('hide') : t('read')}
              </Button>
              {open === c.kind && (
                <p
                  className="whitespace-pre-line text-callout"
                  data-testid={`consent-text-${c.kind}`}
                >
                  {c.wording.body}
                </p>
              )}
              {c.accepted ? (
                <Banner
                  tone="positive"
                  title={t('agreedOn', { date: formatDate(c.accepted.at.slice(0, 10)) })}
                >
                  {c.accepted.via === 'hr' ? t('agreedByHr') : t('agreedByYou')}
                </Banner>
              ) : (
                <ConsentRow
                  checked={ticked[c.kind] === true}
                  onChange={(x) => setTicked({ ...ticked, [c.kind]: x })}
                  label={t('agree')}
                  testId={`agree-${c.kind}`}
                />
              )}
            </Card>
          ))}
        </div>
      }
    >
      {!all && <p className="text-callout text-text-2">{t('needBoth')}</p>}
    </SectionCard>
  );
}
