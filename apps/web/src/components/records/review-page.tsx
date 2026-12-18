'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Page,
  PageHeader,
  PageSkeleton,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { useCan } from '../org/hooks';
import { LoadError } from '../load-error';
import { ApprovalActions } from './approval-actions';
import { NoOtherApprover } from './no-other-approver';
import { changeTone } from './my-changes-page';
import { day, openLink, useErrorText, useFail, useNs, type T } from './shared';

const HIDDEN = new Set(['id', 'priority']);
const DATES = new Set(['dateOfBirth', 'dateOfMarriage', 'fromDate', 'toDate']);

function words(name: string, value: unknown, option: T): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return option(value ? 'yes' : 'no');
  if (name === 'shareBp') return `${Number(value) / 100}%`;
  if (DATES.has(name)) return day(String(value));
  const text = String(value);
  return option.has(text) ? option(text) : text;
}

function Values({ values, empty }: { values: Record<string, unknown>; empty: string }) {
  const tf = useNs('records.field');
  const to = useNs('records.option');
  const entries = Object.entries(values).filter(([name]) => !HIDDEN.has(name));
  if (entries.length === 0) return <p className="text-callout text-text-2">{empty}</p>;
  return (
    <dl className="flex flex-col gap-3">
      {entries.map(([name, value]) => (
        <div key={name}>
          <dt className="text-callout text-text-2">{tf.has(name) ? tf(name) : name}</dt>
          <dd className="break-words text-body">
            {name === 'remove' ? (
              tf('remove')
            ) : Array.isArray(value) ? (
              <ul>
                {(value as Record<string, unknown>[]).map((n, i) => (
                  <li key={i}>
                    {String(n.fullName)} ({String(n.relation)}) · {words('shareBp', n.shareBp, to)}
                  </li>
                ))}
              </ul>
            ) : (
              words(name, value, to)
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Before and after of one request, its papers and the decision. */
export function ReviewPage({ requestId }: { requestId: string }) {
  const t = useNs('records.review');
  const ts = useNs('records.section');
  const tst = useNs('records.status');
  const errorText = useErrorText();
  const fail = useFail();
  const { can } = useCan();
  const query = trpc.records.changes.get.useQuery({ requestId }, { retry: false });
  const download = trpc.records.changes.download.useMutation();
  const revealIdentifier = trpc.people.identifiers.reveal.useMutation();
  const revealBank = trpc.people.bank.reveal.useMutation();
  const [asking, setAsking] = useState(false);
  const [shown, setShown] = useState<string | null>(null);

  if (query.isLoadingError)
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('before')} />;
  const request = query.data;
  const sealed = request.section === 'identifier' || request.section === 'bank';
  const kind = request.section === 'bank' ? 'bank_account' : String(request.after.kind ?? '');
  const canReveal =
    sealed && !request.own && request.status === 'pending' && can(`sensitive.${kind}.reveal`);

  const reveal = (reason: string) => {
    const done = (result: { value: string }) => {
      setShown(result.value);
      setAsking(false);
    };
    const record = request.sealedRecordId!;
    const options = { onSuccess: done, onError: fail };
    if (request.section === 'bank')
      revealBank.mutate({ personId: request.personId, accountId: record, reason }, options);
    else
      revealIdentifier.mutate(
        { personId: request.personId, identifierId: record, reason },
        options,
      );
  };

  return (
    <Page width="reading">
      <PageHeader
        back={
          request.own
            ? { href: '/staff/me/changes', label: t('backMine') }
            : { href: '/staff/people/changes', label: t('back') }
        }
        title={`${ts(request.section)}: ${request.personName}`}
        subtitle={t('effective', { date: day(request.effectiveFrom) })}
        meta={<Badge tone={changeTone[request.status]}>{tst(request.status)}</Badge>}
      />
      {/* A refresh that failed leaves the request on screen with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {request.status === 'pending' && request.approvalRequestId && (
        <NoOtherApprover requestId={request.approvalRequestId} takeBack />
      )}
      {request.changedSince && (
        <Banner tone="warning" title={t('changedTitle')} className="mb-4">
          {t('changedBody')}
          <div className="mt-3" data-testid="on-record-now">
            <Values values={request.changedSince.current} empty={t('gone')} />
          </div>
        </Banner>
      )}
      <div className="grid gap-4 sm:grid-cols-2" data-testid="before-after">
        <Card>
          <CardHeader title={t('before')} />
          <Values values={request.before} empty={t('nothing')} />
        </Card>
        <Card>
          <CardHeader title={t('after')} />
          <Values values={request.after} empty={t('nothing')} />
          {canReveal && !shown && (
            <Button size="sm" className="mt-4" onClick={() => setAsking(true)}>
              {t('reveal')}
            </Button>
          )}
          {shown && (
            <p className="mt-4 break-all text-body" data-testid="revealed">
              {t('revealed')}: <strong className="tabular-nums">{shown}</strong>
            </p>
          )}
        </Card>
      </div>
      <Card className="mt-4">
        <CardHeader title={t('documents')} />
        {request.documents.length === 0 && (
          <p className="text-callout text-text-2">{t('noDocuments')}</p>
        )}
        <ul className="flex flex-col gap-2">
          {request.documents.map((doc) => (
            <li key={doc.id} className="flex items-center justify-between gap-3">
              <span className="min-w-0 truncate">{doc.title}</span>
              <Button
                size="sm"
                onClick={() =>
                  download.mutate(
                    { requestId, documentId: doc.id },
                    { onSuccess: openLink, onError: fail },
                  )
                }
              >
                {t('open')}
              </Button>
            </li>
          ))}
        </ul>
        {request.note && (
          <p className="mt-4 text-callout">
            <span className="text-text-2">{t('note')}: </span>
            {request.note}
          </p>
        )}
        {request.decidedBy && (
          <p className="mt-4 text-callout text-text-2">
            {t('decided', { name: request.decidedBy })}
            {request.decisionComment ? ` · ${request.decisionComment}` : ''}
          </p>
        )}
        {request.can.decide && (
          <div className="mt-4 flex flex-wrap gap-2">
            <ApprovalActions
              sendBack
              entityType={
                request.section === 'identifier'
                  ? 'people.identifier_change'
                  : request.section === 'bank'
                    ? 'people.bank_change'
                    : 'people.profile_change'
              }
              entityId={sealed ? request.sealedRecordId! : request.id}
            />
          </div>
        )}
      </Card>
      <ReasonDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('revealTitle')}
        label={t('revealReason')}
        confirm={t('reveal')}
        loading={revealBank.isPending || revealIdentifier.isPending}
        onConfirm={reveal}
      />
    </Page>
  );
}
