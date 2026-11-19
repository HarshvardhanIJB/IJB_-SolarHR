'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  CardHeader,
  CheckDraw,
  CountBadge,
  Page,
  PageHeader,
  Stagger,
  Tag,
  formatDate,
  useHoldToConfirm,
  cn,
  m,
} from '@solarhr/ui';
import {
  CalendarCheck,
  ChevronRight,
  FileCheck2,
  Fingerprint,
  MapPin,
  PartyPopper,
  Plane,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { people, TODAY } from '../data/org';

function useClock(start: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (start === null) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [start]);
  if (start === null) return '00:00:00';
  const s = Math.max(0, Math.floor((now - start) / 1000));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function PunchCard() {
  const t = useTranslations('screens.home');
  const [start, setStart] = useState<number | null>(null);
  const [justIn, setJustIn] = useState(false);
  const elapsed = useClock(start);
  const hold = useHoldToConfirm(600, () => {
    if (start === null) {
      setStart(Date.now());
      setJustIn(true);
      setTimeout(() => setJustIn(false), 1600);
    } else setStart(null);
  });
  const inNow = start !== null;
  return (
    <Card padding="lg" className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-callout font-medium text-text-2">{t('punch.title')}</p>
          <p className="num mt-1 text-title-1" aria-live="off">
            {elapsed}
          </p>
        </div>
        <Badge tone={inNow ? 'positive' : 'neutral'}>
          {inNow ? t('punch.in') : t('punch.out')}
        </Badge>
      </div>
      <p className="flex items-center gap-1.5 text-callout text-text-2">
        <MapPin aria-hidden="true" className="size-3.5" /> {t('punch.location')}
      </p>
      <button
        type="button"
        onPointerDown={hold.start}
        onPointerUp={hold.cancel}
        onPointerLeave={hold.cancel}
        onKeyDown={(e) =>
          (e.key === ' ' || e.key === 'Enter') && !e.repeat && (e.preventDefault(), hold.start())
        }
        onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && hold.cancel()}
        aria-label={inNow ? t('punch.holdOut') : t('punch.holdIn')}
        className={cn(
          'relative flex h-14 items-center justify-center gap-2 overflow-hidden rounded-card text-headline transition-transform active:scale-[0.98]',
          inNow ? 'bg-surface-2 text-text' : 'bg-accent-fill text-on-accent',
        )}
      >
        <m.span
          aria-hidden="true"
          className={cn('absolute inset-0 origin-left', inNow ? 'bg-pressed' : 'bg-on-accent/20')}
          style={{ scaleX: hold.progress }}
        />
        <span className="relative inline-flex items-center gap-2">
          {justIn ? (
            <CheckDraw size={28} tone="positive" />
          ) : (
            <Fingerprint aria-hidden="true" className="size-5" />
          )}
          {inNow ? t('punch.holdOut') : t('punch.holdIn')}
        </span>
      </button>
      <p className="text-caption font-normal text-text-2">{t('punch.hint')}</p>
    </Card>
  );
}

interface Task {
  id: string;
  icon: ReactNode;
  title: string;
  detail: string;
  count: number;
  href: string;
  tone: 'accent' | 'warning' | 'neutral';
}

export function HomeScreen() {
  const t = useTranslations('screens.home');
  const tasks: Task[] = [
    {
      id: 'verify',
      icon: <FileCheck2 />,
      title: t('tasks.verify'),
      detail: t('tasks.verifyDetail'),
      count: 6,
      href: '/showcase/screens/verification',
      tone: 'accent',
    },
    {
      id: 'offer',
      icon: <PartyPopper />,
      title: t('tasks.offer'),
      detail: t('tasks.offerDetail'),
      count: 1,
      href: '/showcase/screens/offer',
      tone: 'accent',
    },
    {
      id: 'leave',
      icon: <Plane />,
      title: t('tasks.leave'),
      detail: t('tasks.leaveDetail'),
      count: 2,
      href: '/showcase/patterns/calendar',
      tone: 'warning',
    },
    {
      id: 'payroll',
      icon: <Wallet />,
      title: t('tasks.payroll'),
      detail: t('tasks.payrollDetail'),
      count: 3,
      href: '/showcase/screens/payroll',
      tone: 'warning',
    },
    {
      id: 'reviews',
      icon: <CalendarCheck />,
      title: t('tasks.reviews'),
      detail: t('tasks.reviewsDetail'),
      count: 4,
      href: '/showcase/patterns/record',
      tone: 'neutral',
    },
  ];
  const team = people.slice(8, 20);
  const status = (i: number) =>
    (i % 5 === 3 ? 'away' : i % 7 === 5 ? 'off' : 'in') as 'in' | 'away' | 'off';
  const counts = {
    in: team.filter((_, i) => status(i) === 'in').length,
    away: team.filter((_, i) => status(i) === 'away').length,
    off: team.filter((_, i) => status(i) === 'off').length,
  };
  const joiners = [
    { name: 'Rahul Venkatesh', title: 'Project Manager', date: '2026-12-01' },
    { name: 'Vivek Iyengar', title: 'Project Manager', date: '2026-12-08' },
    { name: 'Zainab Merchant', title: 'PV Design Engineer', date: '2026-12-15' },
  ];
  const holidays = [
    { name: t('hol.h1'), date: '2026-11-24' },
    { name: t('hol.h2'), date: '2026-12-25' },
    { name: t('hol.h3'), date: '2027-01-26' },
  ];
  return (
    <Page>
      <PageHeader
        title={t('greeting', { name: 'Ishita' })}
        subtitle={formatDate(TODAY, 'en-IN', 'long')}
        actions={
          <Button asChild>
            <Link href="/showcase/screens/org-chart">{t('openOrg')}</Link>
          </Button>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="needs">
            <div className="mb-3 flex items-center gap-2">
              <h2 id="needs" className="text-title-2">
                {t('needsYou')}
              </h2>
              <CountBadge count={tasks.reduce((a, x) => a + x.count, 0)} tone="accent" />
            </div>
            <Card padding="none">
              <Stagger as="ul" className="divide-y divide-border">
                {tasks.map((task) => (
                  <Link
                    key={task.id}
                    href={task.href}
                    className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                  >
                    <span
                      className={cn(
                        'grid size-10 shrink-0 place-items-center rounded-card [&_svg]:size-5',
                        task.tone === 'accent' && 'bg-accent-soft text-accent',
                        task.tone === 'warning' && 'bg-warning-soft text-warning-ink',
                        task.tone === 'neutral' && 'bg-surface-2 text-text-2',
                      )}
                    >
                      {task.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-medium">{task.title}</span>
                      <span className="block truncate text-callout text-text-2">{task.detail}</span>
                    </span>
                    <span className="num text-headline">{task.count}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 text-text-3 transition-transform group-hover:translate-x-0.5"
                    />
                  </Link>
                ))}
              </Stagger>
            </Card>
          </section>
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader title={t('joiners')} subtitle={t('joinersSub')} />
              <ul className="flex flex-col gap-3">
                {joiners.map((j) => (
                  <li key={j.name} className="flex items-center gap-3">
                    <Avatar name={j.name} size="md" decorative />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">{j.name}</span>
                      <span className="block truncate text-callout text-text-2">{j.title}</span>
                    </span>
                    <span className="num text-callout text-text-2">
                      {formatDate(j.date, 'en-IN', 'short')}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title={t('holidays')} />
              <ul className="flex flex-col gap-3">
                {holidays.map((h) => (
                  <li key={h.date} className="flex items-center gap-3">
                    <span className="grid size-11 shrink-0 place-items-center rounded-card bg-surface-2 leading-none">
                      <span className="num text-headline">{new Date(h.date).getDate()}</span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body font-medium">{h.name}</span>
                      <span className="num block text-callout text-text-2">
                        {formatDate(h.date, 'en-IN', 'long')}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </div>
        <div className="flex flex-col gap-6">
          <PunchCard />
          <Card>
            <CardHeader
              title={t('presence')}
              subtitle={t('presenceSub', { in: counts.in, away: counts.away, off: counts.off })}
            />
            <ul className="grid grid-cols-4 gap-3">
              {team.map((p, i) => (
                <li key={p.id} className="flex flex-col items-center gap-1 text-center">
                  <Avatar name={p.name} size="md" status={status(i)} />
                  <span className="w-full truncate text-caption font-normal text-text-2">
                    {p.name.split(' ')[0]}
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <Tag tint={4}>{t('legend.in', { count: counts.in })}</Tag>
              <Tag tint={5}>{t('legend.away', { count: counts.away })}</Tag>
              <Tag>{t('legend.off', { count: counts.off })}</Tag>
            </div>
          </Card>
        </div>
      </div>
    </Page>
  );
}
