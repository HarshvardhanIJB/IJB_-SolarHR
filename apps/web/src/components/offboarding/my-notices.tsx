'use client';

import { Banner, Button, Card, CardHeader, Field, Textarea, toast } from '@solarhr/ui';
import type { MyAbsence } from '@solarhr/module-offboarding';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { openLink, Row, useNs } from '../records/shared';
import { day, useExitError, useExitFail } from './shared';

/** The notices the company sent the person about an absence, and their own replies. */
export function MyNotices() {
  const errorText = useExitError();
  const query = trpc.offboarding.absence.mine.useQuery(undefined, { retry: false });
  // A notice with a date to reply by may be waiting: a failed read is said, never shown as none.
  if (query.isLoadingError) return <LoadError query={query} title={errorText(query.error)} />;
  if (!query.data) return null;
  return (
    <>
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      {query.data.map((c) => (
        <Case key={c.id} data={c} />
      ))}
    </>
  );
}

function Case({ data }: { data: MyAbsence }) {
  const t = useNs('offboarding.myNotices');
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const link = trpc.offboarding.absence.document.useMutation();
  const reply = trpc.offboarding.absence.reply.useMutation();
  const [text, setText] = useState('');
  const open = (documentId: string, versionId: string | null) =>
    link.mutate(
      { caseId: data.id, documentId, ...(versionId ? { versionId } : {}) },
      { onSuccess: openLink, onError: fail },
    );
  return (
    <Card data-testid="my-notices">
      <CardHeader title={t('title')} subtitle={t('subtitle', { date: day(data.absentFrom) })} />
      {data.open && <Banner tone="warning" title={t('please')} />}
      <ul>
        {data.notices.map((n) => (
          <Row
            key={n.step}
            testId="my-notice"
            actions={
              <Button size="sm" onClick={() => open(n.documentId, n.versionId)}>
                {t('read')}
              </Button>
            }
          >
            <p className="text-body">{t('notice', { step: n.step })}</p>
            <p className="text-callout text-text-2">
              {n.replyDueOn
                ? t('replyBy', { date: day(n.replyDueOn) })
                : t('sent', { date: day(n.sentOn) })}
            </p>
          </Row>
        ))}
        {data.replies.map((r, i) => (
          <Row key={`reply-${i}`} testId="my-reply">
            <p className="text-callout text-text-2">
              {t('yourReply', { date: day(r.receivedOn) })}
            </p>
            {r.text && <p className="text-body whitespace-pre-wrap">{r.text}</p>}
            {r.unreadable && <p className="text-callout text-negative">{t('unreadable')}</p>}
            {r.documentId && (
              <Button size="sm" variant="ghost" onClick={() => open(r.documentId!, r.versionId)}>
                {t('read')}
              </Button>
            )}
          </Row>
        ))}
      </ul>
      {data.open && (
        <div className="mt-4 flex flex-col gap-3 border-t border-border pt-4">
          <Field label={t('write')}>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={4000}
              data-testid="my-reply-text"
            />
          </Field>
          <div>
            <Button
              variant="primary"
              disabled={text.trim().length < 3}
              loading={reply.isPending}
              data-testid="my-reply-send"
              onClick={() =>
                reply.mutate(
                  { caseId: data.id, text },
                  {
                    onSuccess: () => {
                      setText('');
                      toast({ title: t('replied'), tone: 'positive' });
                      void utils.offboarding.invalidate();
                    },
                    onError: fail,
                  },
                )
              }
            >
              {t('send')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
