'use client';

import { Banner, Button, Card, Field, Input, Textarea, toast } from '@solarhr/ui';
import { Camera, MapPin, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { formatClock, useClock, useErrorText } from './hooks';
import { LocationNoticeDialog } from './location-notice';
import { currentPosition, imageToJpegBase64, POSITION_WAIT_SECONDS } from './selfie';

/**
 * A check-in during a field day: a place or a note, the time and (when the policy checks location
 * and the notice is accepted) the position, with an optional photo. It is shown only on a field
 * day, and reads the position only when the person presses the button.
 */
export function CheckInCard() {
  const t = useTranslations('attendance.checkIn');
  const tp = useTranslations('attendance.punch');
  const utils = trpc.useUtils();
  const clock = useClock();
  const errorText = useErrorText();
  const status = trpc.attendance.me.status.useQuery(undefined, { retry: false });
  const save = trpc.attendance.me.checkIn.useMutation();
  const [place, setPlace] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const attempt = useRef<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const data = status.data;
  if (!data?.fieldDay) return null;
  const { location, notice } = data.capture;
  const unread = notice !== null && notice.retentionDays !== null && !notice.accepted;
  const kept = location !== 'off' && notice?.retentionDays != null;

  const send = async (share: boolean) => {
    setBusy(true);
    setFailure(null);
    attempt.current ??= `checkin-${crypto.randomUUID()}`;
    try {
      let position = null;
      if (kept && share) {
        setLocating(true);
        position = await currentPosition();
        setLocating(false);
      }
      const result = await save.mutateAsync({
        idempotencyKey: attempt.current,
        place: place.trim() || null,
        note: note.trim() || null,
        ...(position ? { position } : {}),
        ...(photo ? { photo: { base64: photo } } : {}),
      });
      attempt.current = null;
      setPlace('');
      setNote('');
      setPhoto(null);
      // A check-in that should carry a location and got none is not a plain success.
      const unrecorded = kept && position === null;
      toast({
        tone: unrecorded ? 'warning' : 'positive',
        title: t('done', { time: formatClock(result.at, clock.timeZone) }),
        ...(unrecorded ? { description: tp('noPosition') } : {}),
      });
      await Promise.all([utils.attendance.me.invalidate(), utils.attendance.day.invalidate()]);
    } catch (error) {
      setFailure(errorText(error));
      // The first try was saved after all: show it, and let the next press record the edited one.
      if (error instanceof Error && error.message === 'errors.attendance.checkInChanged') {
        attempt.current = null;
        await utils.attendance.me.invalidate();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding="lg" className="flex flex-col gap-4" aria-labelledby="check-in-title">
      <div>
        <h2 id="check-in-title" className="text-title-3">
          {t('title')}
        </h2>
        <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      </div>
      {failure && <Banner tone="negative" title={failure} />}
      {locating && (
        <p role="status" className="text-callout text-text-2">
          {tp('waitingForLocation', { seconds: POSITION_WAIT_SECONDS })}
        </p>
      )}
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (kept && unread) setNoticeOpen(true);
          else void send(true);
        }}
      >
        <Field label={t('place')}>
          <Input value={place} maxLength={120} onChange={(e) => setPlace(e.target.value)} />
        </Field>
        <Field label={t('note')}>
          <Textarea
            rows={2}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          capture="environment"
          className="sr-only"
          tabIndex={-1}
          aria-label={t('photo')}
          data-testid="check-in-photo-input"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            try {
              setPhoto(await imageToJpegBase64(file));
            } catch {
              setFailure(tp('selfieFailed'));
            }
          }}
        />
        {photo ? (
          <Button type="button" leading={<X />} onClick={() => setPhoto(null)}>
            {t('removePhoto')}
          </Button>
        ) : (
          <Button type="button" leading={<Camera />} onClick={() => fileInput.current?.click()}>
            {t('photo')}
          </Button>
        )}
        <p className="text-callout text-text-2" data-testid="check-in-position">
          {t(kept ? 'withPosition' : 'withoutPosition')}
        </p>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          loading={busy}
          leading={<MapPin />}
          disabled={!place.trim() && !note.trim()}
          data-testid="check-in-button"
        >
          {t('submit')}
        </Button>
      </form>
      {noticeOpen && notice?.retentionDays != null && location !== 'off' && (
        <LocationNoticeDialog
          days={notice.retentionDays}
          mode={location}
          onDismiss={() => setNoticeOpen(false)}
          onDecline={() => {
            setNoticeOpen(false);
            void send(false);
          }}
          onAccepted={() => {
            setNoticeOpen(false);
            void send(true);
          }}
        />
      )}
    </Card>
  );
}
