'use client';

import {
  Avatar,
  Combobox,
  DatePicker,
  DateRangePicker,
  Field,
  Select,
  addDays,
  birthDateStart,
  type DateRange,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { departments, grades, people, TODAY } from '../data/org';
import { Specimen, SpecimenGrid } from '../specimen';

export function PickersGroup() {
  const t = useTranslations('showcase.g.pickers');
  const [grade, setGrade] = useState('L7');
  const [manager, setManager] = useState<string | null>('e024');
  const [panel, setPanel] = useState<string[]>(['e009', 'e023']);
  const [date, setDate] = useState<string | null>('2026-12-01');
  const [birth, setBirth] = useState<string | null>(null);
  const [range, setRange] = useState<DateRange | null>({ from: '2026-11-24', to: '2026-11-28' });
  const personOptions = people.map((p) => ({
    value: p.id,
    label: p.name,
    hint: p.position.title,
    leading: <Avatar name={p.name} size="xs" decorative />,
  }));
  return (
    <SpecimenGrid>
      <Specimen title={t('select.title')} description={t('select.description')}>
        <div className="flex flex-col gap-5">
          <Field label={t('grade')}>
            <Select
              value={grade}
              onValueChange={setGrade}
              options={grades.map((g) => ({ value: g, label: g }))}
            />
          </Field>
          <Field label={t('department')} error={t('departmentError')}>
            <Select
              placeholder={t('choose')}
              options={departments.map((d) => ({ value: d.id, label: d.name }))}
            />
          </Field>
          <Field label={t('disabled')} disabled>
            <Select value="L4" options={[{ value: 'L4', label: 'L4' }]} />
          </Field>
        </div>
      </Specimen>
      <Specimen title={t('combobox.title')} description={t('combobox.description')}>
        <div className="flex flex-col gap-5">
          <Field label={t('manager')}>
            <Combobox
              options={personOptions}
              value={manager}
              onValueChange={setManager}
              searchPlaceholder={t('searchPeople')}
            />
          </Field>
          <Field label={t('panel')} hint={t('panelHint')}>
            <Combobox
              multiple
              options={personOptions}
              value={panel}
              onValueChange={setPanel}
              searchPlaceholder={t('searchPeople')}
            />
          </Field>
        </div>
      </Specimen>
      <Specimen title={t('date.title')} description={t('date.description')} notes={t('date.notes')}>
        <div className="flex flex-col gap-5">
          <Field label={t('joining')}>
            <DatePicker value={date} onValueChange={setDate} today={TODAY} min={TODAY} />
          </Field>
          <Field label={t('birth')}>
            <DatePicker
              value={birth}
              onValueChange={setBirth}
              today={TODAY}
              max={TODAY}
              openOn={birthDateStart(TODAY)}
            />
          </Field>
          <Field label={t('leave')}>
            <DateRangePicker
              value={range}
              onValueChange={setRange}
              today={TODAY}
              presets={[
                { label: t('presets.thisWeek'), range: { from: '2026-11-16', to: '2026-11-20' } },
                { label: t('presets.nextWeek'), range: { from: '2026-11-23', to: '2026-11-27' } },
                { label: t('presets.next14'), range: { from: TODAY, to: addDays(TODAY, 13) } },
              ]}
            />
          </Field>
        </div>
      </Specimen>
    </SpecimenGrid>
  );
}
