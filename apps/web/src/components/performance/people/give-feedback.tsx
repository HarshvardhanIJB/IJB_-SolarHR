'use client';

import {
  Banner,
  Button,
  Checkbox,
  Field,
  Sheet,
  SheetContent,
  SegmentedControl,
  Textarea,
  toast,
} from '@solarhr/ui';
import { FEEDBACK_KINDS, type FeedbackKind } from '@solarhr/module-performance/client';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import { PersonPicker, type PickedPerson } from './person-picker';

const MIN = 3;
const MAX = 2000;

/**
 * The "Give feedback" sheet. With `person` the colleague is already chosen (their own record page);
 * without it the giver searches. Feedback is private to the two of them unless the giver ticks the
 * box for the receiver's manager. Nobody in HR can read it.
 *
 * TESTIDS: give-feedback-sheet, give-feedback-person, give-feedback-kind, give-feedback-body,
 * give-feedback-share, give-feedback-send, give-feedback-error
 */
export function GiveFeedbackSheet({
  open,
  onOpenChange,
  person,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  person?: PickedPerson | undefined;
}) {
  const t = useTranslations('performanceFeedback.give');
  const tc = useTranslations('performance.common.feedbackKind');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [picked, setPicked] = useState<PickedPerson | null>(person ?? null);
  const [kind, setKind] = useState<FeedbackKind>('praise');
  const [body, setBody] = useState('');
  const [share, setShare] = useState(false);

  const give = trpc.performance.feedback.give.useMutation({
    onSuccess: (sent) => {
      void utils.performance.feedback.mine.invalidate();
      void utils.performance.feedback.about.invalidate();
      toast({
        title: t('sent'),
        description: t('sentText', { name: sent.toName }),
        tone: 'positive',
      });
      onOpenChange(false);
    },
  });
  const { reset } = give;

  // Every opening starts from a clean form (the colleague stays when the page fixed them).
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
    setKind('praise');
    setBody('');
    setShare(false);
    reset();
  }, [open, fixedId, fixedName, fixedTitle, reset]);

  const trimmed = body.trim();
  const valid = picked !== null && trimmed.length >= MIN && trimmed.length <= MAX;
  const submit = () => {
    if (!picked || !valid) return;
    give.mutate({
      toPersonId: picked.personId,
      kind,
      body: trimmed,
      shareWithManager: share,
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
              form="give-feedback-form"
              loading={give.isPending}
              disabled={!valid}
              data-testid="give-feedback-send"
            >
              {give.isPending ? t('sending') : t('send')}
            </Button>
          </>
        }
      >
        <form
          id="give-feedback-form"
          data-testid="give-feedback-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <PersonPicker
            label={t('person')}
            value={picked}
            onChange={setPicked}
            locked={person !== undefined}
            testId="give-feedback-person"
          />
          <div className="flex flex-col gap-1.5" data-testid="give-feedback-kind">
            <span className="text-callout font-medium text-text">{t('kind')}</span>
            <SegmentedControl
              aria-label={t('kind')}
              value={kind}
              onValueChange={setKind}
              options={FEEDBACK_KINDS.map((k) => ({ value: k, label: tc(k) }))}
            />
          </div>
          <Field
            label={t('body')}
            hint={`${t('bodyHint')} ${t('bodyCount', { count: body.length })}`}
            required
          >
            <Textarea
              rows={6}
              maxLength={MAX}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              data-testid="give-feedback-body"
            />
          </Field>
          <div className="flex flex-col gap-2">
            <Checkbox
              checked={share}
              onCheckedChange={(v) => setShare(v === true)}
              label={t('share')}
              description={t('shareHelp')}
              data-testid="give-feedback-share"
            />
            <p className="text-callout text-text-2">
              {picked ? t('readers', { name: picked.name }) : t('readersUnknown')}
            </p>
          </div>
          {give.isError && (
            <div data-testid="give-feedback-error">
              <Banner tone="negative" title={errorText(give.error)} />
            </div>
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}
