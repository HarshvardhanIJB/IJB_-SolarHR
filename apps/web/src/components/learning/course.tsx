'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardGrid,
  Checkbox,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  RadioGroup,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { LoadError } from '../load-error';
import { dayFirst, openLink, useErrorText, useRefresh, type CourseView } from './hooks';
import { ErrorBanner, LinkButton, Note, Section, SessionCard, StateBadge } from './parts';
import { useOrgToday } from '../org-today';

export function CataloguePage() {
  const t = useTranslations('learning.catalogue');
  const tc = useTranslations('learning.categories');
  const list = trpc.learning.catalogue.list.useQuery(undefined, { retry: false });
  if (list.isLoading) return <PageSkeleton kind="collection" label={t('loading')} />;
  if (!list.data) {
    return (
      <Page>
        <LoadError query={list} />
      </Page>
    );
  }
  return (
    <Page>
      <div data-testid="catalogue-page">
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle')}
          back={{ href: '/staff/learning', label: t('back') }}
        />
        {list.data.length === 0 ? (
          <EmptyState
            illustration="documents"
            title={t('emptyTitle')}
            description={t('emptyText')}
          />
        ) : (
          <CardGrid>
            {list.data.map((row) => (
              <Link
                key={row.id}
                href={`/staff/learning/courses/${row.id}`}
                className="block h-full rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
                data-testid="course-card"
                data-name={row.name}
              >
                <Card interactive className="flex h-full flex-col gap-2">
                  <span className="text-body font-medium text-text">{row.name}</span>
                  <span className="flex flex-wrap gap-2">
                    <Badge tone="neutral">{tc(row.category)}</Badge>
                    {row.assessed && <Badge tone="accent">{t('assessed')}</Badge>}
                    {!row.active && <Badge tone="warning">{t('retired')}</Badge>}
                  </span>
                  <Note>{row.description}</Note>
                </Card>
              </Link>
            ))}
          </CardGrid>
        )}
      </div>
    </Page>
  );
}

function Items({ course }: { course: CourseView }) {
  const t = useTranslations('learning.course');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const [video, setVideo] = useState<{ itemId: string; url: string } | null>(null);
  const fail = (error: unknown) => toast({ tone: 'negative', title: errorText(error) });
  const open = trpc.learning.catalogue.openItem.useMutation({
    onSuccess: (result, input) => {
      if (result.kind === 'video_file') setVideo({ itemId: input.itemId, url: result.url });
      else openLink(result.url);
    },
    onError: fail,
  });
  const done = trpc.learning.catalogue.itemDone.useMutation({
    onSuccess: (result) => {
      void refresh();
      if (result.completed) toast({ tone: 'positive', title: t('completed') });
    },
    onError: fail,
  });
  if (course.items.length === 0) return <Note>{t('noContent')}</Note>;
  return (
    <ul className="flex flex-col gap-3">
      {course.items.map((item) => (
        <li key={item.id} data-testid="course-item" data-title={item.title}>
          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words text-body font-medium text-text">
                {item.title}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                <Badge tone="neutral">{t(`kinds.${item.kind}`)}</Badge>
                {item.done && <Badge tone="positive">{t('itemDone')}</Badge>}
              </span>
            </div>
            {video?.itemId === item.id && (
              // The browser's own player: no third-party player and nothing transcoded.
              <video
                controls
                playsInline
                preload="metadata"
                src={video.url}
                className="w-full rounded-card"
                aria-label={item.title}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!item.url && !item.hasFile}
                onClick={() => open.mutate({ itemId: item.id })}
                data-testid="item-open"
              >
                {item.kind === 'video_file' ? t('play') : t('open')}
              </Button>
              {!item.done && (
                <Button onClick={() => done.mutate({ itemId: item.id })} data-testid="item-done">
                  {t('markDone')}
                </Button>
              )}
            </div>
          </Card>
        </li>
      ))}
    </ul>
  );
}

/**
 * The assessment of a training. The questions come without their answers; the server marks them.
 */
function Assessment({ trainingId }: { trainingId: string }) {
  const t = useTranslations('learning.assessment');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const mine = trpc.learning.assessment.mine.useQuery({ trainingId }, { retry: false });
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [result, setResult] = useState<{
    scorePercent: number;
    passed: boolean;
    attemptsLeft: number;
  } | null>(null);
  // A refusal means what is on screen is out of date too, so both ways refresh.
  const start = trpc.learning.assessment.start.useMutation({
    onSuccess: () => {
      setAnswers({});
      setResult(null);
    },
    onSettled: () => void refresh(),
  });
  const submit = trpc.learning.assessment.submit.useMutation({
    onSuccess: (marked) => setResult(marked),
    onSettled: () => void refresh(),
  });
  const certificate = trpc.learning.assessment.certificate.useMutation({
    onSuccess: (file) => {
      if (file.status === 'ready') openLink(file.url);
      else toast({ tone: 'info', title: t(file.status) });
    },
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const data = mine.data;
  if (!data) return null;
  const open = data.open;
  const complete = open?.questions.every((q) => (answers[q.id]?.length ?? 0) > 0) ?? false;
  const left = Math.max(0, data.attemptsAllowed - data.attemptsUsed);
  return (
    <Section title={t('title')} testId="assessment">
      <Card className="flex flex-col gap-4">
        <Note>
          {t('rules', {
            pass: data.passPercent,
            attempts: data.attemptsAllowed,
            questions: data.questionCount,
          })}
        </Note>
        {result && (
          <div data-testid="assessment-result">
            <Banner
              tone={result.passed ? 'positive' : 'warning'}
              title={t(result.passed ? 'passedTitle' : 'failedTitle', {
                score: result.scorePercent,
              })}
            >
              {result.passed ? t('passedText') : t('failedText', { count: result.attemptsLeft })}
            </Banner>
          </div>
        )}
        {data.passed ? (
          <>
            {!result && <p className="text-body text-text">{t('alreadyPassed')}</p>}
            {data.passedAttemptId && (
              <Button
                loading={certificate.isPending}
                onClick={() => certificate.mutate({ attemptId: data.passedAttemptId! })}
                data-testid="assessment-certificate"
              >
                {t('certificate')}
              </Button>
            )}
          </>
        ) : data.done ? (
          <p className="text-body text-text" data-testid="assessment-done">
            {t('done')}
          </p>
        ) : open ? (
          <form
            className="flex flex-col gap-6"
            data-testid="assessment-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (complete) submit.mutate({ attemptId: open.attemptId, answers });
            }}
          >
            {open.questions.map((question, index) => (
              <fieldset key={question.id} className="flex flex-col gap-3" data-testid="question">
                <legend className="text-body font-medium text-text">
                  {index + 1}. {question.text}
                </legend>
                {question.multiple ? (
                  <>
                    <Note>{t('chooseAll')}</Note>
                    {question.options.map((option) => (
                      <Checkbox
                        key={option.id}
                        label={option.text}
                        checked={answers[question.id]?.includes(option.id) ?? false}
                        onCheckedChange={(v) =>
                          setAnswers((prev) => {
                            const now = prev[question.id] ?? [];
                            return {
                              ...prev,
                              [question.id]:
                                v === true
                                  ? [...now, option.id]
                                  : now.filter((x) => x !== option.id),
                            };
                          })
                        }
                      />
                    ))}
                  </>
                ) : (
                  <RadioGroup
                    aria-label={question.text}
                    value={answers[question.id]?.[0] ?? ''}
                    onValueChange={(v) => setAnswers((prev) => ({ ...prev, [question.id]: [v] }))}
                    options={question.options.map((o) => ({ value: o.id, label: o.text }))}
                  />
                )}
              </fieldset>
            ))}
            <Button
              variant="primary"
              type="submit"
              loading={submit.isPending}
              disabled={!complete}
              data-testid="assessment-submit"
            >
              {t('submit')}
            </Button>
          </form>
        ) : !data.assigned ? (
          <p className="text-body text-text" data-testid="assessment-not-assigned">
            {t('notAssigned')}
          </p>
        ) : left > 0 ? (
          <Button
            variant="primary"
            loading={start.isPending}
            disabled={data.questionCount === 0}
            onClick={() => start.mutate({ trainingId })}
            data-testid="assessment-start"
          >
            {data.attemptsUsed === 0 ? t('start') : t('again', { count: left })}
          </Button>
        ) : (
          <p className="text-body text-text">{t('noneLeft')}</p>
        )}
        {(start.isError || submit.isError) && (
          <ErrorBanner text={errorText(start.error ?? submit.error)} testId="assessment-error" />
        )}
      </Card>
    </Section>
  );
}

export function CoursePage({ trainingId }: { trainingId: string }) {
  const t = useTranslations('learning.course');
  const tc = useTranslations('learning.categories');
  const { can } = useCan();
  const today = useOrgToday();
  const course = trpc.learning.catalogue.course.useQuery({ trainingId }, { retry: false });
  const until = `${Number(today.slice(0, 4)) + 1}${today.slice(4, 7)}-28`;
  const sessions = trpc.learning.sessions.list.useQuery(
    { from: today, to: until, trainingId },
    { retry: false },
  );
  if (course.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!course.data) {
    return (
      <Page>
        <LoadError query={course} />
      </Page>
    );
  }
  const data = course.data;
  const upcoming = (sessions.data ?? []).filter((s) => s.status === 'scheduled');
  return (
    <Page width="reading">
      <div data-testid="course-page">
        <PageHeader
          title={data.training.name}
          subtitle={data.training.description || undefined}
          back={{ href: '/staff/learning/catalogue', label: t('back') }}
          meta={
            <>
              <Badge tone="neutral">{tc(data.training.category)}</Badge>
              {data.assignment && <StateBadge state={data.assignment.state} />}
            </>
          }
          {...(can('learning.catalogue.manage')
            ? {
                actions: (
                  <LinkButton href={`/staff/settings/learning/trainings/${trainingId}`}>
                    {t('edit')}
                  </LinkButton>
                ),
              }
            : {})}
        />
        {data.assignment && (
          <p className="mb-6 text-body text-text" data-testid="course-assignment">
            {data.assignment.completedOn
              ? t('doneOn', { date: dayFirst(data.assignment.completedOn) })
              : t('dueOn', { date: dayFirst(data.assignment.dueOn) })}
          </p>
        )}
        <Section title={t('content')}>
          <Items course={data} />
        </Section>
        {data.assessed && <Assessment trainingId={trainingId} />}
        <Section title={t('sessions')}>
          {upcoming.length === 0 ? (
            <Note>{t('noSessions')}</Note>
          ) : (
            <ul className="flex flex-col gap-3">
              {upcoming.map((session) => (
                <SessionCard key={session.id} session={session} />
              ))}
            </ul>
          )}
        </Section>
      </div>
    </Page>
  );
}
