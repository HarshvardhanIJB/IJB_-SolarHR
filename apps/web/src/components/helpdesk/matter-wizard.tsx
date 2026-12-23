'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Field,
  Input,
  SegmentedControl,
  Stepper,
  Textarea,
  WizardPage,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';
import { ErrorBanner } from './parts';

interface Person {
  userId: string;
  name: string;
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function Picked({
  people,
  onRemove,
  label,
  testId,
}: {
  people: Person[];
  onRemove: (id: string) => void;
  label: string;
  testId: string;
}) {
  const t = useTranslations('helpdesk.wizard');
  if (people.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-2" data-testid={testId}>
      {people.map((p) => (
        <li key={p.userId}>
          <Button
            size="sm"
            onClick={() => onRemove(p.userId)}
            aria-label={t('remove', { name: p.name })}
          >
            {p.name} ×
          </Button>
        </li>
      ))}
    </ul>
  );
}

function PeopleSearch({
  label,
  exclude,
  onPick,
  testId,
}: {
  label: string;
  exclude: string[];
  onPick: (p: Person) => void;
  testId: string;
}) {
  const t = useTranslations('helpdesk.wizard');
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 250);
  const search = trpc.helpdesk.confidential.matters.people.useQuery(
    { q },
    { enabled: q.length >= 3, retry: false, refetchOnWindowFocus: false },
  );
  const found = (search.data ?? []).filter((p) => !exclude.includes(p.userId));
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <Field label={label} hint={t('searchHint')}>
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          data-testid={`${testId}-input`}
        />
      </Field>
      {found.length > 0 && (
        <ul className="flex flex-col gap-1" data-testid={`${testId}-results`}>
          {found.map((p) => (
            <li key={p.userId}>
              <Button
                size="sm"
                onClick={() => {
                  onPick(p);
                  setText('');
                }}
                data-testid={`${testId}-result`}
              >
                {p.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const STEPS = ['kind', 'people', 'words', 'review'] as const;

/**
 * Raise a complaint: one decision per step. The last step names, before anything is sent, everyone
 * who will be able to read it; a committee member the person named is left out and shown as left out.
 *
 * TESTIDS: wizard-page, wizard-kind, wizard-respondent, wizard-named, wizard-manager, wizard-words,
 * wizard-incident, wizard-late-reason, wizard-readers, wizard-reader, wizard-excluded,
 * wizard-presiding-named, wizard-confirm, wizard-back, wizard-next, wizard-submit, wizard-error
 */
export function MatterWizard() {
  const t = useTranslations('helpdesk.wizard');
  const tk = useTranslations('helpdesk.confidential.kinds');
  const errorText = useErrorText();
  const router = useRouter();
  const today = trpc.helpdesk.confidential.matters.today.useQuery(undefined, { retry: false });
  const [step, setStep] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [kind, setKind] = useState<'grievance' | 'posh'>('grievance');
  const [respondents, setRespondents] = useState<Person[]>([]);
  const [named, setNamed] = useState<Person[]>([]);
  const [aboutManager, setAboutManager] = useState(false);
  const [words, setWords] = useState('');
  const [incidentOn, setIncidentOn] = useState<string | null>(null);
  const [lateReason, setLateReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  const readers = trpc.helpdesk.confidential.matters.readers.useQuery(
    {
      kind,
      respondents: respondents.map((p) => p.userId),
      named: named.map((p) => p.userId),
      aboutManager,
    },
    { enabled: step === STEPS.length - 1, retry: false, refetchOnWindowFocus: false },
  );
  const raise = trpc.helpdesk.confidential.matters.raise.useMutation({
    onSuccess: (made) => router.push(`/staff/confidential/${made.id}`),
  });

  const go = (to: number) => {
    setDirection(to > step ? 1 : -1);
    setStep(to);
  };
  // A complaint may be about someone the person cannot name, so nobody is required; the words are.
  const stepValid =
    step === 2 ? words.trim().length >= 3 && (kind !== 'posh' || incidentOn !== null) : true;
  const taken = [...respondents, ...named].map((p) => p.userId);
  const preview = readers.data;
  const canSubmit = confirmed && !!preview && preview.readers.length > 0 && !raise.isPending;

  return (
    <div data-testid="wizard-page">
      <WizardPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          back: { href: '/staff/confidential', label: t('back') },
        }}
        stepper={
          <Stepper
            label={t('steps')}
            current={step}
            steps={STEPS.map((s) => ({ id: s, label: t(`step.${s}` as never) }))}
            onStepClick={(i) => go(i)}
          />
        }
        stepKey={STEPS[step]!}
        direction={direction}
        footer={
          <>
            {step > 0 ? (
              <Button onClick={() => go(step - 1)} data-testid="wizard-back">
                {t('previous')}
              </Button>
            ) : (
              <span />
            )}
            {step < STEPS.length - 1 ? (
              <Button
                variant="primary"
                disabled={!stepValid}
                onClick={() => go(step + 1)}
                data-testid="wizard-next"
              >
                {t('next')}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!canSubmit}
                loading={raise.isPending}
                onClick={() =>
                  raise.mutate({
                    kind,
                    words: words.trim(),
                    incidentOn,
                    lateReason: lateReason.trim() || null,
                    respondents: respondents.map((p) => p.userId),
                    named: named.map((p) => p.userId),
                    aboutManager,
                  })
                }
                data-testid="wizard-submit"
              >
                {t('submit')}
              </Button>
            )}
          </>
        }
      >
        {step === 0 && (
          <div className="flex flex-col gap-4">
            <h2 className="text-title text-text">{t('kindTitle')}</h2>
            <div data-testid="wizard-kind">
              <SegmentedControl
                aria-label={t('kindTitle')}
                value={kind}
                onValueChange={setKind}
                options={(['grievance', 'posh'] as const).map((k) => ({ value: k, label: tk(k) }))}
              />
            </div>
            <p className="text-body text-text-2">{t(`kindHelp.${kind}` as never)}</p>
          </div>
        )}
        {step === 1 && (
          <div className="flex flex-col gap-5">
            <h2 className="text-title text-text">{t('peopleTitle')}</h2>
            <p className="text-body text-text-2">{t('peopleHelp')}</p>
            <Picked
              people={respondents}
              onRemove={(id) => setRespondents((l) => l.filter((p) => p.userId !== id))}
              label={t('respondent')}
              testId="wizard-respondent-list"
            />
            <PeopleSearch
              label={t('respondent')}
              exclude={taken}
              onPick={(p) => setRespondents((l) => [...l, p])}
              testId="wizard-respondent"
            />
            <Picked
              people={named}
              onRemove={(id) => setNamed((l) => l.filter((p) => p.userId !== id))}
              label={t('named')}
              testId="wizard-named-list"
            />
            <PeopleSearch
              label={t('named')}
              exclude={taken}
              onPick={(p) => setNamed((l) => [...l, p])}
              testId="wizard-named"
            />
            {kind === 'grievance' && (
              <div data-testid="wizard-manager">
                <Checkbox
                  checked={aboutManager}
                  onCheckedChange={(v) => setAboutManager(v === true)}
                  label={t('aboutManager')}
                  description={t('aboutManagerHelp')}
                />
              </div>
            )}
          </div>
        )}
        {step === 2 && (
          <div className="flex flex-col gap-5">
            <h2 className="text-title text-text">{t('wordsTitle')}</h2>
            <Field label={t('words')} hint={t('wordsHint')} required>
              <Textarea
                rows={8}
                maxLength={8000}
                value={words}
                onChange={(e) => setWords(e.target.value)}
                data-testid="wizard-words"
              />
            </Field>
            {kind === 'posh' && (
              <>
                <Field label={t('incident')} required>
                  <span data-testid="wizard-incident">
                    <DatePicker
                      aria-label={t('incident')}
                      value={incidentOn}
                      onValueChange={setIncidentOn}
                      {...(today.data ? { today: today.data.today, max: today.data.today } : {})}
                    />
                  </span>
                </Field>
                <Field label={t('lateReason')} hint={t('lateReasonHint')}>
                  <Textarea
                    rows={3}
                    maxLength={2000}
                    value={lateReason}
                    onChange={(e) => setLateReason(e.target.value)}
                    data-testid="wizard-late-reason"
                  />
                </Field>
              </>
            )}
          </div>
        )}
        {step === 3 && (
          <div className="flex flex-col gap-5">
            <h2 className="text-title text-text">{t('reviewTitle')}</h2>
            {readers.isError && (
              <ErrorBanner text={errorText(readers.error)} testId="wizard-error" />
            )}
            {preview && (
              <>
                <Card className="flex flex-col gap-2" data-testid="wizard-readers">
                  <p className="text-callout font-medium text-text">
                    {t('readersTitle', { committee: preview.committee.name })}
                  </p>
                  <ul className="flex flex-col gap-1">
                    {preview.readers.map((r) => (
                      <li
                        key={r.userId}
                        className="text-body text-text"
                        data-testid="wizard-reader"
                      >
                        {r.name}{' '}
                        <span className="text-callout text-text-2">
                          · {t(`role.${r.role}` as never)}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {preview.readers.length === 0 && (
                    <p className="text-body text-negative">{t('noReaders')}</p>
                  )}
                </Card>
                {preview.excluded.length > 0 && (
                  <Card className="flex flex-col gap-2" data-testid="wizard-excluded">
                    <p className="text-callout font-medium text-text">{t('excludedTitle')}</p>
                    <ul className="flex flex-col gap-1">
                      {preview.excluded
                        .filter((x) => x.reason !== 'self')
                        .map((x) => (
                          <li key={x.userId} className="text-body text-text">
                            {x.name}{' '}
                            <span className="text-callout text-text-2">
                              · {t(`reason.${x.reason}` as never)}
                            </span>
                          </li>
                        ))}
                    </ul>
                  </Card>
                )}
                {preview.presidingNamed && (
                  <div data-testid="wizard-presiding-named">
                    <Banner tone="warning" title={t('presidingNamedTitle')}>
                      {t('presidingNamedText')}
                    </Banner>
                  </div>
                )}
              </>
            )}
            <p className="text-callout text-text-2">{t('nobodyElse')}</p>
            <div data-testid="wizard-confirm">
              <Checkbox
                checked={confirmed}
                onCheckedChange={(v) => setConfirmed(v === true)}
                label={t('confirm')}
              />
            </div>
            {raise.isError && <ErrorBanner text={errorText(raise.error)} testId="wizard-error" />}
          </div>
        )}
      </WizardPage>
    </div>
  );
}
