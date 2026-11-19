'use client';

import {
  Button,
  Card,
  CardHeader,
  CheckDraw,
  Checkbox,
  DatePicker,
  DescriptionList,
  Field,
  Input,
  RadioGroup,
  Stepper,
  WizardPage,
  toast,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { TODAY } from '../data/org';

/** Generic wizard: onboarding a new joiner in four decisions. */
export function WizardPattern() {
  const t = useTranslations('showcase.pat.wizard');
  const [step, setStep] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const [laptop, setLaptop] = useState('standard');
  const [date, setDate] = useState<string | null>('2026-12-01');
  const [buddy, setBuddy] = useState('Kabir Malhotra');
  const [tasks, setTasks] = useState({ email: true, id: true, safety: false });
  const steps = (['start', 'equipment', 'buddy', 'review'] as const).map((id) => ({
    id,
    label: t(`steps.${id}`),
  }));
  const go = (n: number) => {
    setDir(n > step ? 1 : -1);
    setStep(n);
  };
  const done = step === steps.length;
  return (
    <WizardPage
      header={{ title: t('title'), subtitle: t('subtitle') }}
      stepper={
        <Stepper
          label={t('title')}
          steps={steps}
          current={Math.min(step, steps.length - 1)}
          onStepClick={go}
        />
      }
      stepKey={String(step)}
      direction={dir}
      summary={
        <Card>
          <CardHeader title={t('summary')} subtitle="Pooja Nair · Accounts Executive" />
          <DescriptionList
            items={[
              { label: t('steps.start'), value: <span className="num">{date ?? '—'}</span> },
              {
                label: t('steps.equipment'),
                value: t(`laptop.${laptop as 'standard' | 'engineering'}`),
              },
              { label: t('steps.buddy'), value: buddy },
              {
                label: t('tasks'),
                value: t('tasksCount', {
                  done: Object.values(tasks).filter(Boolean).length,
                  total: 3,
                }),
              },
            ]}
          />
        </Card>
      }
      footer={
        done ? (
          <span />
        ) : (
          <>
            <Button
              variant="ghost"
              leading={<ArrowLeft />}
              disabled={step === 0}
              onClick={() => go(step - 1)}
            >
              {t('back')}
            </Button>
            <Button
              variant="primary"
              trailing={step < steps.length - 1 ? <ArrowRight /> : undefined}
              onClick={() => {
                if (step === steps.length - 1) toast({ title: t('sent') });
                go(step + 1);
              }}
            >
              {step === steps.length - 1 ? t('finish') : t('continue')}
            </Button>
          </>
        )
      }
    >
      {step === 0 && (
        <div className="flex max-w-md flex-col gap-5">
          <h2 className="text-title-2">{t('q.start')}</h2>
          <Field label={t('joining')}>
            <DatePicker value={date} onValueChange={setDate} today={TODAY} min={TODAY} />
          </Field>
        </div>
      )}
      {step === 1 && (
        <div className="flex flex-col gap-5">
          <h2 className="text-title-2">{t('q.equipment')}</h2>
          <RadioGroup
            variant="cards"
            value={laptop}
            onValueChange={setLaptop}
            aria-label={t('steps.equipment')}
            options={[
              {
                value: 'standard',
                label: t('laptop.standard'),
                description: t('laptop.standardHint'),
              },
              {
                value: 'engineering',
                label: t('laptop.engineering'),
                description: t('laptop.engineeringHint'),
              },
            ]}
          />
        </div>
      )}
      {step === 2 && (
        <div className="flex max-w-md flex-col gap-5">
          <h2 className="text-title-2">{t('q.buddy')}</h2>
          <Field label={t('buddy')}>
            <Input value={buddy} onChange={(e) => setBuddy(e.target.value)} />
          </Field>
        </div>
      )}
      {step === 3 && (
        <div className="flex flex-col gap-4">
          <h2 className="text-title-2">{t('q.review')}</h2>
          <Checkbox
            label={t('task.email')}
            checked={tasks.email}
            onCheckedChange={(v) => setTasks((x) => ({ ...x, email: !!v }))}
          />
          <Checkbox
            label={t('task.id')}
            checked={tasks.id}
            onCheckedChange={(v) => setTasks((x) => ({ ...x, id: !!v }))}
          />
          <Checkbox
            label={t('task.safety')}
            checked={tasks.safety}
            onCheckedChange={(v) => setTasks((x) => ({ ...x, safety: !!v }))}
          />
        </div>
      )}
      {done && (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <CheckDraw size={72} label={t('doneTitle')} />
          <h2 className="text-title-2">{t('doneTitle')}</h2>
          <p className="text-body text-text-2">{t('doneBody')}</p>
          <Button onClick={() => go(0)}>{t('restart')}</Button>
        </div>
      )}
    </WizardPage>
  );
}
