'use client';

import { Button, Kbd, Stepper, TabPanel, Tabs, useShell } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Row, Specimen, SpecimenGrid } from '../specimen';

export function NavigationGroup() {
  const t = useTranslations('showcase.g.navigation');
  const shell = useShell();
  const [tab, setTab] = useState('overview');
  const [step, setStep] = useState(2);
  const steps = (['inputs', 'review', 'variance', 'approve', 'lock'] as const).map((id) => ({
    id,
    label: t(`steps.${id}`),
    description: t(`steps.${id}Hint`),
  }));
  return (
    <SpecimenGrid>
      <Specimen title={t('tabs.title')} description={t('tabs.description')} wide>
        <Tabs
          aria-label={t('tabs.label')}
          value={tab}
          onValueChange={setTab}
          items={[
            { value: 'overview', label: t('tabs.overview') },
            { value: 'documents', label: t('tabs.documents'), count: 6 },
            { value: 'pay', label: t('tabs.pay') },
            { value: 'history', label: t('tabs.history') },
          ]}
        >
          {(['overview', 'documents', 'pay', 'history'] as const).map((v) => (
            <TabPanel key={v} value={v}>
              <p className="text-body text-text-2">{t('tabs.panel', { name: t(`tabs.${v}`) })}</p>
            </TabPanel>
          ))}
        </Tabs>
      </Specimen>
      <Specimen title={t('stepper.title')} description={t('stepper.description')} wide>
        <Stepper label={t('stepper.label')} steps={steps} current={step} onStepClick={setStep} />
        <div className="mt-4 flex gap-2">
          <Button size="sm" disabled={step === 0} onClick={() => setStep((s) => s - 1)}>
            {t('back')}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={step === steps.length - 1}
            onClick={() => setStep((s) => s + 1)}
          >
            {t('next')}
          </Button>
        </div>
      </Specimen>
      <Specimen title={t('stepperV.title')} description={t('stepperV.description')}>
        <Stepper
          label={t('stepper.label')}
          orientation="vertical"
          steps={steps}
          current={step}
          onStepClick={setStep}
        />
      </Specimen>
      <Specimen title={t('palette.title')} description={t('palette.description')}>
        <Row>
          <Button
            variant="primary"
            onClick={() => shell.setPaletteOpen(true)}
            trailing={<Kbd combo="mod+k" className="opacity-80" />}
          >
            {t('palette.open')}
          </Button>
          <Button onClick={() => shell.setShortcutsOpen(true)} trailing={<Kbd combo="shift+?" />}>
            {t('palette.shortcuts')}
          </Button>
        </Row>
        <p className="mt-3 text-callout text-text-2">{t('palette.hint')}</p>
      </Specimen>
    </SpecimenGrid>
  );
}
