'use client';

import { Banner } from '@solarhr/ui';
import { DocumentCard } from './document-card';
import { useT, type CandidateCase } from './hooks';
import {
  AddressSection,
  ConsentsSection,
  DeclarationsSection,
  EducationSection,
  EmergencySection,
  ExperienceSection,
  FamilySection,
  PersonalSection,
  ReferencesSection,
} from './sections-person';
import { BankSection, IdentitySection } from './sections-identity';
import {
  EsiDeclarationSection,
  GratuityNominationSection,
  PfDeclarationSection,
  PfNominationSection,
} from './sections-forms';
import { InsuranceSection, TaxSection } from './sections-money';

type Step = CandidateCase['steps'][number];

/** The sections of one step, in the order the person meets them. Only the sections the case has are shown. */
export function StepSections({
  step,
  waitingForAnswers,
}: {
  step: Step;
  waitingForAnswers: boolean;
}) {
  const t = useT('steps');
  const has = (key: string) => step.items.some((i) => i.key === key);
  switch (step.key) {
    case 'about':
      return <PersonalSection />;
    case 'contact':
      return (
        <>
          <AddressSection />
          <EmergencySection />
        </>
      );
    case 'family':
      return <FamilySection />;
    case 'background':
      return (
        <>
          <EducationSection />
          {has('experience') && <ExperienceSection />}
          <ReferencesSection />
        </>
      );
    case 'documents':
      return (
        <>
          {waitingForAnswers && (
            <Banner tone="info" title={t('documentsWaitTitle')}>
              {t('documentsWaitBody')}
            </Banner>
          )}
          {step.items.map((item) => (
            <DocumentCard key={item.key} item={item} />
          ))}
          {step.items.length === 0 && !waitingForAnswers && (
            <p className="text-body text-text-2">{t('documentsNone')}</p>
          )}
        </>
      );
    case 'identity':
      return (
        <>
          <IdentitySection />
          <BankSection />
        </>
      );
    case 'declarations':
      return (
        <>
          <DeclarationsSection />
          <ConsentsSection />
        </>
      );
    case 'statutory':
      return (
        <>
          {has('pf_declaration') && <PfDeclarationSection />}
          {has('pf_nomination') && <PfNominationSection />}
          {has('gratuity_nomination') && <GratuityNominationSection />}
          {has('esi_declaration') && <EsiDeclarationSection />}
        </>
      );
    case 'tax':
      return <TaxSection />;
    case 'insurance':
      return <InsuranceSection />;
    default:
      return null;
  }
}
