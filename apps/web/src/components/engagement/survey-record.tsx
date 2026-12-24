'use client';

import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Page,
  PageHeader,
  PageSkeleton,
  formatDate,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useAccess, useErrorText, type SurveyDraft } from './hooks';
import { SurveyEditor } from './survey-editor';

/** A new survey, a draft to edit, or a published one to follow and close. */
export function SurveyRecordPage({ surveyId }: { surveyId: string | null }) {
  const access = useAccess();
  const t = useTranslations('engagement.editor');
  const tm = useTranslations('engagement.manage');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const query = trpc.engagement.surveys.get.useQuery(
    { id: surveyId! },
    { enabled: surveyId !== null, retry: false, refetchOnWindowFocus: false },
  );
  const back = { href: '/staff/surveys/manage', label: tm('title') };
  if (!access) return <PageSkeleton kind="record" label={tc('loading')} />;
  const { today, canReadResults: canRead } = access;
  if (surveyId === null) {
    return (
      <Page width="reading">
        <PageHeader title={t('newTitle')} back={back} />
        <SurveyEditor today={today} />
      </Page>
    );
  }
  if (query.isLoadingError) {
    return (
      <Page width="reading">
        <PageHeader title={tm('title')} back={back} />
        <LoadError query={query} title={tc('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={tc('loading')} />;
  const survey = query.data;
  const draft = survey.status === 'draft';
  return (
    <Page width="reading">
      <PageHeader title={draft ? t('editTitle') : survey.title} back={back} />
      {draft ? (
        <SurveyEditor survey={survey} today={today} />
      ) : (
        <Published survey={survey} canRead={canRead} />
      )}
    </Page>
  );
}

function Published({ survey, canRead }: { survey: SurveyDraft; canRead: boolean }) {
  const t = useTranslations('engagement.record');
  const tm = useTranslations('engagement.manage');
  const ts = useTranslations('engagement.surveys');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [closing, setClosing] = useState(false);
  const done = (message: string) => ({
    onSuccess: () => {
      toast({ title: message, tone: 'positive' as const });
      void utils.engagement.surveys.invalidate();
    },
    onError: (error: unknown) => toast({ title: errorText(error), tone: 'negative' as const }),
  });
  const close = trpc.engagement.surveys.close.useMutation(done(t('closed')));
  const stop = trpc.engagement.surveys.stopRepeating.useMutation(done(t('stopped')));
  const open = survey.status === 'open' || survey.status === 'scheduled';
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={open ? 'positive' : 'neutral'}>
          {tm(`status.${survey.status as 'open' | 'scheduled' | 'closed'}`)}
        </Badge>
        <Badge tone={survey.anonymous ? 'accent' : 'warning'} icon={false}>
          {survey.anonymous ? ts('anonymous') : ts('named')}
        </Badge>
        <span className="text-callout text-text-2">
          {formatDate(survey.opensOn, 'en-IN', 'short')} –{' '}
          {formatDate(survey.closesOn, 'en-IN', 'short')}
        </span>
      </div>
      <ol className="list-decimal pl-5 text-body">
        {survey.questions.map((q) => (
          <li key={q.id}>{q.prompt}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-3">
        {canRead && (
          <Button asChild variant="primary">
            <Link href={`/staff/surveys/manage/${survey.id}/results`}>{t('seeResults')}</Link>
          </Button>
        )}
        {open && (
          <Button variant="secondary" loading={close.isPending} onClick={() => setClosing(true)}>
            {t('close')}
          </Button>
        )}
        {survey.repeats !== 'none' && (
          <Button
            variant="ghost"
            loading={stop.isPending}
            onClick={() => stop.mutate({ id: survey.id })}
          >
            {t('stop')}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={closing}
        onOpenChange={setClosing}
        title={t('closeTitle')}
        description={t('closeBody')}
        confirmLabel={t('close')}
        onConfirm={() => {
          setClosing(false);
          close.mutate({ id: survey.id });
        }}
      />
    </Card>
  );
}
