'use client';

import {
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  ProgressBar,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, type SurveyResults } from './hooks';

type Question = SurveyResults['questions'][number];
type Counted = Extract<Question, { total: unknown }>;
type Figures = Counted['total'];

/**
 * What a survey's answers say. For an anonymous survey the server sends only what may be said:
 * nothing while it is open, and no group too small; this screen adds nothing to it.
 */
export function ResultsPage({ surveyId }: { surveyId: string }) {
  const t = useTranslations('engagement.results');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const query = trpc.engagement.surveys.results.useQuery({ id: surveyId }, { retry: false });
  const back = { href: `/staff/surveys/manage/${surveyId}`, label: tc('back') };
  if (query.isLoadingError) {
    return (
      <Page width="reading">
        <PageHeader title={t('meta')} back={back} />
        <LoadError query={query} title={tc('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={tc('loading')} />;
  const data = query.data;
  const counts = { answered: data.answered ?? 0, invited: data.invited };
  return (
    <Page width="reading">
      <PageHeader
        title={data.survey.title}
        subtitle={
          data.survey.anonymous ? t('anonymous', { count: data.survey.minGroupSize }) : t('named')
        }
        back={back}
      />
      {query.isError && <LoadError query={query} title={tc('loadFailed')} />}
      {data.state === 'open' ? (
        <EmptyState
          illustration="calendar"
          title={t('openTitle')}
          description={data.answered === null ? t('openBodyUncounted') : t('openBody', counts)}
        />
      ) : data.state === 'too_few' ? (
        <EmptyState
          illustration="chart"
          title={t('fewTitle')}
          description={t('fewBody', {
            answered: counts.answered,
            count: data.survey.minGroupSize,
          })}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-callout text-text-2">{t('answered', counts)}</p>
          {data.questions.map((q) => (
            <QuestionCard key={q.id} question={q} data={data} />
          ))}
          {data.named && <Named data={data} />}
        </div>
      )}
    </Page>
  );
}

type ResultsWords = ReturnType<typeof useTranslations<'engagement.results'>>;

function headline(t: ResultsWords, figures: Figures) {
  if (figures.enps) return t('enps', { score: figures.enps.score });
  if (figures.averageTenths !== null) {
    return t('average', { value: (figures.averageTenths / 10).toFixed(1) });
  }
  return t('count', { count: figures.answered });
}

function Bars({ question, figures }: { question: Counted; figures: Figures }) {
  const t = useTranslations('engagement.results');
  if (figures.enps) {
    return <p className="text-callout text-text-2">{t('enpsParts', { ...figures.enps })}</p>;
  }
  const labels =
    question.kind === 'scale' ? figures.counts.map((_, i) => String(i + 1)) : question.options;
  return (
    <ul className="flex flex-col gap-2">
      {figures.counts.map((count, i) => (
        <li key={i} className="grid grid-cols-[minmax(0,8rem)_1fr_2.5rem] items-center gap-3">
          <span className="truncate text-callout">{labels[i]}</span>
          <ProgressBar
            value={figures.answered ? Math.round((100 * count) / figures.answered) : 0}
            label={`${labels[i]}: ${t('count', { count })}`}
          />
          <span className="num text-right text-callout">{count}</span>
        </li>
      ))}
    </ul>
  );
}

function QuestionCard({ question, data }: { question: Question; data: SurveyResults }) {
  const t = useTranslations('engagement.results');
  const ta = useTranslations('engagement.attribute');
  const before = data.previous?.questions.find((q) => q.id === question.id);
  return (
    <Card data-testid="result" data-kind={question.kind}>
      <CardHeader title={question.prompt} />
      {!question.shown ? (
        <p className="text-callout text-text-2">{t('hidden')}</p>
      ) : question.kind === 'text' ? (
        <>
          <h3 className="mb-2 text-callout font-medium">{t('texts')}</h3>
          <ul className="flex flex-col gap-2" data-testid="result-texts">
            {question.texts.map((text, i) => (
              <li key={i} className="whitespace-pre-wrap break-words text-body">
                {text}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p className="num mb-3 text-title-2" data-testid="result-total">
            {headline(t, question.total)}
          </p>
          <Bars question={question} figures={question.total} />
          {before && before.shown && before.kind !== 'text' && (
            <p className="mt-2 text-callout text-text-2">
              {t('before', { value: headline(t, before.total) })}
            </p>
          )}
          {question.breakdowns.map((b) => (
            <section key={b.attribute} className="mt-4" data-testid="breakdown">
              <h3 className="mb-2 text-callout font-medium">
                {t('by', { attribute: ta(b.attribute as 'department') })}
              </h3>
              {b.groups.length === 0 ? (
                <p className="text-callout text-text-2">{t('noGroups')}</p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {b.groups.map((g) => (
                    <li key={g.value} className="flex justify-between gap-3 text-body">
                      <span className="min-w-0 truncate">
                        {data.labels[b.attribute]?.[g.value] ?? g.value}
                      </span>
                      <span className="num shrink-0">
                        {headline(t, g.figures)} · {t('count', { count: g.figures.answered })}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {b.withheld && b.groups.length > 0 && (
                <p className="mt-1 text-callout text-text-2">{t('withheld')}</p>
              )}
            </section>
          ))}
        </>
      )}
    </Card>
  );
}

function Named({ data }: { data: SurveyResults }) {
  const t = useTranslations('engagement.results');
  const say = (question: Question, value: number | readonly number[] | string | undefined) => {
    if (value === undefined) return '—';
    if (question.kind === 'single') return question.options[value as number] ?? '—';
    if (question.kind === 'multiple') {
      return (value as readonly number[]).map((i) => question.options[i]).join(', ');
    }
    return String(value);
  };
  return (
    <Card>
      <CardHeader title={t('people')} />
      <ul className="flex flex-col divide-y divide-border">
        {data.named!.map((row, i) => (
          <li key={i} className="py-3">
            <p className="text-body font-medium">{row.name}</p>
            <ul className="text-callout text-text-2">
              {data.questions.map((q) => (
                <li key={q.id}>
                  {q.prompt}: {say(q, row.answers[q.id])}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}
