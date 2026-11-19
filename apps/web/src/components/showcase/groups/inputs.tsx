'use client';

import {
  Checkbox,
  Field,
  Input,
  MoneyInput,
  RadioGroup,
  SearchField,
  Slider,
  Switch,
  Textarea,
  formatMoney,
  type Paise,
} from '@solarhr/ui';
import { AtSign, Phone } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Row, Specimen, SpecimenGrid } from '../specimen';

export function InputsGroup() {
  const t = useTranslations('showcase.g.inputs');
  const [email, setEmail] = useState('ananya@');
  const [search, setSearch] = useState('');
  const [ctc, setCtc] = useState<Paise | null>(2_450_000_00n);
  const [bonus, setBonus] = useState<Paise | null>(null);
  const [notify, setNotify] = useState(true);
  const [remote, setRemote] = useState(false);
  const [checks, setChecks] = useState({ pf: true, gratuity: true, insurance: false });
  const [shift, setShift] = useState('general');
  const [range, setRange] = useState([40]);
  const emailError =
    email.length > 0 && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? t('emailError') : undefined;
  const allChecked = Object.values(checks).every(Boolean);
  const someChecked = Object.values(checks).some(Boolean);
  return (
    <SpecimenGrid>
      <Specimen title={t('text.title')} description={t('text.description')} notes={t('text.notes')}>
        <div className="flex flex-col gap-5">
          <Field label={t('fullName')} hint={t('fullNameHint')} required>
            <Input defaultValue="Ananya Kulkarni" autoComplete="off" />
          </Field>
          <Field label={t('email')} error={emailError} required>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              leading={<AtSign />}
            />
          </Field>
          <Field label={t('phone')} optionalLabel={t('optional')}>
            <Input type="tel" placeholder="+91" leading={<Phone />} />
          </Field>
          <Field label={t('disabledField')} disabled>
            <Input value={t('lockedValue')} readOnly />
          </Field>
          <Field label={t('notes')} hint={t('notesHint')}>
            <Textarea rows={3} placeholder={t('notesPlaceholder')} />
          </Field>
          <SearchField
            value={search}
            onValueChange={setSearch}
            shortcut="/"
            aria-label={t('search')}
            placeholder={t('search')}
          />
        </div>
      </Specimen>
      <Specimen
        title={t('money.title')}
        description={t('money.description')}
        notes={t('money.notes')}
      >
        <div className="flex flex-col gap-5">
          <Field
            label={t('annualCtc')}
            hint={
              ctc !== null
                ? t('ctcHint', { amount: formatMoney(ctc, { compact: true }) })
                : undefined
            }
          >
            <MoneyInput value={ctc} onValueChange={setCtc} suffix={t('perYear')} />
          </Field>
          <Field label={t('joiningBonus')} optionalLabel={t('optional')}>
            <MoneyInput value={bonus} onValueChange={setBonus} placeholder="0" />
          </Field>
          <p className="num text-callout text-text-2">
            {t('stored')}: {ctc === null ? '—' : `${ctc.toString()} ${t('paise')}`}
          </p>
        </div>
      </Specimen>
      <Specimen title={t('toggles.title')} description={t('toggles.description')}>
        <div className="flex flex-col gap-4">
          <Switch
            label={t('notify')}
            description={t('notifyHint')}
            checked={notify}
            onCheckedChange={setNotify}
          />
          <Switch label={t('remote')} checked={remote} onCheckedChange={setRemote} />
          <Switch label={t('locked')} disabled checked />
        </div>
      </Specimen>
      <Specimen title={t('checks.title')} description={t('checks.description')}>
        <div className="flex flex-col gap-3">
          <Checkbox
            label={t('allBenefits')}
            checked={allChecked ? true : someChecked ? 'indeterminate' : false}
            onCheckedChange={() => {
              const v = !allChecked;
              setChecks({ pf: v, gratuity: v, insurance: v });
            }}
          />
          <div className="ml-7 flex flex-col gap-3">
            <Checkbox
              label={t('pf')}
              checked={checks.pf}
              onCheckedChange={(v) => setChecks((c) => ({ ...c, pf: !!v }))}
            />
            <Checkbox
              label={t('gratuity')}
              checked={checks.gratuity}
              onCheckedChange={(v) => setChecks((c) => ({ ...c, gratuity: !!v }))}
            />
            <Checkbox
              label={t('insurance')}
              description={t('insuranceHint')}
              checked={checks.insurance}
              onCheckedChange={(v) => setChecks((c) => ({ ...c, insurance: !!v }))}
            />
          </div>
          <Checkbox label={t('disabledCheck')} disabled checked />
        </div>
      </Specimen>
      <Specimen title={t('radio.title')} description={t('radio.description')}>
        <Row label={t('radio.list')}>
          <RadioGroup
            value={shift}
            onValueChange={setShift}
            aria-label={t('radio.shift')}
            options={[
              { value: 'general', label: t('radio.general'), description: '09:30 – 18:30' },
              { value: 'site', label: t('radio.site'), description: '07:00 – 16:00' },
              { value: 'night', label: t('radio.night'), disabled: true },
            ]}
          />
        </Row>
        <Row label={t('radio.cards')}>
          <RadioGroup
            variant="cards"
            className="w-full"
            defaultValue="new"
            aria-label={t('radio.reason')}
            options={[
              { value: 'new', label: t('radio.newRole'), description: t('radio.newRoleHint') },
              {
                value: 'replace',
                label: t('radio.replacement'),
                description: t('radio.replacementHint'),
              },
            ]}
          />
        </Row>
      </Specimen>
      <Specimen title={t('slider.title')} description={t('slider.description')}>
        <div className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <div className="flex justify-between text-callout">
              <span>{t('slider.variable')}</span>
              <span className="num font-medium">{range[0]}%</span>
            </div>
            <Slider
              value={range}
              onValueChange={setRange}
              min={0}
              max={100}
              step={5}
              thumbLabels={[t('slider.variable')]}
              formatValue={(v) => `${v}%`}
            />
          </div>
          <Slider defaultValue={[20, 70]} thumbLabels={[t('slider.min'), t('slider.max')]} />
          <Slider defaultValue={[50]} disabled thumbLabels={[t('slider.disabled')]} />
        </div>
      </Specimen>
    </SpecimenGrid>
  );
}
