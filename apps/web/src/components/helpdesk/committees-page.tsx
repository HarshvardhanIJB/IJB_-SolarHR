'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CollectionPage,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { dayFirst, useErrorText } from './hooks';
import { ErrorBanner, LinkButton, ListState } from './parts';

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function ProposeSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('helpdesk.committees');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [committee, setCommittee] = useState<'grievance' | 'posh'>('posh');
  const [change, setChange] = useState<'add' | 'remove'>('add');
  const [role, setRole] = useState<'presiding' | 'member' | 'external'>('member');
  const [text, setText] = useState('');
  const [person, setPerson] = useState<{ userId: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const q = useDebounced(text.trim(), 250);
  const staff = trpc.helpdesk.confidential.committee.staff.useQuery(
    { q },
    {
      enabled: open && q.length >= 2 && person === null,
      retry: false,
      refetchOnWindowFocus: false,
    },
  );
  const propose = trpc.helpdesk.confidential.committee.propose.useMutation({
    onSuccess: () => {
      void utils.helpdesk.confidential.committee.changes.invalidate();
      toast({ title: t('proposed'), description: t('proposedText'), tone: 'positive' });
      onOpenChange(false);
    },
  });
  const { reset } = propose;
  useEffect(() => {
    if (!open) return;
    setText('');
    setPerson(null);
    setReason('');
    setChange('add');
    setRole('member');
    reset();
  }, [open, reset]);
  const valid = person !== null && reason.trim().length >= 5;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('proposeTitle')}
        description={t('proposeHelp')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="committee-form"
              loading={propose.isPending}
              disabled={!valid}
              data-testid="committee-propose-send"
            >
              {t('propose')}
            </Button>
          </>
        }
      >
        <form
          id="committee-form"
          data-testid="committee-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && person)
              propose.mutate({
                committee,
                change,
                userId: person.userId,
                ...(change === 'add' ? { memberRole: role } : {}),
                reason: reason.trim(),
              });
          }}
        >
          <Field label={t('committee')}>
            <Select
              aria-label={t('committee')}
              value={committee}
              onValueChange={(v) => setCommittee(v as typeof committee)}
              options={(['posh', 'grievance'] as const).map((k) => ({
                value: k,
                label: t(`names.${k}` as never),
              }))}
            />
          </Field>
          <Field label={t('change')}>
            <Select
              aria-label={t('change')}
              value={change}
              onValueChange={(v) => setChange(v as typeof change)}
              options={(['add', 'remove'] as const).map((k) => ({
                value: k,
                label: t(`changes.${k}` as never),
              }))}
            />
          </Field>
          {change === 'add' && (
            <Field label={t('role')} hint={t('roleHint')}>
              <Select
                aria-label={t('role')}
                value={role}
                onValueChange={(v) => setRole(v as typeof role)}
                options={(['presiding', 'member', 'external'] as const).map((k) => ({
                  value: k,
                  label: t(`roles.${k}` as never),
                }))}
              />
            </Field>
          )}
          <div className="flex flex-col gap-2">
            {person ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-body text-text" data-testid="committee-person">
                  {person.name}
                </span>
                <Button size="sm" onClick={() => setPerson(null)}>
                  {t('changePerson')}
                </Button>
              </div>
            ) : (
              <>
                <Field label={t('person')} hint={t('personHint')}>
                  <Input
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    data-testid="committee-search"
                  />
                </Field>
                {(staff.data ?? []).length > 0 && (
                  <ul className="flex flex-col gap-1">
                    {(staff.data ?? []).map((p) => (
                      <li key={p.userId}>
                        <Button
                          size="sm"
                          onClick={() => setPerson(p)}
                          data-testid="committee-result"
                        >
                          {p.name}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
          <Field label={t('reason')} required>
            <Textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid="committee-reason"
            />
          </Field>
          {propose.isError && (
            <ErrorBanner text={errorText(propose.error)} testId="committee-error" />
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Who sits on each committee, and the changes proposed. A change is proposed here by one user and
 * decided in the approvals inbox by another; nobody adds themselves.
 *
 * TESTIDS: committees-page, committees-propose, committee-card, committee-member, change-row
 */
export function CommitteesPage() {
  const t = useTranslations('helpdesk.committees');
  const errorText = useErrorText();
  const roster = trpc.helpdesk.confidential.committee.list.useQuery(undefined, { retry: false });
  const changes = trpc.helpdesk.confidential.committee.changes.useQuery(undefined, {
    retry: false,
  });
  const [proposing, setProposing] = useState(false);
  return (
    <div data-testid="committees-page">
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setProposing(true)}
              data-testid="committees-propose"
            >
              {t('propose')}
            </Button>
          ),
        }}
        above={
          <Banner
            tone="info"
            title={t('secondUserTitle')}
            action={<LinkButton href="/staff/approvals">{t('approvals')}</LinkButton>}
          >
            {t('secondUserText')}
          </Banner>
        }
        table={
          <div className="flex flex-col gap-6">
            <ListState
              query={roster}
              errorTitle={errorText(roster.error)}
              empty={{ title: t('emptyTitle'), description: t('emptyText') }}
            >
              {(list) => (
                <ul className="flex flex-col gap-4">
                  {list.map((c) => (
                    <li key={c.id}>
                      <Card className="flex flex-col gap-2" data-testid="committee-card">
                        <p className="text-body font-medium text-text">{c.name}</p>
                        {c.members.length === 0 ? (
                          <p className="text-callout text-text-2">{t('noMembers')}</p>
                        ) : (
                          <ul className="flex flex-col gap-1">
                            {c.members.map((m) => (
                              <li
                                key={m.userId}
                                className="text-body text-text"
                                data-testid="committee-member"
                              >
                                {m.name}{' '}
                                <span className="text-callout text-text-2">
                                  · {t(`roles.${m.role}` as never)} ·{' '}
                                  {t('since', { date: dayFirst(m.joinedAt) })}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </Card>
                    </li>
                  ))}
                </ul>
              )}
            </ListState>
            <ListState
              query={changes}
              errorTitle={errorText(changes.error)}
              empty={{ title: t('noChangesTitle'), description: t('noChangesText') }}
            >
              {(list) => (
                <ul className="flex flex-col gap-3" aria-label={t('changesTitle')}>
                  {list.map((c) => (
                    <li key={c.id}>
                      <Card
                        className="flex flex-wrap items-center justify-between gap-2"
                        data-testid="change-row"
                      >
                        <span className="text-body text-text">
                          {t(`changes.${c.change}` as never)}: {c.userName} ·{' '}
                          {t(`names.${c.committee}` as never)}
                        </span>
                        <span className="flex items-center gap-2">
                          <span className="text-callout text-text-2">
                            {t('proposedBy', { name: c.proposedByName })}
                            {c.decidedByName
                              ? ` · ${t('decidedBy', { name: c.decidedByName })}`
                              : ''}
                          </span>
                          <Badge
                            tone={
                              c.status === 'approved'
                                ? 'positive'
                                : c.status === 'pending'
                                  ? 'warning'
                                  : 'neutral'
                            }
                          >
                            {t(`status.${c.status}` as never)}
                          </Badge>
                        </span>
                      </Card>
                    </li>
                  ))}
                </ul>
              )}
            </ListState>
          </div>
        }
      />
      <ProposeSheet open={proposing} onOpenChange={setProposing} />
    </div>
  );
}
