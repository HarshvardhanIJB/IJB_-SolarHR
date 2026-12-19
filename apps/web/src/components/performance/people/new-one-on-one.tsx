'use client';

import { Banner, Button, DatePicker, Field, Input, Sheet, SheetContent, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import { PersonPicker, type PickedPerson } from './person-picker';

const TOPIC_MAX = 200;

/**
 * "New 1:1": a manager opens a meeting with someone in their line. The server refuses anyone else
 * and its message is shown as it is. The date starts at the organisation's today, from the server.
 *
 * TESTIDS: new-meeting-sheet, new-meeting-person, new-meeting-date, new-meeting-topic,
 * new-meeting-create, new-meeting-error
 */
export function NewOneOnOneSheet({
  open,
  onOpenChange,
  person,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  person?: PickedPerson | undefined;
}) {
  const t = useTranslations('performanceFeedback.new');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const today = trpc.performance.goals.today.useQuery(undefined, {
    enabled: open,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [picked, setPicked] = useState<PickedPerson | null>(person ?? null);
  const [date, setDate] = useState<string | null>(null);
  const [topic, setTopic] = useState('');

  const create = trpc.performance.oneOnOnes.create.useMutation({
    onSuccess: () => {
      void utils.performance.oneOnOnes.list.invalidate();
      toast({ title: t('created'), tone: 'positive' });
      onOpenChange(false);
    },
  });
  const { reset } = create;

  const fixedId = person?.personId;
  const fixedName = person?.name;
  const fixedTitle = person?.title ?? null;
  useEffect(() => {
    if (!open) return;
    setPicked(
      fixedId !== undefined && fixedName !== undefined
        ? { personId: fixedId, name: fixedName, title: fixedTitle }
        : null,
    );
    setDate(null);
    setTopic('');
    reset();
  }, [open, fixedId, fixedName, fixedTitle, reset]);

  const serverToday = today.data?.today;
  const heldOn = date ?? serverToday ?? null;
  const valid = picked !== null && topic.trim().length <= TOPIC_MAX;
  const submit = () => {
    if (!picked || !valid) return;
    const clean = topic.trim();
    create.mutate({
      reportPersonId: picked.personId,
      ...(heldOn ? { heldOn } : {}),
      ...(clean ? { topic: clean } : {}),
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('title')}
        description={t('description')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="new-meeting-form"
              loading={create.isPending}
              disabled={!valid}
              data-testid="new-meeting-create"
            >
              {create.isPending ? t('creating') : t('create')}
            </Button>
          </>
        }
      >
        <form
          id="new-meeting-form"
          data-testid="new-meeting-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <PersonPicker
            label={t('person')}
            hint={t('personHint')}
            value={picked}
            onChange={setPicked}
            locked={person !== undefined}
            testId="new-meeting-person"
          />
          <Field label={t('date')}>
            <div data-testid="new-meeting-date">
              <DatePicker
                aria-label={t('date')}
                value={heldOn}
                onValueChange={setDate}
                clearable={false}
                {...(serverToday ? { today: serverToday } : {})}
              />
            </div>
          </Field>
          <Field label={t('topic')} hint={t('topicHint')}>
            <Input
              value={topic}
              maxLength={TOPIC_MAX}
              onChange={(e) => setTopic(e.target.value)}
              data-testid="new-meeting-topic"
            />
          </Field>
          {create.isError && (
            <div data-testid="new-meeting-error">
              <Banner tone="negative" title={errorText(create.error)} />
            </div>
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}
