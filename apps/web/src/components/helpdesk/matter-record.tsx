'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Field,
  Page,
  RecordPage,
  Select,
  TabPanel,
  Textarea,
  Timeline,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { dayFirst, useErrorText, whenText, type MatterDetail } from './hooks';
import { MatterBadges, useStageText } from './matters-page';
import { ErrorBanner } from './parts';

type Audience = 'complainant' | 'respondent' | 'both';

function useMatterActions(id: string) {
  const utils = trpc.useUtils();
  const done = () => {
    void utils.helpdesk.confidential.matters.get.invalidate({ id });
    void utils.helpdesk.confidential.matters.list.invalidate();
  };
  const m = trpc.helpdesk.confidential.matters;
  return {
    entry: m.entry.useMutation({ onSuccess: done }),
    serve: m.serve.useMutation({ onSuccess: done }),
    advance: m.advance.useMutation({ onSuccess: done }),
    conciliation: m.conciliation.useMutation({ onSuccess: done }),
    withdraw: m.withdraw.useMutation({ onSuccess: done }),
    appeal: m.appeal.useMutation({ onSuccess: done }),
    respondentAppeal: m.respondentAppeal.useMutation({ onSuccess: done }),
    conflict: m.conflict.useMutation({ onSuccess: done }),
    open: m.openToMember.useMutation({ onSuccess: done }),
    attach: m.attach.useMutation({ onSuccess: done }),
  };
}
type Actions = ReturnType<typeof useMatterActions>;

function Composer({ detail, actions }: { detail: MatterDetail; actions: Actions }) {
  const t = useTranslations('helpdesk.matter');
  const [body, setBody] = useState('');
  const [kind, setKind] = useState<'note' | 'notice' | 'decision' | 'appeal'>('note');
  const [audience, setAudience] = useState<Audience>('complainant');
  const [recipient, setRecipient] = useState('');
  const committee = detail.can.act;
  // Only a respondent the matter has been served on may be written to.
  const served = detail.parties.filter((p) => p.role === 'respondent' && p.served);
  if (!committee && !detail.can.write && !detail.can.reply) return null;
  const words = committee
    ? t(`compose.${kind}` as never)
    : detail.can.reply
      ? t('compose.reply')
      : t('compose.statement');
  const submit = () => {
    const text = body.trim();
    if (text.length < 3) return;
    actions.entry.mutate(
      committee
        ? {
            matterId: detail.id,
            kind,
            body: text,
            audience: kind === 'note' ? 'committee' : audience,
            ...(kind !== 'note' && audience !== 'complainant' && (recipient || served.length === 1)
              ? { recipientUserId: recipient || served[0]!.userId }
              : {}),
          }
        : {
            matterId: detail.id,
            kind: detail.can.reply ? 'reply' : 'statement',
            body: text,
          },
      { onSuccess: () => setBody('') },
    );
  };
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="matter-composer"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {committee && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('kind')}>
            <Select
              aria-label={t('kind')}
              value={kind}
              onValueChange={(v) => setKind(v as typeof kind)}
              options={(['note', 'notice', 'decision', 'appeal'] as const).map((k) => ({
                value: k,
                label: t(`kinds.${k}` as never),
              }))}
            />
          </Field>
          {kind !== 'note' && (
            <Field label={t('audience')} hint={t('audienceHint')}>
              <Select
                aria-label={t('audience')}
                value={audience}
                onValueChange={(v) => setAudience(v as Audience)}
                options={(
                  [
                    'complainant',
                    ...(served.length > 0 ? (['respondent', 'both'] as const) : []),
                  ] as const
                ).map((a) => ({
                  value: a,
                  label: t(`audiences.${a}` as never),
                }))}
              />
            </Field>
          )}
          {kind !== 'note' && audience !== 'complainant' && served.length > 1 && (
            <Field label={t('recipient')} hint={t('recipientHint')}>
              <Select
                aria-label={t('recipient')}
                value={recipient}
                onValueChange={setRecipient}
                options={served.map((p) => ({ value: p.userId, label: p.name }))}
              />
            </Field>
          )}
        </div>
      )}
      <Field label={words} hint={committee && kind === 'note' ? t('noteHint') : t('appendOnly')}>
        <Textarea
          rows={5}
          maxLength={8000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          data-testid="matter-body"
        />
      </Field>
      <div>
        <Button
          variant="primary"
          type="submit"
          loading={actions.entry.isPending}
          disabled={body.trim().length < 3}
          data-testid="matter-send"
        >
          {t('add')}
        </Button>
      </div>
    </form>
  );
}

function Entries({ detail }: { detail: MatterDetail }) {
  const t = useTranslations('helpdesk.matter');
  const stageText = useStageText();
  return (
    <div data-testid="matter-entries">
      <Timeline
        items={[...detail.entries].reverse().map((e) => ({
          id: e.id,
          title: (
            <span data-testid="matter-entry" data-kind={e.kind} data-audience={e.audience}>
              {e.mine ? t('you') : e.authorName} · {t(`entryKinds.${e.kind}` as never)}
              {detail.can.act
                ? ` · ${t(`for.${e.audience}` as never)}${e.recipientName ? ` ${e.recipientName}` : ''}`
                : ''}
            </span>
          ),
          time: whenText(e.createdAt),
          body:
            e.kind === 'stage' ? (
              <p className="text-body text-text">
                {stageText(String((e.data as { to?: string } | null)?.to ?? e.body))}
              </p>
            ) : e.kind === 'statement' &&
              (e.data as { conciliation?: boolean } | null)?.conciliation ? (
              <p className="text-body text-text">{t('conciliationAsked')}</p>
            ) : (
              <p className="whitespace-pre-wrap break-words text-body text-text">{e.body}</p>
            ),
          tone: e.kind === 'stage' ? 'accent' : e.audience === 'committee' ? 'neutral' : 'positive',
        }))}
      />
    </div>
  );
}

function PartyActions({ detail, actions }: { detail: MatterDetail; actions: Actions }) {
  const t = useTranslations('helpdesk.matter');
  const [appeal, setAppeal] = useState('');
  const [late, setLate] = useState('');
  const [mine, setMine] = useState('');
  return (
    <div className="flex flex-col gap-4" data-testid="matter-party-actions">
      {detail.can.respondentAppeal && (
        <form
          className="flex flex-col gap-3"
          data-testid="matter-respondent-appeal"
          onSubmit={(e) => {
            e.preventDefault();
            if (mine.trim().length >= 3)
              actions.respondentAppeal.mutate({
                matterId: detail.id,
                words: mine.trim(),
                lateReason: late.trim() || null,
              });
          }}
        >
          <Field label={t('respondentAppealWords')} hint={t('respondentAppealHint')}>
            <Textarea rows={4} value={mine} onChange={(e) => setMine(e.target.value)} />
          </Field>
          <Field label={t('appealLate')}>
            <Textarea rows={2} value={late} onChange={(e) => setLate(e.target.value)} />
          </Field>
          <div>
            <Button
              type="submit"
              disabled={mine.trim().length < 3}
              loading={actions.respondentAppeal.isPending}
            >
              {t('appeal')}
            </Button>
          </div>
        </form>
      )}
      <div className="flex flex-wrap gap-2">
        {detail.can.conciliation && (
          <Button
            onClick={() => actions.conciliation.mutate({ matterId: detail.id })}
            loading={actions.conciliation.isPending}
            data-testid="matter-conciliation"
          >
            {t('conciliation')}
          </Button>
        )}
        {detail.can.withdraw && (
          <Button
            onClick={() => actions.withdraw.mutate({ matterId: detail.id })}
            loading={actions.withdraw.isPending}
            data-testid="matter-withdraw"
          >
            {t('withdraw')}
          </Button>
        )}
      </div>
      {detail.can.conciliation && (
        <p className="text-callout text-text-2">{t('conciliationHelp')}</p>
      )}
      {detail.can.appeal && (
        <form
          className="flex flex-col gap-3"
          data-testid="matter-appeal"
          onSubmit={(e) => {
            e.preventDefault();
            if (appeal.trim().length >= 3)
              actions.appeal.mutate({
                matterId: detail.id,
                words: appeal.trim(),
                lateReason: late.trim() || null,
              });
          }}
        >
          <Field label={t('appealWords')} hint={t('appealHint')}>
            <Textarea rows={4} value={appeal} onChange={(e) => setAppeal(e.target.value)} />
          </Field>
          <Field label={t('appealLate')}>
            <Textarea rows={2} value={late} onChange={(e) => setLate(e.target.value)} />
          </Field>
          <div>
            <Button
              type="submit"
              disabled={appeal.trim().length < 3}
              loading={actions.appeal.isPending}
            >
              {t('appeal')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function CommitteePanel({ detail, actions }: { detail: MatterDetail; actions: Actions }) {
  const t = useTranslations('helpdesk.matter');
  const stageText = useStageText();
  const [notice, setNotice] = useState('');
  const [serving, setServing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [member, setMember] = useState('');
  const [grant, setGrant] = useState('');
  const clock = detail.clock;
  const joinedLater = (detail.excluded ?? []).filter((x) => x.reason === 'other');
  return (
    <div className="flex flex-col gap-6" data-testid="matter-committee">
      {clock && clock.dueOn && (
        <Banner
          tone={clock.late ? 'negative' : 'info'}
          title={
            clock.late
              ? t('clockLate', { date: dayFirst(clock.dueOn), days: clock.daysLate ?? 0 })
              : t('clockDue', { date: dayFirst(clock.dueOn) })
          }
        >
          {t('clockHelp', { stage: stageText(detail.stage), since: dayFirst(clock.startedOn) })}
        </Banner>
      )}
      {detail.presidingNamed && (
        <Banner tone="warning" title={t('presidingNamedTitle')}>
          {t('presidingNamedText', { name: detail.actingPresiding ?? '' })}
        </Banner>
      )}
      {detail.can.advanceTo.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="matter-advance">
          <p className="text-callout font-medium text-text">{t('moveTo')}</p>
          <div className="flex flex-wrap gap-2">
            {detail.can.advanceTo.map((stage) => (
              <Button
                key={stage}
                variant="primary"
                loading={actions.advance.isPending}
                onClick={() => actions.advance.mutate({ matterId: detail.id, to: stage })}
                data-testid={`matter-advance-${stage}`}
              >
                {stageText(stage)}
              </Button>
            ))}
          </div>
        </div>
      )}
      {detail.can.serve.length > 0 && (
        <div className="flex flex-col gap-3" data-testid="matter-serve">
          <p className="text-callout font-medium text-text">{t('serveTitle')}</p>
          <p className="text-callout text-text-2">{t('serveHelp')}</p>
          {detail.can.serve.map((p) => (
            <div key={p.userId} className="flex flex-col gap-2">
              <Button
                onClick={() => setServing(serving === p.userId ? null : p.userId)}
                data-testid="matter-serve-open"
              >
                {t('serveOn', { name: p.name })}
              </Button>
              {serving === p.userId && (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (notice.trim().length >= 3)
                      actions.serve.mutate(
                        { matterId: detail.id, respondentUserId: p.userId, notice: notice.trim() },
                        {
                          onSuccess: () => {
                            setNotice('');
                            setServing(null);
                          },
                        },
                      );
                  }}
                >
                  <Field label={t('serveNotice')} hint={t('serveNoticeHint')}>
                    <Textarea
                      rows={5}
                      value={notice}
                      onChange={(e) => setNotice(e.target.value)}
                      data-testid="matter-serve-notice"
                    />
                  </Field>
                  <div>
                    <Button
                      variant="primary"
                      type="submit"
                      disabled={notice.trim().length < 3}
                      loading={actions.serve.isPending}
                      data-testid="matter-serve-send"
                    >
                      {t('serve')}
                    </Button>
                  </div>
                </form>
              )}
            </div>
          ))}
        </div>
      )}
      {detail.can.openToMember && joinedLater.length > 0 && (
        <form
          className="flex flex-col gap-3"
          data-testid="matter-open"
          onSubmit={(e) => {
            e.preventDefault();
            if (member && grant.trim().length >= 3)
              actions.open.mutate(
                { matterId: detail.id, userId: member, reason: grant.trim() },
                { onSuccess: () => setGrant('') },
              );
          }}
        >
          <p className="text-callout font-medium text-text">{t('openTitle')}</p>
          <p className="text-callout text-text-2">{t('openHelp')}</p>
          <Field label={t('openWho')}>
            <Select
              aria-label={t('openWho')}
              value={member}
              onValueChange={setMember}
              options={joinedLater.map((x) => ({ value: x.userId, label: x.name }))}
            />
          </Field>
          <Field label={t('openReason')} required>
            <Textarea rows={2} value={grant} onChange={(e) => setGrant(e.target.value)} />
          </Field>
          <div>
            <Button
              type="submit"
              disabled={!member || grant.trim().length < 3}
              loading={actions.open.isPending}
            >
              {t('open')}
            </Button>
          </div>
        </form>
      )}
      {detail.can.declareConflict && (
        <form
          className="flex flex-col gap-3"
          data-testid="matter-conflict"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length >= 3)
              actions.conflict.mutate({ matterId: detail.id, reason: reason.trim() });
          }}
        >
          <p className="text-callout font-medium text-text">{t('conflictTitle')}</p>
          <p className="text-callout text-text-2">{t('conflictHelp')}</p>
          <Field label={t('conflictReason')} required>
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div>
            <Button
              type="submit"
              disabled={reason.trim().length < 3}
              loading={actions.conflict.isPending}
            >
              {t('conflict')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

function PeoplePanel({ detail }: { detail: MatterDetail }) {
  const t = useTranslations('helpdesk.matter');
  return (
    <div className="flex flex-col gap-4" data-testid="matter-people">
      <Card className="flex flex-col gap-2" data-testid="matter-readers">
        <p className="text-callout font-medium text-text">{t('readersTitle')}</p>
        <ul className="flex flex-col gap-1">
          {(detail.readers ?? []).map((r) => (
            <li key={r.userId} className="text-body text-text" data-testid="matter-reader">
              {r.name}{' '}
              <span className="text-callout text-text-2">· {t(`roles.${r.role}` as never)}</span>
            </li>
          ))}
        </ul>
        <p className="text-callout text-text-2">{t('readersNote')}</p>
      </Card>
      {(detail.excluded ?? []).length > 0 && (
        <Card className="flex flex-col gap-2" data-testid="matter-excluded">
          <p className="text-callout font-medium text-text">{t('excludedTitle')}</p>
          <ul className="flex flex-col gap-1">
            {(detail.excluded ?? []).map((x) => (
              <li key={x.userId} className="text-body text-text">
                {x.name}{' '}
                <span className="text-callout text-text-2">
                  · {t(`reasons.${x.reason}` as never)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {detail.parties.length > 0 && (
        <Card className="flex flex-col gap-2" data-testid="matter-parties">
          <p className="text-callout font-medium text-text">{t('partiesTitle')}</p>
          <ul className="flex flex-col gap-1">
            {detail.parties.map((p) => (
              <li key={p.userId} className="text-body text-text">
                {p.name}{' '}
                <span className="text-callout text-text-2">
                  · {t(`partyRoles.${p.role}` as never)}
                </span>
                {p.role === 'respondent' && (
                  <span className="ml-2">
                    <Badge tone={p.served ? 'positive' : 'neutral'}>
                      {p.served ? t('served') : t('notServed')}
                    </Badge>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(file);
  });
}

function FilesPanel({ detail, actions }: { detail: MatterDetail; actions: Actions }) {
  const t = useTranslations('helpdesk.matter');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const open = async (id: string) => {
    setFailed(null);
    try {
      const file = await utils.helpdesk.confidential.matters.attachment.fetch({ id });
      // A short-lived signed link, issued only after the file's row was read for this person.
      window.location.assign(file.url);
    } catch (error) {
      setFailed(errorText(error));
    }
  };
  const upload = async (file: File) => {
    setFailed(null);
    try {
      const base64 = await readBase64(file);
      actions.attach.mutate({ matterId: detail.id, fileName: file.name, base64 });
    } catch (error) {
      setFailed(errorText(error));
    }
  };
  const canAdd = detail.can.write || detail.can.reply || detail.can.act;
  return (
    <div className="flex flex-col gap-4" data-testid="matter-files">
      <p className="text-callout text-text-2">{t('filesHelp')}</p>
      {detail.attachments.length === 0 ? (
        <p className="text-body text-text-2" data-testid="matter-files-empty">
          {t('noFiles')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {detail.attachments.map((a) => (
            <li
              key={a.id}
              className="flex flex-wrap items-center justify-between gap-2"
              data-testid="matter-file"
            >
              <span className="text-body text-text">
                {a.fileName}{' '}
                <span className="text-callout text-text-2">
                  · {a.authorName} · {whenText(a.createdAt)}
                </span>
              </span>
              <Button size="sm" onClick={() => void open(a.id)}>
                {t('download')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {canAdd && (
        <div className="flex flex-col gap-2">
          <input
            ref={input}
            type="file"
            accept=".pdf,.png,.jpg,.jpeg,.txt"
            aria-label={t('attach')}
            data-testid="matter-file-input"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void upload(file);
              e.target.value = '';
            }}
          />
          <p className="text-callout text-text-2">{t('attachHelp')}</p>
        </div>
      )}
      {(failed || actions.attach.isError) && (
        <ErrorBanner text={failed ?? errorText(actions.attach.error)} testId="matter-file-error" />
      )}
    </div>
  );
}

/**
 * A confidential matter as a record: what has been written to whom, the stage, and — for the
 * committee — what it can do. A matter the person may not read is "not found": the same words as a
 * matter that never existed.
 *
 * TESTIDS: matter-page, matter-entries, matter-entry, matter-composer, matter-body, matter-send,
 * matter-committee, matter-advance, matter-serve, matter-conflict, matter-open, matter-people,
 * matter-readers, matter-reader, matter-excluded, matter-parties, matter-files, matter-file,
 * matter-file-input, matter-error, matter-notfound
 */
export function MatterPage({ id }: { id: string }) {
  const t = useTranslations('helpdesk.matter');
  const tk = useTranslations('helpdesk.confidential.kinds');
  const errorText = useErrorText();
  const stageText = useStageText();
  const query = trpc.helpdesk.confidential.matters.get.useQuery({ id }, { retry: false });
  const actions = useMatterActions(id);
  const failed = Object.values(actions).find((m) => m.isError && m !== actions.attach);

  if (query.isError && !query.data) {
    return (
      <Page width="reading">
        <div data-testid="matter-notfound">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      </Page>
    );
  }
  const detail = query.data;
  if (!detail) {
    return (
      <Page width="reading">
        <div role="status" aria-busy="true">
          {t('loading')}
        </div>
      </Page>
    );
  }
  const tabs = [
    { value: 'conversation', label: t('tabs.conversation') },
    ...(detail.can.act ? [{ value: 'committee', label: t('tabs.committee') }] : []),
    ...(detail.readers ? [{ value: 'people', label: t('tabs.people') }] : []),
    { value: 'files', label: t('tabs.files'), count: detail.attachments.length },
  ];
  return (
    <div data-testid="matter-page">
      <RecordPage
        header={{
          title: `${tk(detail.kind)} · ${detail.reference}`,
          subtitle: detail.raisedOn
            ? t('raisedOn', { date: dayFirst(detail.raisedOn) })
            : t('servedOnYou'),
          back: { href: '/staff/confidential', label: t('back') },
          meta: <MatterBadges matter={detail} />,
        }}
        tabs={tabs}
        aside={
          <Card className="flex flex-col gap-2" data-testid="matter-summary">
            <p className="text-callout font-medium text-text">{t('summary')}</p>
            <p className="text-callout text-text-2">
              {t('stage', { stage: stageText(detail.stage) })}
            </p>
            {detail.viewer === 'respondent' && (
              <p className="text-callout text-text-2">{t('respondentNote')}</p>
            )}
            {detail.viewer === 'complainant' && (
              <p className="text-callout text-text-2">{t('complainantNote')}</p>
            )}
          </Card>
        }
      >
        <TabPanel value="conversation">
          <div className="flex flex-col gap-6">
            <Entries detail={detail} />
            {failed?.error && <ErrorBanner text={errorText(failed.error)} testId="matter-error" />}
            <Composer detail={detail} actions={actions} />
            <PartyActions detail={detail} actions={actions} />
          </div>
        </TabPanel>
        {detail.can.act && (
          <TabPanel value="committee">
            <CommitteePanel detail={detail} actions={actions} />
          </TabPanel>
        )}
        {detail.readers && (
          <TabPanel value="people">
            <PeoplePanel detail={detail} />
          </TabPanel>
        )}
        <TabPanel value="files">
          <FilesPanel detail={detail} actions={actions} />
        </TabPanel>
      </RecordPage>
    </div>
  );
}
