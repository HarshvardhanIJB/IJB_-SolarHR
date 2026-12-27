'use client';

import {
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogClose,
  SegmentedControl,
  Skeleton,
  Timeline,
  toast,
  useIsPhone,
  type TimelineItem,
} from '@solarhr/ui';
import { Camera, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CheckInPhotoButton } from './check-in-photo';
import { formatClock, useClock, useErrorText, type PunchStatus } from './hooks';
import { LocationNoticeDialog } from './location-notice';
import { currentPosition, imageToJpegBase64, POSITION_WAIT_SECONDS } from './selfie';

type Kind = 'office' | 'wfh' | 'on_duty';

/**
 * The one large action: punch in or out. Server time decides; this screen sends the device clock
 * beside it, one idempotency key per press (kept across retries), and says plainly what is
 * captured and why. The optional selfie and location are asked for only when the policy says so,
 * and the location notice is shown before the browser is first asked where the person is.
 */
export function PunchCard() {
  const t = useTranslations('attendance.punch');
  const tn = useTranslations('attendance.locationNotice');
  const tc = useTranslations('attendance.checkIn');
  const utils = trpc.useUtils();
  const isPhone = useIsPhone();
  const clock = useClock();
  const errorText = useErrorText();
  const status = trpc.attendance.me.status.useQuery(undefined, { retry: false });
  const punch = trpc.attendance.me.punch.useMutation();
  const consent = trpc.attendance.me.consent.useMutation();
  const [kind, setKind] = useState<Kind>('office');
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);
  const [selfieOpen, setSelfieOpen] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState<'punch' | 'read' | null>(null);
  const attempt = useRef<string | null>(null);
  /** False after "Not now": this punch goes without a position. */
  const share = useRef(true);
  const fileInput = useRef<HTMLInputElement>(null);

  // Replaces the card only when the first load failed; a refresh that fails keeps the card on screen.
  if (status.isLoadingError) {
    return (
      <Card padding="lg">
        <LoadError query={status} title={errorText(status.error)} />
      </Card>
    );
  }
  if (status.isLoading || !status.data) {
    return (
      <Card padding="lg" aria-busy="true">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="mt-4 h-14 w-full" />
        <Skeleton className="mt-6 h-20 w-full" />
      </Card>
    );
  }
  const data: PunchStatus = status.data;
  const tz = clock.timeZone;
  const next = data.next;
  const lastIn = [...data.punches].reverse().find((p) => p.direction === 'in');
  // A check-out is of the same kind as the check-in it closes.
  const lastKind = data.punches.at(-1)?.kind as Kind | undefined;
  const sending: Kind = next === 'out' && lastKind ? lastKind : kind;
  const { location } = data.capture;
  const reads = location !== 'off' && sending !== 'wfh';
  const notice = data.capture.notice;
  const unread = notice !== null && notice.retentionDays !== null && !notice.accepted;

  const send = async (selfie: { mediaType: 'image/jpeg'; base64: string } | null) => {
    setBusy(true);
    setFailure(null);
    attempt.current ??= `web-${crypto.randomUUID()}`;
    try {
      let position = null;
      if (reads && share.current) {
        setLocating(true);
        position = await currentPosition();
        setLocating(false);
      }
      const result = await punch.mutateAsync({
        idempotencyKey: attempt.current,
        source: isPhone ? 'phone' : 'web',
        kind,
        clientTime: new Date().toISOString(),
        expect: next,
        ...(position ? { position } : {}),
        ...(selfie ? { selfie } : {}),
      });
      attempt.current = null;
      setSelfieOpen(false);
      // A punch that went through without the location it should carry is not a plain success.
      const unrecorded = !reads
        ? null
        : position === null
          ? t('noPosition')
          : result.locationStatus === 'unavailable'
            ? t('weakPosition')
            : null;
      toast({
        tone: unrecorded ? 'warning' : 'positive',
        title: t(result.direction === 'in' ? 'doneIn' : 'doneOut', {
          time: formatClock(result.at, tz),
        }),
        ...(unrecorded ? { description: unrecorded } : {}),
      });
      await Promise.all([
        utils.attendance.me.invalidate(),
        utils.attendance.day.invalidate(),
        utils.attendance.team.invalidate(),
      ]);
    } catch (error) {
      setFailure(errorText(error));
      // A stale screen: the key belongs to a punch that was not made.
      attempt.current = null;
      await utils.attendance.me.status.invalidate();
    } finally {
      setBusy(false);
    }
  };

  const capture = () => {
    if (data.capture.selfie !== 'off') {
      if (!data.capture.consent) setConsentOpen(true);
      else setSelfieOpen(true);
      return;
    }
    void send(null);
  };

  const onPress = () => {
    share.current = true;
    if (reads && unread) setNoticeOpen('punch');
    else capture();
  };

  const decline = () => {
    const asked = noticeOpen;
    setNoticeOpen(null);
    if (asked !== 'punch') return;
    // Where the policy refuses a punch without a location, there is nothing to send.
    if (location === 'refuse' && sending === 'office') {
      setFailure(tn('refused'));
      return;
    }
    share.current = false;
    capture();
  };

  // Punches and check-ins of the day in one line, in the order they happened.
  const items: TimelineItem[] = [
    ...data.punches.map((p): TimelineItem => ({
      id: p.id,
      title: t(p.direction === 'in' ? 'timelineIn' : 'timelineOut'),
      time: formatClock(p.at, tz),
      dateTime: p.at,
      tone: p.direction === 'in' ? 'positive' : 'neutral',
      body: [t(`kind.${p.kind as Kind}`), p.source === 'system' ? t('byServer') : null]
        .filter(Boolean)
        .join(' · '),
    })),
    ...data.checkIns.map((c): TimelineItem => ({
      id: c.id,
      title: c.place ?? tc('item'),
      time: formatClock(c.at, tz),
      dateTime: c.at,
      tone: 'neutral',
      body: (
        <span className="flex flex-wrap items-center gap-2">
          <span className="break-words">{[tc('item'), c.note].filter(Boolean).join(' · ')}</span>
          {c.hasPhoto && <CheckInPhotoButton checkInId={c.id} />}
        </span>
      ),
    })),
  ].sort((a, b) => (a.dateTime ?? '').localeCompare(b.dateTime ?? ''));

  return (
    <Card padding="lg" className="flex flex-col gap-5" aria-labelledby="punch-title">
      <div>
        <h2 id="punch-title" className="text-title-3">
          {next === 'in' ? t('titleIn') : t('titleOut')}
        </h2>
        <p className="mt-1 text-callout text-text-2" data-testid="punch-state">
          {next === 'out' && lastIn
            ? t('workingSince', { time: formatClock(lastIn.at, tz) })
            : data.shift
              ? t('shift', { start: data.shift.start, end: data.shift.end })
              : t('noShift')}
        </p>
      </div>

      {(data.capture.wfh || data.capture.onDuty) && next === 'in' && (
        <SegmentedControl<Kind>
          aria-label={t('kindLabel')}
          value={kind}
          onValueChange={setKind}
          fullWidth
          options={[
            { value: 'office', label: t('kind.office') },
            ...(data.capture.wfh ? [{ value: 'wfh' as const, label: t('kind.wfh') }] : []),
            ...(data.capture.onDuty
              ? [{ value: 'on_duty' as const, label: t('kind.on_duty') }]
              : []),
          ]}
        />
      )}

      {status.isError && <LoadError query={status} title={errorText(status.error)} />}
      {failure && <Banner tone="negative" title={failure} />}
      {unread && location === 'refuse' && (
        <Banner
          tone="warning"
          title={tn('refused')}
          action={
            <Button size="sm" onClick={() => setNoticeOpen('read')} data-testid="notice-read">
              {tn('read')}
            </Button>
          }
        />
      )}

      <Button
        variant="primary"
        size="lg"
        className="w-full"
        loading={busy}
        onClick={onPress}
        leading={next === 'in' ? <LogIn /> : <LogOut />}
        data-testid="punch-button"
      >
        {next === 'in' ? t('in') : t('out')}
      </Button>
      {locating && (
        <p role="status" className="text-callout text-text-2">
          {t('waitingForLocation', { seconds: POSITION_WAIT_SECONDS })}
        </p>
      )}

      <div className="rounded-card bg-surface-2 p-4" data-testid="capture-notice">
        <p className="flex items-center gap-2 text-callout font-medium">
          <ShieldCheck className="size-4 text-text-2" aria-hidden="true" />
          {t('captureTitle')}
        </p>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-callout text-text-2">
          <li>{t('captureTime')}</li>
          {location !== 'off' && sending === 'wfh' && <li>{t('captureHome')}</li>}
          {reads && (
            <li>
              {t(data.capture.boundary ? 'captureLocation' : 'captureLocationNone')}{' '}
              {notice?.retentionDays == null
                ? t('captureNotKept')
                : notice.accepted
                  ? t('captureKept', { days: notice.retentionDays })
                  : t('captureKeptAfter')}
            </li>
          )}
          {data.capture.selfie !== 'off' && <li>{t(`captureSelfie.${data.capture.selfie}`)}</li>}
        </ul>
      </div>

      {items.length > 0 && (
        <div>
          <h3 className="mb-2 text-headline">{t('today')}</h3>
          <Timeline items={items} />
        </div>
      )}

      {noticeOpen && notice?.retentionDays != null && location !== 'off' && (
        <LocationNoticeDialog
          days={notice.retentionDays}
          mode={location}
          onDismiss={() => setNoticeOpen(null)}
          onDecline={decline}
          onAccepted={() => {
            const asked = noticeOpen;
            setNoticeOpen(null);
            if (asked === 'punch') capture();
          }}
        />
      )}

      <Dialog open={consentOpen} onOpenChange={setConsentOpen}>
        <DialogContent
          title={t('consentTitle')}
          description={t('consentText')}
          footer={
            <>
              <DialogClose asChild>
                <Button>{t('cancel')}</Button>
              </DialogClose>
              <Button
                variant="primary"
                loading={consent.isPending}
                onClick={async () => {
                  try {
                    await consent.mutateAsync({ text: t('consentText') });
                    await utils.attendance.me.status.invalidate();
                    setConsentOpen(false);
                    setSelfieOpen(true);
                  } catch (error) {
                    setFailure(errorText(error));
                    setConsentOpen(false);
                  }
                }}
              >
                {t('consentAgree')}
              </Button>
            </>
          }
        >
          <p className="text-callout text-text-2">{t('consentWhy')}</p>
        </DialogContent>
      </Dialog>

      <Dialog open={selfieOpen} onOpenChange={setSelfieOpen}>
        <DialogContent
          title={t('selfieTitle')}
          description={t(data.capture.selfie === 'required' ? 'selfieRequired' : 'selfieOptional')}
          footer={
            <>
              {data.capture.selfie === 'optional' && (
                <Button loading={busy} onClick={() => void send(null)}>
                  {t('selfieSkip')}
                </Button>
              )}
              <Button
                variant="primary"
                leading={<Camera />}
                loading={busy}
                onClick={() => fileInput.current?.click()}
              >
                {t('selfieTake')}
              </Button>
            </>
          }
        >
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            capture="user"
            className="sr-only"
            tabIndex={-1}
            aria-label={t('selfieTake')}
            data-testid="selfie-input"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              try {
                void send({ mediaType: 'image/jpeg', base64: await imageToJpegBase64(file) });
              } catch {
                setFailure(t('selfieFailed'));
              }
            }}
          />
          <p className="text-callout text-text-2">{t('selfieWhy')}</p>
          {locating && (
            <p role="status" className="text-callout text-text-2">
              {t('waitingForLocation', { seconds: POSITION_WAIT_SECONDS })}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
