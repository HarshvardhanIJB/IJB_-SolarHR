'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  DescriptionList,
  Field,
  Page,
  PageHeader,
  RadioGroup,
  SegmentedControl,
  Skeleton,
  Tag,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Download, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';
import { trpc } from '../../trpc/client';
import { DocumentViewerPanel, type DocumentReadAdapter, type DocumentSummary } from '../documents';
import { FeedbackPanel, type InterviewFeedback } from './feedback-panel';
import {
  clock,
  INTERVIEW_PATHS,
  ModeBadge,
  shortDate,
  StatusBadge,
  useInterviewErrorText,
} from './interviews-hooks';
import { NoAccess } from './no-access';

const RECOMMENDATIONS = ['strong_hire', 'hire', 'no_hire', 'strong_no_hire'] as const;
type Recommendation = (typeof RECOMMENDATIONS)[number];
type Ratings = Record<string, { rating: number; note: string }>;

/**
 * The interviewer's page for one interview: the candidate (profile and resume, never phone or
 * e-mail), the interview details and, below or beside them, the scorecard. Once the scorecard is
 * submitted the same place shows the feedback of the panel.
 */
export function InterviewWorkspace({ id }: { id: string }) {
  const t = useTranslations('interviews.workspace');
  const tm = useTranslations('interviews.sheet');
  const errorText = useInterviewErrorText();
  const interview = trpc.interviews.get.useQuery({ id }, { retry: false });
  const candidate = trpc.interviews.mine.candidate.useQuery({ interviewId: id }, { retry: false });
  const applicationId = interview.data?.applicationId ?? '';
  const feedback = trpc.interviews.scorecard.feedback.useQuery(
    { applicationId },
    { enabled: Boolean(applicationId), retry: false },
  );
  const mine = feedback.data?.interviews.find((f) => f.interview.id === id) ?? null;

  const resumeUrl = trpc.interviews.mine.resumeUrl.useMutation();
  const [viewing, setViewing] = useState<DocumentSummary | null>(null);
  const adapter: DocumentReadAdapter = useMemo(
    () => ({
      async versions() {
        const link = await resumeUrl.mutateAsync({ interviewId: id });
        return [
          {
            id: 'current',
            versionNo: link.version.versionNo,
            fileName: link.fileName,
            mediaType: link.version.mediaType,
            sizeBytes: link.version.sizeBytes,
            createdAt: link.version.createdAt,
            purged: false,
          },
        ];
      },
      async download() {
        const link = await resumeUrl.mutateAsync({ interviewId: id });
        return { url: link.url, fileName: link.fileName, mediaType: link.version.mediaType };
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id],
  );

  // No access replaces the page; a refresh that merely failed keeps the interview on screen.
  if (interview.isError && ['FORBIDDEN', 'NOT_FOUND'].includes(interview.error.data?.code ?? '')) {
    return (
      <Page>
        <NoAccess />
      </Page>
    );
  }
  // Any other first-load failure says what happened and offers a retry, not "no access".
  if (interview.isLoadingError) {
    return (
      <Page>
        <LoadError query={interview} />
      </Page>
    );
  }
  if (!interview.data) {
    return (
      <Page>
        <Skeleton className="mb-6 h-12 w-72" />
        <Skeleton className="h-96" rounded="card" />
      </Page>
    );
  }
  const i = interview.data;
  const c = candidate.data;
  const writable = i.status === 'scheduled' || i.status === 'completed';

  return (
    <Page>
      {interview.isError && <LoadError query={interview} />}
      <PageHeader
        title={i.candidateName}
        subtitle={`${i.openingTitle} · ${i.roundName}`}
        back={{ href: INTERVIEW_PATHS.mine, label: t('back') }}
        leading={<Avatar name={i.candidateName} size="lg" />}
        meta={
          <>
            <StatusBadge status={i.status} />
            <ModeBadge mode={i.mode} />
          </>
        }
        actions={
          <Button
            leading={<Download />}
            onClick={() => {
              window.location.href = INTERVIEW_PATHS.inviteFile(i.id);
            }}
          >
            {tm('invite')}
          </Button>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="min-w-0">
          <RecordSection title={t('details')}>
            <DescriptionList
              items={[
                {
                  label: tm('when'),
                  value: `${shortDate(i.localDate)}, ${clock(i.localTime)} – ${clock(i.localEndTime)}`,
                },
                ...(i.mode === 'in_person' && i.location
                  ? [{ label: tm('where'), value: i.location }]
                  : []),
                ...(i.mode === 'video' && i.videoLink
                  ? [
                      {
                        label: tm('link'),
                        value: (
                          <a
                            className="break-all text-accent-ink underline underline-offset-2"
                            href={i.videoLink}
                            target="_blank"
                            rel="noreferrer noopener"
                          >
                            {i.videoLink}
                          </a>
                        ),
                      },
                    ]
                  : []),
                { label: tm('panel'), value: i.panel.map((m) => m.name).join(', ') },
                ...(i.notes ? [{ label: tm('notes'), value: i.notes }] : []),
              ]}
            />
          </RecordSection>
          <RecordSection
            data-testid="panel-candidate"
            title={t('candidate')}
            subtitle={t('candidateHint')}
          >
            {!c ? (
              <Skeleton className="h-32" />
            ) : (
              <div className="flex flex-col gap-4">
                <DescriptionList
                  columns={2}
                  items={[
                    {
                      label: t('experience'),
                      value: c.totalExperienceYears
                        ? t('years', { value: c.totalExperienceYears })
                        : '–',
                    },
                    { label: t('location'), value: c.currentLocation ?? '–' },
                    {
                      label: t('notice'),
                      value:
                        c.noticePeriodDays != null ? t('days', { value: c.noticePeriodDays }) : '–',
                    },
                    {
                      label: t('solar'),
                      value:
                        c.solarExperience === null
                          ? '–'
                          : c.solarExperience
                            ? t('solarYes', { value: c.solarExperienceYears ?? '0' })
                            : t('solarNo'),
                    },
                  ]}
                />
                {c.experienceSummary && (
                  <p className="whitespace-pre-wrap text-body">{c.experienceSummary}</p>
                )}
                {c.skills.length > 0 && (
                  <div className="flex flex-wrap gap-1.5" aria-label={t('skills')}>
                    {c.skills.map((s) => (
                      <Tag key={s}>{s}</Tag>
                    ))}
                  </div>
                )}
                {c.screening && (
                  <section aria-label={t('screening')}>
                    <h3 className="mb-1.5 text-headline">{t('screening')}</h3>
                    <ul className="flex flex-col gap-1 text-callout">
                      {c.screening.answers.map((a) => (
                        <li key={a.key} className="text-text-2">
                          {a.answer}
                        </li>
                      ))}
                    </ul>
                    {c.screening.failures.length > 0 && (
                      <p className="mt-2">
                        <Badge tone="warning">
                          {t('doesNotMeet', {
                            list: c.screening.failures.map((f) => f.question).join('; '),
                          })}
                        </Badge>
                      </p>
                    )}
                  </section>
                )}
                {c.hasResume && (
                  <div>
                    <Button
                      leading={<FileText />}
                      onClick={() =>
                        setViewing({
                          id: i.applicationId,
                          title: t('resumeOf', { name: c.fullName }),
                          typeKey: 'resume',
                          typeName: c.applicationNumber,
                          expiresOn: null,
                          expiry: 'none',
                          daysLeft: null,
                          uploadedAt: i.startsAt,
                        })
                      }
                    >
                      {t('openResume')}
                    </Button>
                  </div>
                )}
                <p className="text-callout text-text-2">{t('noContact')}</p>
              </div>
            )}
          </RecordSection>
        </div>
        <div className="min-w-0">
          {feedback.isError && (
            <Banner tone="negative" title={t('feedbackFailed')} className="mb-4">
              {errorText(feedback.error)}
            </Banner>
          )}
          {feedback.isLoadingError ? null : !mine ? (
            <Skeleton className="h-96" rounded="card" />
          ) : mine.mineStatus === 'submitted' || !writable ? (
            <FeedbackPanel feedback={mine} />
          ) : (
            <ScorecardForm interviewId={id} feedback={mine} />
          )}
        </div>
      </div>
      <DocumentViewerPanel
        document={viewing}
        adapter={adapter}
        onClose={() => setViewing(null)}
        errorText={errorText}
      />
    </Page>
  );
}

function ScorecardForm({
  interviewId,
  feedback,
}: {
  interviewId: string;
  feedback: InterviewFeedback;
}) {
  const t = useTranslations('interviews.scorecard');
  const tr = useTranslations('interviews.recommendation');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const snapshot = feedback.snapshot;
  const draft = feedback.cards.find((c) => c.mine && c.status === 'draft');
  const [ratings, setRatings] = useState<Ratings>({});
  const [recommendation, setRecommendation] = useState<Recommendation | ''>('');
  const [summary, setSummary] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (loaded) return;
    setLoaded(true);
    if (draft) {
      setRatings(draft.ratings);
      setRecommendation((draft.recommendation as Recommendation | null) ?? '');
      setSummary(draft.summary ?? '');
    }
  }, [draft, loaded]);

  const refresh = () => {
    void utils.interviews.scorecard.feedback.invalidate();
    void utils.interviews.mine.list.invalidate();
    void utils.interviews.get.invalidate({ id: interviewId });
  };
  const body = {
    interviewId,
    ratings,
    ...(recommendation ? { recommendation } : {}),
    ...(summary.trim() ? { summary: summary.trim() } : {}),
  };
  const save = trpc.interviews.scorecard.saveDraft.useMutation({
    onSuccess: () => {
      toast({ title: t('draftSaved'), tone: 'positive' });
      refresh();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const submit = trpc.interviews.scorecard.submit.useMutation({
    onSuccess: () => {
      toast({ title: t('submitted'), tone: 'positive' });
      setConfirming(false);
      refresh();
    },
    onError: (error) => {
      setConfirming(false);
      toast({ title: errorText(error), tone: 'negative' });
    },
  });

  if (!snapshot) {
    return (
      <Banner tone="warning" title={t('noTemplateTitle')}>
        {t('noTemplateBody')}
      </Banner>
    );
  }
  const levels = Array.from(
    { length: snapshot.scaleMax - snapshot.scaleMin + 1 },
    (_, k) => snapshot.scaleMin + k,
  );
  const rated = snapshot.competencies.filter((c) => ratings[c.key]).length;
  const complete = rated === snapshot.competencies.length && recommendation !== '';

  return (
    <RecordSection
      data-testid="scorecard-form"
      title={t('title')}
      subtitle={t('subtitle', { round: feedback.interview.roundName })}
    >
      <Banner tone="info" title={t('blindTitle')} className="mb-5">
        {t('blindBody')}
      </Banner>
      <form
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (complete) setConfirming(true);
        }}
      >
        {snapshot.competencies.map((comp) => {
          const entry = ratings[comp.key];
          return (
            <fieldset key={comp.key} className="flex min-w-0 flex-col gap-2 border-0 p-0">
              <legend className="text-headline">{comp.name}</legend>
              {comp.description && <p className="text-callout text-text-2">{comp.description}</p>}
              <SegmentedControl
                aria-label={comp.name}
                value={entry ? String(entry.rating) : ''}
                onValueChange={(v) =>
                  setRatings((r) => ({
                    ...r,
                    [comp.key]: { rating: Number(v), note: r[comp.key]?.note ?? '' },
                  }))
                }
                options={levels.map((n) => ({
                  value: String(n),
                  label: String(n),
                  ariaLabel: `${n} – ${snapshot.scaleLabels[n - snapshot.scaleMin] ?? ''}`,
                }))}
              />
              <p className="min-h-5 text-callout text-text-2" aria-live="polite">
                {entry
                  ? (snapshot.scaleLabels[entry.rating - snapshot.scaleMin] ?? '')
                  : t('rateHint')}
              </p>
              <Field label={t('evidence')} optionalLabel={tc('optional')}>
                <Textarea
                  rows={2}
                  maxLength={1000}
                  value={entry?.note ?? ''}
                  placeholder={t('evidencePlaceholder')}
                  onChange={(e) =>
                    setRatings((r) => ({
                      ...r,
                      [comp.key]: {
                        rating: r[comp.key]?.rating ?? snapshot.scaleMin,
                        note: e.target.value,
                      },
                    }))
                  }
                />
              </Field>
            </fieldset>
          );
        })}
        <Field label={t('recommendation')} required>
          <RadioGroup
            aria-label={t('recommendation')}
            value={recommendation}
            onValueChange={(v) => setRecommendation(v as Recommendation)}
            variant="cards"
            options={RECOMMENDATIONS.map((r) => ({ value: r, label: tr(r) }))}
          />
        </Field>
        <Field label={t('summary')} optionalLabel={tc('optional')} hint={t('summaryHint')}>
          <Textarea
            rows={4}
            maxLength={2000}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <span className="mr-auto text-callout text-text-2" aria-live="polite">
            {complete
              ? t('ready')
              : t('progress', { done: rated, total: snapshot.competencies.length })}
          </span>
          <Button
            type="button"
            loading={save.isPending}
            disabled={rated === 0 && !summary.trim()}
            onClick={() => save.mutate(body)}
          >
            {t('saveDraft')}
          </Button>
          <Button type="submit" variant="primary" disabled={!complete}>
            {t('submit')}
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('confirmTitle')}
        description={t('confirmBody')}
        confirmLabel={t('submit')}
        onConfirm={() => submit.mutate(body)}
      />
    </RecordSection>
  );
}
