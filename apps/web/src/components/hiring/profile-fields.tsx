'use client';

import { Field, Input, Switch, Textarea } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

/*
 * Editing the fields of a candidate's profile as plain text: used to correct a suggested value
 * from a resume and to type a profile by hand. The server validates every value again.
 */

export type FieldKey =
  | 'education'
  | 'experience'
  | 'totalYears'
  | 'solarExperience'
  | 'skills'
  | 'certifications'
  | 'location';

export const FIELD_KEYS: FieldKey[] = [
  'location',
  'totalYears',
  'solarExperience',
  'skills',
  'certifications',
  'experience',
  'education',
];

export interface EditState {
  text: string;
  has: boolean;
  years: string;
  kinds: string;
  evidence: string;
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const list = (text: string) =>
  text
    .split(/[\n,]/)
    .map((l) => l.trim())
    .filter(Boolean);
const part = (parts: string[], i: number) => parts[i]?.trim() || null;

/** A value (as the server sent it) as text for editing. */
export function toEditState(key: FieldKey, value: unknown): EditState {
  const empty: EditState = { text: '', has: false, years: '', kinds: '', evidence: '' };
  if (value === null || value === undefined) return empty;
  switch (key) {
    case 'location':
      return { ...empty, text: String(value) };
    case 'totalYears':
      return { ...empty, text: String(value) };
    case 'skills':
    case 'certifications':
      return { ...empty, text: (value as string[]).join('\n') };
    case 'education':
      return {
        ...empty,
        text: (
          value as {
            institution: string;
            degree: string | null;
            fieldOfStudy: string | null;
            year: string | null;
          }[]
        )
          .map((e) =>
            [e.institution, e.degree ?? '', e.fieldOfStudy ?? '', e.year ?? ''].join(' | '),
          )
          .join('\n'),
      };
    case 'experience':
      return {
        ...empty,
        text: (
          value as { employer: string; title: string; from: string | null; to: string | null }[]
        )
          .map((e) => [e.employer, e.title, e.from ?? '', e.to ?? ''].join(' | '))
          .join('\n'),
      };
    case 'solarExperience': {
      const v = value as {
        has: boolean | null;
        years: number | null;
        projectKinds: string[];
        evidence: string | null;
      };
      return {
        ...empty,
        has: v.has === true,
        years: v.years === null || v.years === undefined ? '' : String(v.years),
        kinds: v.projectKinds.join(', '),
        evidence: v.evidence ?? '',
      };
    }
  }
}

/** The text back as the value the server validates. Returns undefined when the text cannot make a value. */
export function fromEditState(key: FieldKey, state: EditState): unknown {
  switch (key) {
    case 'location':
      return state.text.trim();
    case 'totalYears': {
      const n = Number(state.text.trim());
      return state.text.trim() === '' || Number.isNaN(n) ? undefined : n;
    }
    case 'skills':
    case 'certifications':
      return list(state.text);
    case 'education':
      return lines(state.text).map((l) => {
        const p = l.split('|');
        return {
          institution: p[0]!.trim(),
          degree: part(p, 1),
          fieldOfStudy: part(p, 2),
          year: part(p, 3),
        };
      });
    case 'experience':
      return lines(state.text).map((l) => {
        const p = l.split('|');
        return {
          employer: p[0]!.trim(),
          title: part(p, 1) ?? '',
          from: part(p, 2),
          to: part(p, 3),
        };
      });
    case 'solarExperience': {
      const years = state.years.trim() === '' ? null : Number(state.years);
      if (years !== null && Number.isNaN(years)) return undefined;
      return {
        has: state.has,
        years: state.has ? years : null,
        projectKinds: list(state.kinds),
        evidence: state.evidence.trim() || null,
      };
    }
  }
}

/** A read-only line for a value. */
export function useFieldSummary() {
  const t = useTranslations('pipeline.profile');
  return (key: FieldKey, value: unknown): string => {
    if (value === null || value === undefined) return '—';
    switch (key) {
      case 'location':
        return String(value);
      case 'totalYears':
        return t('years', { years: Number(value) });
      case 'skills':
      case 'certifications':
        return (value as string[]).join(', ') || '—';
      case 'education':
        return (
          (value as { institution: string; degree: string | null; year: string | null }[])
            .map((e) => [e.degree, e.institution, e.year].filter(Boolean).join(', '))
            .join(' · ') || '—'
        );
      case 'experience':
        return (
          (value as { employer: string; title: string; from: string | null; to: string | null }[])
            .map((e) => `${e.title}, ${e.employer}${e.from ? ` (${e.from}–${e.to ?? ''})` : ''}`)
            .join(' · ') || '—'
        );
      case 'solarExperience': {
        const v = value as { has: boolean | null; years: number | null; projectKinds: string[] };
        if (v.has === null) return '—';
        if (!v.has) return t('solarNo');
        return [
          t('solarYes'),
          v.years != null ? t('years', { years: v.years }) : null,
          v.projectKinds.join(', '),
        ]
          .filter(Boolean)
          .join(' · ');
      }
    }
  };
}

/** The editor for one field. */
export function FieldEditor({
  fieldKey,
  state,
  onChange,
  idPrefix,
}: {
  fieldKey: FieldKey;
  state: EditState;
  onChange: (next: EditState) => void;
  idPrefix: string;
}) {
  const t = useTranslations('pipeline.profile');
  const label = t(`fields.${fieldKey}`);
  switch (fieldKey) {
    case 'location':
      return (
        <Field label={label}>
          <Input
            id={`${idPrefix}-${fieldKey}`}
            value={state.text}
            maxLength={120}
            onChange={(e) => onChange({ ...state, text: e.target.value })}
          />
        </Field>
      );
    case 'totalYears':
      return (
        <Field label={label}>
          <Input
            id={`${idPrefix}-${fieldKey}`}
            inputMode="decimal"
            value={state.text}
            onChange={(e) => onChange({ ...state, text: e.target.value })}
          />
        </Field>
      );
    case 'solarExperience':
      return (
        <div className="flex flex-col gap-3">
          <Switch
            label={label}
            checked={state.has}
            onCheckedChange={(has) => onChange({ ...state, has })}
          />
          {state.has && (
            <>
              <Field label={t('solarYears')}>
                <Input
                  inputMode="decimal"
                  value={state.years}
                  onChange={(e) => onChange({ ...state, years: e.target.value })}
                />
              </Field>
              <Field label={t('solarKinds')} hint={t('solarKindsHint')}>
                <Input
                  value={state.kinds}
                  onChange={(e) => onChange({ ...state, kinds: e.target.value })}
                />
              </Field>
              <Field label={t('solarEvidence')}>
                <Textarea
                  rows={2}
                  maxLength={300}
                  value={state.evidence}
                  onChange={(e) => onChange({ ...state, evidence: e.target.value })}
                />
              </Field>
            </>
          )}
        </div>
      );
    default:
      return (
        <Field label={label} hint={t(`hints.${fieldKey}`)}>
          <Textarea
            id={`${idPrefix}-${fieldKey}`}
            rows={fieldKey === 'skills' || fieldKey === 'certifications' ? 3 : 4}
            value={state.text}
            onChange={(e) => onChange({ ...state, text: e.target.value })}
          />
        </Field>
      );
  }
}
