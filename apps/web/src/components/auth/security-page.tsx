'use client';

import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  LoadingRegion,
  Page,
  PageHeader,
  SectionHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Laptop, ShieldCheck, ShieldOff, Smartphone } from 'lucide-react';
import Link from 'next/link';
import { useFormatter, useTranslations } from 'next-intl';
import { useCallback, useEffect, useState } from 'react';
import { authClient } from '../../lib/auth-client';
import { trpc } from '../../trpc/client';
import { parseUserAgent } from '../../lib/device';
import { OwnCalendarSection } from '../calendar-sync/own-calendar-section';
import { CalendarFeedSection } from '../delivery/calendar-feed-section';

interface SessionRow {
  id: string;
  token: string;
  userAgent?: string | null | undefined;
  ipAddress?: string | null | undefined;
  createdAt: Date | string;
  updatedAt: Date | string;
}

/** Account security for a signed-in staff user: two-step status and the sessions they can end. */
export function SecurityPage() {
  const t = useTranslations('auth.security');
  const td = useTranslations('auth.devices');
  const format = useFormatter();
  const utils = trpc.useUtils();
  const { data: current, isPending: currentPending } = authClient.useSession();
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmOthers, setConfirmOthers] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const { data, error } = await authClient.listSessions();
      if (error || !data) setFailed(true);
      else setSessions(data as SessionRow[]);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const currentToken = current?.session.token;
  const twoFactorOn = Boolean(
    (current?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled,
  );
  const others = (sessions ?? []).filter((row) => row.token !== currentToken);

  async function revoke(row: SessionRow) {
    setBusy(row.token);
    try {
      const { error } = await authClient.revokeSession({ token: row.token });
      toast(
        error
          ? { title: t('revokeFailed'), tone: 'negative' }
          : { title: t('revoked'), tone: 'positive' },
      );
      await load();
      // Signing a device out ends the calendar address too: show it.
      await utils.calendarFeed.status.invalidate();
    } catch {
      toast({ title: t('revokeFailed'), tone: 'negative' });
    } finally {
      setBusy(null);
    }
  }

  async function revokeOthers() {
    setBusy('others');
    try {
      const { error } = await authClient.revokeOtherSessions();
      toast(
        error
          ? { title: t('revokeFailed'), tone: 'negative' }
          : { title: t('revokedOthers'), tone: 'positive' },
      );
      await load();
      // Signing a device out ends the calendar address too: show it.
      await utils.calendarFeed.status.invalidate();
    } catch {
      toast({ title: t('revokeFailed'), tone: 'negative' });
    } finally {
      setBusy(null);
    }
  }

  function deviceName(row: SessionRow): string {
    const { browser, os } = parseUserAgent(row.userAgent);
    if (browser === 'unknown' && os === 'unknown') return t('unknownDevice');
    return t('device', { browser: td(`browser.${browser}`), os: td(`os.${os}`) });
  }

  const when = (value: Date | string) => format.relativeTime(new Date(value), new Date());
  const loading = sessions === null && !failed;

  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />

      <section aria-labelledby="two-factor-heading" className="mb-10">
        <SectionHeader title={<span id="two-factor-heading">{t('twoFactorTitle')}</span>} />
        <Card className="flex items-start gap-4">
          {currentPending ? (
            <Skeleton className="h-12 w-full" />
          ) : (
            <>
              <span
                aria-hidden="true"
                className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-2 text-text-2"
              >
                {twoFactorOn ? (
                  <ShieldCheck className="size-5" />
                ) : (
                  <ShieldOff className="size-5" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <Badge tone={twoFactorOn ? 'positive' : 'warning'}>
                  {twoFactorOn ? t('twoFactorOn') : t('twoFactorOff')}
                </Badge>
                <p className="mt-2 text-body text-text-2">
                  {twoFactorOn ? t('twoFactorOnBody') : t('twoFactorOffBody')}
                </p>
              </div>
              {!twoFactorOn && (
                <Button asChild variant="primary">
                  <Link href="/staff/setup-two-factor">{t('twoFactorSetup')}</Link>
                </Button>
              )}
            </>
          )}
        </Card>
      </section>

      <OwnCalendarSection />

      <CalendarFeedSection />

      <section aria-labelledby="sessions-heading">
        <SectionHeader
          title={<span id="sessions-heading">{t('sessionsTitle')}</span>}
          description={t('sessionsBody')}
        />
        {loading && (
          <LoadingRegion label={t('sessionsTitle')}>
            <Card padding="sm" className="flex flex-col gap-3">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </Card>
          </LoadingRegion>
        )}
        {failed && (
          <Card className="flex items-center justify-between gap-4">
            <p role="alert" className="text-body text-negative-ink">
              {t('loadError')}
            </p>
            <Button variant="secondary" onClick={() => void load()}>
              {t('retry')}
            </Button>
          </Card>
        )}
        {sessions && (
          <Card padding="none">
            <ul className="divide-y divide-border">
              {[...sessions]
                .sort((a, b) => (a.token === currentToken ? -1 : b.token === currentToken ? 1 : 0))
                .map((row) => {
                  const isCurrent = row.token === currentToken;
                  const { os } = parseUserAgent(row.userAgent);
                  const Icon = os === 'ios' || os === 'android' ? Smartphone : Laptop;
                  return (
                    <li
                      key={row.id}
                      data-current={isCurrent || undefined}
                      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-4 sm:px-5"
                    >
                      <span
                        aria-hidden="true"
                        className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-2 text-text-2"
                      >
                        <Icon className="size-5" />
                      </span>
                      <div className="min-w-0 flex-1 basis-40">
                        <p className="flex flex-wrap items-center gap-2 text-body font-medium">
                          {deviceName(row)}
                          {isCurrent && (
                            <Badge tone="accent" icon={false}>
                              {t('currentSession')}
                            </Badge>
                          )}
                        </p>
                        <p data-testid="session-meta" className="text-callout text-text-2">
                          {t('lastSeen', { when: when(row.updatedAt) })}
                          {row.ipAddress && (
                            <span className="break-all">
                              {' '}
                              · {t('location', { ip: row.ipAddress })}
                            </span>
                          )}
                        </p>
                      </div>
                      {!isCurrent && (
                        <Button
                          variant="ghost"
                          size="sm"
                          loading={busy === row.token}
                          disabled={busy !== null}
                          onClick={() => void revoke(row)}
                          aria-label={t('revokeDevice', { device: deviceName(row) })}
                        >
                          {t('revoke')}
                        </Button>
                      )}
                    </li>
                  );
                })}
            </ul>
            {others.length === 0 && (
              <p className="border-t border-border px-5 py-3 text-callout text-text-2">
                {t('noOthers')}
              </p>
            )}
          </Card>
        )}
        {others.length > 0 && (
          <div className="mt-4 flex justify-end">
            <Button
              variant="secondary"
              disabled={busy !== null}
              onClick={() => setConfirmOthers(true)}
            >
              {t('revokeOthers')}
            </Button>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={confirmOthers}
        onOpenChange={setConfirmOthers}
        title={t('revokeOthersTitle')}
        description={t('revokeOthersBody')}
        confirmLabel={t('revokeOthers')}
        destructive
        onConfirm={() => void revokeOthers()}
      />
    </Page>
  );
}
