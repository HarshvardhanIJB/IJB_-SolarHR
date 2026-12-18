'use client';

import { Banner, Button, CollectionPage } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { MeetingList } from './meeting-list';
import { NewOneOnOneSheet } from './new-one-on-one';
import { useManagesOneOnOnes } from './use-manages';
import type { PickedPerson } from './person-picker';

/** Names the person the list is narrowed to (`?with=`), with a way back to all meetings. */
function FilterNote({ personId }: { personId: string }) {
  const t = useTranslations('performanceFeedback.oneOnOnes');
  const person = trpc.performance.colleagues.get.useQuery({ personId }, { retry: false });
  return (
    <Banner
      tone="info"
      title={person.data ? t('filtered', { name: person.data.name }) : t('filteredGeneric')}
      action={
        <Button size="sm" asChild>
          <Link href="/staff/performance/one-on-ones" data-testid="one-on-ones-show-all">
            {t('showAll')}
          </Link>
        </Button>
      }
    />
  );
}

/**
 * 1:1 notes: the meetings the person is in, as manager or as the report, newest first. A manager
 * opens a new one; both people add notes (shared, or private to the author).
 *
 * TESTIDS: one-on-ones-page, one-on-ones-new, one-on-ones-show-all, meetings-list, meetings-empty,
 * meeting-card, meeting-topic, meeting-note, note-add-toggle, note-form, note-kind, note-body,
 * note-save, note-private-help, new-meeting-sheet, new-meeting-person, new-meeting-date,
 * new-meeting-topic, new-meeting-create, new-meeting-error
 */
export function OneOnOnesPage({ withPersonId }: { withPersonId?: string | undefined }) {
  const t = useTranslations('performanceFeedback.oneOnOnes');
  const [creating, setCreating] = useState(false);
  const manages = useManagesOneOnOnes();
  const newButton = (primary: boolean) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      leading={<Plus aria-hidden="true" />}
      onClick={() => setCreating(true)}
      data-testid={primary ? 'one-on-ones-new' : 'one-on-ones-new-empty'}
    >
      {t('newMeeting')}
    </Button>
  );
  // A manager can name the person from the link; without a link the sheet starts empty.
  const filtered = useFilteredPerson(withPersonId);

  return (
    <div data-testid="one-on-ones-page">
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          ...(manages ? { actions: newButton(true) } : {}),
        }}
        above={
          <div className="flex flex-col gap-3">
            <p className="text-callout text-text-2">{t('managerHint')}</p>
            {withPersonId && <FilterNote personId={withPersonId} />}
          </div>
        }
        table={
          <MeetingList
            withPersonId={withPersonId}
            emptyWith={withPersonId !== undefined}
            {...(manages ? { emptyAction: newButton(false) } : {})}
            loadingLabel={t('loading')}
          />
        }
      />
      <NewOneOnOneSheet
        open={creating}
        onOpenChange={setCreating}
        {...(filtered ? { person: filtered } : {})}
      />
    </div>
  );
}

/** The person named by `?with=`, once their name is known: the New 1:1 sheet starts with them. */
function useFilteredPerson(personId: string | undefined): PickedPerson | null {
  const person = trpc.performance.colleagues.get.useQuery(
    { personId: personId ?? '' },
    { enabled: personId !== undefined, retry: false },
  );
  if (!personId || !person.data) return null;
  return { personId, name: person.data.name, title: person.data.title };
}
