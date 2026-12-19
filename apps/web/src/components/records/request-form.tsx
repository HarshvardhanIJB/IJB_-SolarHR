'use client';

import {
  birthDateStart,
  Button,
  Checkbox,
  Field,
  IconButton,
  Input,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  ADDRESS_FIELDS,
  BANK_FIELDS,
  DETAIL_FIELDS,
  IDENTIFIER_KINDS,
  LIST_FIELDS,
  NOMINATION_TYPES,
  SECTIONS,
  type FieldDef,
  type Section,
} from './fields';
import { DateField, sendFile, useFail, useNs, useReturnFocus } from './shared';

type Values = Record<string, string | boolean>;
interface Nominee {
  fullName: string;
  relation: string;
  percent: string;
}

const NEW = 'new';
const LISTS = ['family', 'emergency', 'education', 'experience'] as const;
type ListName = (typeof LISTS)[number];
const isList = (s: Section): s is ListName => (LISTS as readonly string[]).includes(s);

const asValues = (row: Record<string, unknown> | undefined, fields: readonly FieldDef[]): Values =>
  Object.fromEntries(
    fields.map((f) => {
      const raw = row?.[f.name];
      return [f.name, f.type === 'check' ? Boolean(raw) : raw == null ? '' : String(raw)];
    }),
  );

/** One request: choose what to change, say the new values, attach a paper if there is one. */
export function RequestForm({
  open,
  onOpenChange,
  personId,
  today,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  personId: string;
  today: string;
}) {
  const t = useNs('records.mine');
  const ts = useNs('records.section');
  const tf = useNs('records.field');
  const to = useNs('records.option');
  const fail = useFail();
  useReturnFocus(open);
  const utils = trpc.useUtils();
  const profile = trpc.people.profile.get.useQuery({ personId }, { enabled: open, retry: false });
  const request = trpc.records.changes.request.useMutation();
  const uploadRequest = trpc.records.changes.uploadRequest.useMutation();
  const uploadComplete = trpc.records.changes.uploadComplete.useMutation();

  const [section, setSection] = useState<Section>('address');
  const [values, setValues] = useState<Values>({});
  const [addressKind, setAddressKind] = useState<'current' | 'permanent'>('current');
  const [entry, setEntry] = useState<string>(NEW);
  const [remove, setRemove] = useState(false);
  const [nominationType, setNominationType] = useState<(typeof NOMINATION_TYPES)[number]>('pf');
  const [nominees, setNominees] = useState<Nominee[]>([
    { fullName: '', relation: '', percent: '100' },
  ]);
  const [identifier, setIdentifier] = useState<(typeof IDENTIFIER_KINDS)[number]>('pan');
  const [consent, setConsent] = useState(false);
  const [effective, setEffective] = useState('');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);

  const full = profile.data?.level === 'full' ? profile.data : null;
  const reset = (next: Section) => {
    setSection(next);
    setValues({});
    setEntry(NEW);
    setRemove(false);
  };

  const rows: { id: string; label: string; row: Record<string, unknown> }[] =
    !full || !isList(section)
      ? []
      : section === 'family'
        ? full.family.map((r) => ({ id: r.id, label: r.fullName, row: r }))
        : section === 'emergency'
          ? full.emergencyContacts.map((r) => ({ id: r.id, label: r.fullName, row: r }))
          : section === 'education'
            ? full.education.map((r) => ({ id: r.id, label: r.qualification, row: r }))
            : full.experience.map((r) => ({ id: r.id, label: r.employer, row: r }));

  const fields: readonly FieldDef[] =
    section === 'details'
      ? DETAIL_FIELDS
      : section === 'address'
        ? ADDRESS_FIELDS
        : isList(section)
          ? LIST_FIELDS[section]
          : section === 'bank'
            ? BANK_FIELDS
            : [];

  const onRecord: Values =
    section === 'details'
      ? asValues({ ...(full?.details ?? {}), phone: full?.summary.phone ?? '' }, DETAIL_FIELDS)
      : section === 'address'
        ? asValues(
            full?.addresses.find((a) => a.kind === addressKind) as
              Record<string, unknown> | undefined,
            ADDRESS_FIELDS,
          )
        : isList(section)
          ? asValues(rows.find((r) => r.id === entry)?.row, LIST_FIELDS[section])
          : {};
  const current = (name: string) => values[name] ?? onRecord[name] ?? '';

  const clean = (list: readonly FieldDef[], only?: (name: string) => boolean) =>
    Object.fromEntries(
      list
        .filter((f) => !only || only(f.name))
        .map((f) => {
          const raw = current(f.name);
          if (f.type === 'check') return [f.name, Boolean(raw)];
          if (raw === '') return [f.name, null];
          return [f.name, f.type === 'number' ? Number(raw) : raw];
        }),
    );

  const payload = (): Record<string, unknown> => {
    if (section === 'details') return clean(DETAIL_FIELDS, (name) => name in values);
    if (section === 'address') return { kind: addressKind, ...clean(ADDRESS_FIELDS) };
    if (section === 'nomination')
      return {
        nominationType,
        nominees: nominees.map((n) => ({
          fullName: n.fullName,
          relation: n.relation,
          shareBp: Math.round(Number(n.percent) * 100),
        })),
      };
    if (section === 'identifier') return { kind: identifier, value: String(values.value ?? '') };
    if (section === 'bank') return clean(BANK_FIELDS);
    if (remove) return {};
    return { ...(entry === NEW ? {} : { id: entry }), ...clean(LIST_FIELDS[section]) };
  };

  const ready =
    section === 'details'
      ? Object.keys(values).length > 0
      : section === 'nomination'
        ? nominees.every((n) => n.fullName.trim() && n.relation.trim() && Number(n.percent) > 0)
        : section === 'identifier'
          ? Boolean(values.value) && (identifier !== 'aadhaar' || consent)
          : remove || fields.every((f) => !f.required || current(f.name) !== '');

  const send = async () => {
    setBusy(true);
    try {
      const result = await request.mutateAsync({
        section,
        values: payload(),
        ...(effective ? { effectiveFrom: effective } : {}),
        ...(remove && entry !== NEW ? { remove: entry } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(section === 'identifier' && identifier === 'aadhaar' ? { consent: true } : {}),
      });
      if (file) {
        await sendFile(
          file,
          (meta) =>
            uploadRequest.mutateAsync({ requestId: result.id, title: ts(section), ...meta }),
          (intentId) => uploadComplete.mutateAsync({ requestId: result.id, intentId }),
        );
      }
      toast({ title: t('sent'), tone: 'positive' });
      onOpenChange(false);
      reset(section);
      setNote('');
      setFile(null);
      setEffective('');
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
      void utils.records.invalidate();
    }
  };

  const control = (field: FieldDef) => (
    <Field key={field.name} label={tf(field.name)} {...(field.required ? { required: true } : {})}>
      {field.type === 'select' ? (
        <Select
          value={String(current(field.name))}
          onValueChange={(v) => setValues((s) => ({ ...s, [field.name]: v }))}
          options={field.options!.map((o) => ({
            value: o,
            label: to.has(o) ? to(o) : o,
          }))}
        />
      ) : field.type === 'date' ? (
        <DateField
          {...(field.name === 'dateOfBirth' ? { openOn: birthDateStart(today), max: today } : {})}
          value={String(current(field.name))}
          onChange={(v) => setValues((s) => ({ ...s, [field.name]: v }))}
        />
      ) : field.type === 'check' ? (
        <Checkbox
          checked={Boolean(current(field.name))}
          onCheckedChange={(v) => setValues((s) => ({ ...s, [field.name]: v === true }))}
          aria-label={tf(field.name)}
        />
      ) : (
        <Input
          {...(field.type === 'number' ? { type: 'number' } : {})}
          value={String(current(field.name))}
          onChange={(e) => setValues((s) => ({ ...s, [field.name]: e.target.value }))}
          data-testid={`change-${field.name}`}
          autoComplete="off"
        />
      )}
    </Field>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('new')}
        footer={
          <Button
            variant="primary"
            loading={busy}
            disabled={!ready}
            onClick={() => void send()}
            data-testid="send-change"
          >
            {t('send')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('what')}>
            <Select
              value={section}
              onValueChange={(v) => reset(v as Section)}
              options={SECTIONS.map((s) => ({ value: s, label: ts(s) }))}
            />
          </Field>
          {section === 'address' && (
            <Field label={tf('kind')}>
              <Select
                value={addressKind}
                onValueChange={(v) => {
                  setAddressKind(v as 'current' | 'permanent');
                  setValues({});
                }}
                options={[
                  { value: 'current', label: to('current') },
                  { value: 'permanent', label: to('permanent') },
                ]}
              />
            </Field>
          )}
          {isList(section) && (
            <>
              <Field label={t('entry')}>
                <Select
                  value={entry}
                  onValueChange={(v) => {
                    setEntry(v);
                    setValues({});
                    setRemove(false);
                  }}
                  options={[
                    { value: NEW, label: t('newEntry') },
                    ...rows.map((r) => ({ value: r.id, label: r.label })),
                  ]}
                />
              </Field>
              {entry !== NEW && (
                <Checkbox
                  checked={remove}
                  onCheckedChange={(v) => setRemove(v === true)}
                  label={t('removeEntry')}
                />
              )}
            </>
          )}
          {section === 'identifier' && (
            <>
              <Field label={tf('kind')}>
                <Select
                  value={identifier}
                  onValueChange={(v) => setIdentifier(v as typeof identifier)}
                  options={IDENTIFIER_KINDS.map((k) => ({ value: k, label: to(k) }))}
                />
              </Field>
              <Field label={tf('value')} required>
                <Input
                  value={String(values.value ?? '')}
                  onChange={(e) => setValues({ value: e.target.value })}
                  autoComplete="off"
                />
              </Field>
              {identifier === 'aadhaar' && (
                <Checkbox
                  checked={consent}
                  onCheckedChange={(v) => setConsent(v === true)}
                  label={t('consent')}
                />
              )}
            </>
          )}
          {section === 'nomination' && (
            <>
              <Field label={tf('nominationType')}>
                <Select
                  value={nominationType}
                  onValueChange={(v) => setNominationType(v as typeof nominationType)}
                  options={NOMINATION_TYPES.map((k) => ({ value: k, label: to(k) }))}
                />
              </Field>
              {nominees.map((nominee, index) => {
                const change = (next: Partial<Nominee>) =>
                  setNominees((list) => list.map((n, i) => (i === index ? { ...n, ...next } : n)));
                return (
                  <div key={index} className="flex flex-col gap-3 border-b border-border pb-4">
                    <Field label={tf('fullName')}>
                      <Input
                        value={nominee.fullName}
                        onChange={(e) => change({ fullName: e.target.value })}
                      />
                    </Field>
                    <Field label={tf('relation')}>
                      <Input
                        value={nominee.relation}
                        onChange={(e) => change({ relation: e.target.value })}
                      />
                    </Field>
                    <Field label={t('share')}>
                      <Input
                        type="number"
                        min={1}
                        max={100}
                        value={nominee.percent}
                        onChange={(e) => change({ percent: e.target.value })}
                      />
                    </Field>
                    {nominees.length > 1 && (
                      <IconButton
                        label={t('removeNominee')}
                        icon={<Trash2 aria-hidden="true" />}
                        onClick={() => setNominees((l) => l.filter((_, i) => i !== index))}
                      />
                    )}
                  </div>
                );
              })}
              <div>
                <Button
                  leading={<Plus aria-hidden="true" />}
                  onClick={() =>
                    setNominees((l) => [...l, { fullName: '', relation: '', percent: '' }])
                  }
                >
                  {t('addNominee')}
                </Button>
              </div>
            </>
          )}
          {!remove && fields.map(control)}
          <Field label={t('effective')}>
            <DateField clearable={false} value={effective || today} onChange={setEffective} />
          </Field>
          <Field label={t('note')}>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Field label={t('file')}>
            <Input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        </div>
      </SheetContent>
    </Sheet>
  );
}
