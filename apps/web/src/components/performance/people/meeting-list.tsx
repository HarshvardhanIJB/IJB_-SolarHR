'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  SegmentedControl,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { NOTE_KINDS, type NoteKind } from '@solarhr/module-performance/client';
import { Lock, NotebookPen, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useId, useState, type ReactNode } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useDay, useErrorText } from '../hooks';
import type { OneOnOneView } from '../hooks';
import { instantDay, personHref } from './format';

type Note = OneOnOneView['notes'][number];

const NOTE_MAX = 4000;

function NoteRow({ note }: { note: Note }) {
  const t = useTranslations('performanceFeedback.meeting');
  const isPrivate = note.kind === 'private';
  return (
    <li
      className="flex flex-col gap-1 rounded-control bg-surface-2 px-3 py-2"
      data-testid="meeting-note"
      data-kind={note.kind}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-callout text-text-2">
        <span>{t('by', { name: note.authorName })}</span>
        <time dateTime={note.at}>{instantDay(note.at)}</time>
        <span className="ml-auto" data-testid="meeting-note-kind">
          {isPrivate ? (
            <Badge tone="neutral" icon={<Lock aria-hidden="true" />}>
              {t('privateBadge')}
            </Badge>
          ) : (
            <Badge tone="accent" icon={<Users aria-hidden="true" />}>
              {t('sharedBadge')}
            </Badge>
          )}
        </span>
      </div>
      <p className="whitespace-pre-wrap break-words text-body">{note.body}</p>
    </li>
  );
}

/**
 * Adds a note to one meeting. A private note is read by its author only: the sentence under the
 * kind switch says so, in the words the product promises.
 *
 * TESTIDS: note-add-toggle, note-form, note-kind, note-body, note-save, note-private-help,
 * note-shared-help, note-error
 */
function NoteForm({ meetingId }: { meetingId: string }) {
  const t = useTranslations('performanceFeedback.note');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<NoteKind>('shared');
  const [body, setBody] = useState('');
  const add = trpc.performance.oneOnOnes.note.useMutation({
    onSuccess: () => {
      void utils.performance.oneOnOnes.list.invalidate();
      toast({ title: t('added'), tone: 'positive' });
      setBody('');
      setKind('shared');
      setOpen(false);
    },
  });
  const valid = body.trim().length >= 1 && body.trim().length <= NOTE_MAX;

  if (!open) {
    return (
      <div>
        <Button
          size="sm"
          leading={<NotebookPen aria-hidden="true" />}
          aria-expanded={false}
          aria-controls={formId}
          onClick={() => setOpen(true)}
          data-testid="note-add-toggle"
        >
          {t('add')}
        </Button>
      </div>
    );
  }
  return (
    <form
      id={formId}
      className="flex flex-col gap-3 rounded-control border border-border p-3"
      data-testid="note-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        add.mutate({ meetingId, kind, body: body.trim() });
      }}
    >
      <div className="flex flex-col gap-1.5" data-testid="note-kind">
        <span className="text-callout font-medium text-text">{t('kind')}</span>
        <SegmentedControl
          aria-label={t('kind')}
          size="sm"
          value={kind}
          onValueChange={setKind}
          options={NOTE_KINDS.map((k) => ({
            value: k,
            label: k === 'shared' ? t('shared') : t('private'),
            icon: k === 'shared' ? <Users aria-hidden="true" /> : <Lock aria-hidden="true" />,
          }))}
        />
        {kind === 'private' ? (
          <p className="text-callout text-text-2" data-testid="note-private-help">
            {t('privateHelp')}
          </p>
        ) : (
          <p className="text-callout text-text-2" data-testid="note-shared-help">
            {t('sharedHelp')}
          </p>
        )}
      </div>
      <Field label={t('body')} hint={t('bodyHint')} required>
        <Textarea
          rows={4}
          maxLength={NOTE_MAX}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          data-testid="note-body"
        />
      </Field>
      {add.isError && (
        <p role="alert" className="text-callout text-negative-ink" data-testid="note-error">
          {errorText(add.error)}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          onClick={() => {
            setOpen(false);
            add.reset();
          }}
        >
          {t('hide')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          type="submit"
          loading={add.isPending}
          disabled={!valid}
          data-testid="note-save"
        >
          {add.isPending ? t('saving') : t('save')}
        </Button>
      </div>
    </form>
  );
}

function PersonName({ personId, name }: { personId: string; name: string }) {
  const t = useTranslations('performanceFeedback.meeting');
  return (
    <Link
      href={personHref(personId)}
      aria-label={t('openPerson', { name })}
      className="rounded-xs text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {name}
    </Link>
  );
}

/**
 * One meeting: the two people, the date, the topic and every note the viewer may read (shared
 * notes, and the viewer's own private ones), then the way to add one.
 *
 * TESTIDS: meeting-card, meeting-topic, meeting-notes, meeting-note (data-kind), meeting-note-kind
 */
export function MeetingCard({ meeting }: { meeting: OneOnOneView }) {
  const t = useTranslations('performanceFeedback.meeting');
  const day = useDay();
  return (
    <Card as="li" className="flex flex-col gap-4" data-testid="meeting-card">
      <div className="flex flex-col gap-1">
        <h3 className="text-headline" data-testid="meeting-topic">
          {meeting.topic ?? t('noTopic')}
        </h3>
        <p className="text-callout text-text-2" data-testid="meeting-people">
          <PersonName personId={meeting.managerPersonId} name={meeting.managerName} />{' '}
          {t('managerRole')} {t('and')}{' '}
          <PersonName personId={meeting.reportPersonId} name={meeting.reportName} />
        </p>
        <p className="text-callout text-text-2">{t('heldOn', { date: day(meeting.heldOn) })}</p>
      </div>
      <div className="flex flex-col gap-2">
        <h4 className="text-callout font-medium">{t('notes')}</h4>
        {meeting.notes.length === 0 ? (
          <p className="text-callout text-text-2">{t('noNotes')}</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="meeting-notes">
            {meeting.notes.map((note) => (
              <NoteRow key={note.id} note={note} />
            ))}
          </ul>
        )}
      </div>
      <NoteForm meetingId={meeting.id} />
    </Card>
  );
}

/**
 * The viewer's meetings (all, or with one person), newest first, with loading, failure and empty
 * states. The empty state's action comes from the screen that uses this list.
 *
 * TESTIDS: meetings-list, meetings-empty, meetings-loading
 */
export function MeetingList({
  withPersonId,
  emptyAction,
  emptyWith = false,
  loadingLabel,
}: {
  withPersonId?: string | undefined;
  emptyAction?: ReactNode;
  emptyWith?: boolean;
  loadingLabel: string;
}) {
  const t = useTranslations('performanceFeedback.oneOnOnes');
  const errorText = useErrorText();
  const list = trpc.performance.oneOnOnes.list.useQuery(
    withPersonId ? { withPersonId } : undefined,
    { retry: false },
  );
  if (list.isLoading) {
    return (
      <div
        role="status"
        aria-label={loadingLabel}
        className="flex flex-col gap-3"
        data-testid="meetings-loading"
      >
        <Skeleton className="h-40" rounded="card" />
        <Skeleton className="h-40" rounded="card" />
      </div>
    );
  }
  if (list.isLoadingError) return <LoadError query={list} title={errorText(list.error)} />;
  // A failed refresh keeps what was loaded, with the error above it.
  const stale = list.isError && <LoadError query={list} title={errorText(list.error)} />;
  const meetings = list.data ?? [];
  if (meetings.length === 0) {
    return (
      <>
        {stale}
        <div data-testid="meetings-empty">
          <EmptyState
            illustration="calendar"
            title={emptyWith ? t('emptyWithTitle') : t('emptyTitle')}
            description={emptyWith ? t('emptyWithText') : t('emptyText')}
            {...(emptyAction ? { action: emptyAction } : {})}
          />
        </div>
      </>
    );
  }
  return (
    <>
      {stale}
      <ul aria-label={t('list')} className="flex flex-col gap-4" data-testid="meetings-list">
        {meetings.map((m) => (
          <MeetingCard key={m.id} meeting={m} />
        ))}
      </ul>
    </>
  );
}
