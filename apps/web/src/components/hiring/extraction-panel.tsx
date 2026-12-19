'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  SegmentedControl,
  Skeleton,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { PIPELINE_PATHS, usePipelineErrorText } from './pipeline-hooks';
import {
  FieldEditor,
  fromEditState,
  toEditState,
  useFieldSummary,
  type EditState,
  type FieldKey,
} from './profile-fields';
import { useUserActive } from '../../lib/user-activity';

type Choice = 'accepted' | 'edited' | 'rejected' | 'pending';

/**
 * Suggested profile fields read from the resume. Nothing reaches the profile until a person
 * accepts, edits or rejects each field here; the text is shown as plain text.
 */
export function ExtractionPanel({
  applicationId,
  canManage,
  hasResume,
}: {
  applicationId: string;
  canManage: boolean;
  hasResume: boolean;
}) {
  const t = useTranslations('pipeline.extraction');
  const tf = useTranslations('pipeline.profile');
  const summary = useFieldSummary();
  const errorText = usePipelineErrorText();
  const utils = trpc.useUtils();
  const active = useUserActive();
  const query = trpc.pipeline.extraction.get.useQuery(
    { applicationId },
    {
      retry: false,
      refetchInterval: (q) =>
        active && ['queued', 'running'].includes(q.state.data?.run?.status ?? '') ? 3_000 : false,
    },
  );
  const request = trpc.pipeline.extraction.request.useMutation({
    onSuccess: () => {
      toast({ title: t('queued'), tone: 'positive' });
      void utils.pipeline.extraction.get.invalidate({ applicationId });
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const decide = trpc.pipeline.extraction.decide.useMutation({
    onSuccess: (result) => {
      toast({ title: t('confirmed', { count: result.applied.length }), tone: 'positive' });
      void utils.pipeline.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });

  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [edits, setEdits] = useState<Record<string, EditState>>({});
  const runId = query.data?.run?.id;
  useEffect(() => {
    setChoices({});
    setEdits({});
  }, [runId, applicationId]);

  if (query.isLoading) return <Skeleton className="h-48" rounded="card" />;
  if (query.isLoadingError) {
    return (
      <LoadError query={query} title={t('loadFailed')}>
        {errorText(query.error)}
      </LoadError>
    );
  }
  const data = query.data!;
  const run = data.run;

  const header = (
    <>
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          canManage && data.availability === 'ready' && hasResume ? (
            <Button
              loading={request.isPending}
              disabled={run?.status === 'queued' || run?.status === 'running'}
              onClick={() => request.mutate({ applicationId })}
            >
              {run ? t('again') : t('read')}
            </Button>
          ) : undefined
        }
      />
      {/* A refresh that failed keeps what is on screen, with the error above it. */}
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={t('loadFailed')}>
            {errorText(query.error)}
          </LoadError>
        </div>
      )}
    </>
  );

  if (data.availability === 'not_configured') {
    return (
      <Card>
        {header}
        <Banner tone="info" title={t('notConfigured')}>
          {t('notConfiguredBody')}
        </Banner>
      </Card>
    );
  }
  if (data.availability === 'disabled') {
    return (
      <Card>
        {header}
        <Banner
          tone="info"
          title={t('disabled')}
          action={
            canManage ? (
              <Button asChild size="sm">
                <Link href={`${PIPELINE_PATHS.settings}?tab=extraction`}>{t('openSettings')}</Link>
              </Button>
            ) : undefined
          }
        >
          {t('disabledBody')}
        </Banner>
      </Card>
    );
  }
  if (!hasResume) {
    return (
      <Card>
        {header}
        <p className="text-callout text-text-2">{t('noResume')}</p>
      </Card>
    );
  }
  if (!run) {
    return (
      <Card>
        {header}
        <p className="text-callout text-text-2">{t('notRead')}</p>
      </Card>
    );
  }
  if (run.status === 'queued' || run.status === 'running') {
    return (
      <Card>
        {header}
        <div role="status" className="flex flex-col gap-2">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <p className="text-callout text-text-2">{t('reading')}</p>
        </div>
      </Card>
    );
  }
  if (run.status !== 'done' || data.suggestions.length === 0) {
    return (
      <Card>
        {header}
        <Banner tone="warning" title={t('failed')}>
          {t(
            `failureCodes.${(['no_resume', 'nothing_usable', 'too_large', 'unsupported_format', 'unreadable', 'not_configured', 'refused', 'rate_limited', 'network', 'auth', 'too_long', 'empty'].includes(run.errorCode ?? '') ? run.errorCode : 'other') as 'other'}`,
          )}
        </Banner>
      </Card>
    );
  }

  const choiceOf = (key: FieldKey, decided: string): Choice =>
    choices[key] ?? (decided === 'pending' ? 'pending' : (decided as Choice));
  const pendingChanges = data.suggestions.filter((s) => {
    const c = choices[s.key];
    return c !== undefined && c !== 'pending';
  });

  const submit = () => {
    const decisions = pendingChanges.map((s) => {
      const c = choices[s.key]!;
      if (c === 'edited') {
        const value = fromEditState(s.key, edits[s.key] ?? toEditState(s.key, s.value));
        return { key: s.key, decision: 'edited' as const, value };
      }
      return { key: s.key, decision: c as 'accepted' | 'rejected' };
    });
    decide.mutate({ extractionId: run.id, decisions });
  };

  return (
    <Card>
      {header}
      <Banner tone="info" title={t('suggestionsOnly')}>
        {t('suggestionsOnlyBody')}
      </Banner>
      <ul className="mt-4 flex flex-col divide-y divide-border" data-testid="extraction-fields">
        {data.suggestions.map((s) => {
          const choice = choiceOf(s.key, s.decision);
          const editing = choices[s.key] === 'edited';
          return (
            <li key={s.key} className="flex flex-col gap-2 py-4" data-field={s.key}>
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="text-callout font-semibold">{tf(`fields.${s.key}`)}</h4>
                <Badge
                  tone={
                    s.confidence >= 0.8 ? 'positive' : s.confidence >= 0.5 ? 'warning' : 'neutral'
                  }
                >
                  {t('confidence', { percent: Math.round(s.confidence * 100) })}
                </Badge>
                {s.decision !== 'pending' && !choices[s.key] && (
                  <Badge tone={s.decision === 'rejected' ? 'neutral' : 'positive'}>
                    {t(`decided.${s.decision as 'accepted'}`)}
                  </Badge>
                )}
              </div>
              <p className="whitespace-pre-wrap text-body">{summary(s.key, s.value)}</p>
              {s.snippet && (
                <p className="rounded-control bg-surface-2 px-3 py-2 text-caption text-text-2">
                  <span className="sr-only">{t('snippet')}: </span>“{s.snippet}”
                </p>
              )}
              {canManage && (
                <SegmentedControl
                  size="sm"
                  aria-label={t('decisionFor', { field: tf(`fields.${s.key}`) })}
                  value={choice === 'pending' ? ('pending' as Choice) : choice}
                  onValueChange={(next) => {
                    setChoices((c) => ({ ...c, [s.key]: next }));
                    if (next === 'edited' && !edits[s.key]) {
                      setEdits((e) => ({
                        ...e,
                        [s.key]: toEditState(s.key, s.decidedValue ?? s.value),
                      }));
                    }
                  }}
                  options={
                    [
                      { value: 'accepted', label: t('accept') },
                      { value: 'edited', label: t('edit') },
                      { value: 'rejected', label: t('reject') },
                    ] as { value: Choice; label: string }[]
                  }
                />
              )}
              {editing && (
                <FieldEditor
                  fieldKey={s.key}
                  idPrefix="extract"
                  state={edits[s.key] ?? toEditState(s.key, s.value)}
                  onChange={(next) => setEdits((e) => ({ ...e, [s.key]: next }))}
                />
              )}
            </li>
          );
        })}
      </ul>
      {canManage && (
        <div className="mt-2 flex justify-end">
          <Button
            loading={decide.isPending}
            disabled={pendingChanges.length === 0}
            onClick={submit}
          >
            {t('confirm', { count: pendingChanges.length })}
          </Button>
        </div>
      )}
    </Card>
  );
}
