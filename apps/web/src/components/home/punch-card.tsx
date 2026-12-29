'use client';

import { Badge, Button, Card, CheckDraw, Skeleton, toast, useIsPhone } from '@solarhr/ui';
import { Fingerprint, LogIn, LogOut } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from '../attendance/hooks';
import { LocationWait, useReadPosition } from '../attendance/location-wait';
import { unrecordedKey } from '../attendance/selfie';
import { formatTimeOfDay, type HomeData } from './hooks';

/**
 * The punch control on the home: today's state and one button, through attendance's own procedures
 * (server time decides; the idempotency key is kept across a retry). When the policy requires a
 * selfie, or the location notice is still to be accepted, the button opens the attendance screen,
 * which handles both. Where the policy checks location the position goes with every punch. A refused
 * punch, and one that went through without its location, are said in the attendance card's words.
 */
export function PunchCard({
  punch,
  timeZone,
}: {
  punch: NonNullable<HomeData['punch']>;
  timeZone: string;
}) {
  const t = useTranslations('home.punch');
  const tp = useTranslations('attendance.punch');
  const utils = trpc.useUtils();
  const isPhone = useIsPhone();
  const errorText = useErrorText();
  const { locating, read } = useReadPosition();
  const mutation = trpc.attendance.me.punch.useMutation();
  const attempt = useRef<string | null>(null);
  const [done, setDone] = useState(false);
  // The whole press, not only the request: waiting for the location can take seconds before it.
  const [pressing, setPressing] = useState(false);
  // The check mark is for the punch just made, not for the life of the card.
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 4000);
    return () => clearTimeout(timer);
  }, [done]);
  const inNow = punch.next === 'out';

  const press = async () => {
    if (pressing) return;
    setPressing(true);
    attempt.current ??= `home-${crypto.randomUUID()}`;
    try {
      const position = punch.location ? await read() : null;
      const result = await mutation.mutateAsync({
        idempotencyKey: attempt.current,
        source: isPhone ? 'phone' : 'web',
        kind: 'office',
        clientTime: new Date().toISOString(),
        expect: punch.next,
        ...(position ? { position } : {}),
      });
      attempt.current = null;
      setDone(true);
      const unrecorded = unrecordedKey(punch.location, position, result.locationStatus);
      toast({
        tone: unrecorded ? 'warning' : 'positive',
        title: t(result.direction === 'in' ? 'doneIn' : 'doneOut', {
          time: formatTimeOfDay(result.at, timeZone),
        }),
        ...(unrecorded ? { description: tp(unrecorded) } : {}),
      });
      await Promise.all([
        utils.home.get.invalidate(),
        utils.attendance.me.invalidate(),
        utils.attendance.team.invalidate(),
      ]);
    } catch (error) {
      attempt.current = null;
      toast({ tone: 'negative', title: errorText(error) });
      await utils.home.get.invalidate();
    } finally {
      setPressing(false);
    }
  };

  return (
    <section aria-labelledby="home-punch-title">
      <Card padding="lg" className="flex flex-col gap-4">
        <div>
          <div className="flex items-center justify-between gap-3">
            <h2 id="home-punch-title" className="text-title-2">
              {t('title')}
            </h2>
            <Badge tone={inNow ? 'positive' : 'neutral'}>{inNow ? t('in') : t('out')}</Badge>
          </div>
          <p className="num mt-1" data-testid="home-punch-state">
            {inNow && punch.firstIn
              ? t('inSince', { time: formatTimeOfDay(punch.firstIn, timeZone) })
              : punch.count > 0 && punch.lastAt
                ? t('outAt', { time: formatTimeOfDay(punch.lastAt, timeZone) })
                : t('notYet')}
          </p>
        </div>
        {punch.selfieRequired || punch.noticeRequired ? (
          <Button asChild variant="primary" size="lg" className="w-full" leading={<Fingerprint />}>
            <Link href="/staff/attendance" data-testid="home-punch-open">
              {t('openAttendance')}
            </Link>
          </Button>
        ) : (
          <Button
            variant="primary"
            size="lg"
            className="w-full"
            loading={pressing}
            onClick={() => void press()}
            leading={
              done ? (
                <CheckDraw size={20} className="text-on-primary" />
              ) : inNow ? (
                <LogOut />
              ) : (
                <LogIn />
              )
            }
            data-testid="home-punch-button"
          >
            {inNow ? t('punchOut') : t('punchIn')}
          </Button>
        )}
        <LocationWait waiting={locating} />
        <p className="text-callout text-text-2">
          {punch.noticeRequired
            ? t('noticeHint')
            : punch.selfieRequired
              ? t('captureHint')
              : t('hint')}
        </p>
      </Card>
    </section>
  );
}

export function PunchSkeleton() {
  return (
    <Card padding="lg" aria-busy="true">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="mt-3 h-8 w-40" />
      <Skeleton className="mt-5 h-12 w-full" />
    </Card>
  );
}
