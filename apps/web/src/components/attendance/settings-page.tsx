'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Field,
  Input,
  Page,
  PageHeader,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DecisionButtons, useDecidable } from './decision';
import { formatDay, useAccess, useErrorText, type BoundaryRow } from './hooks';
import { AttendanceSectionNav } from './section-nav';

/** The policy by grade (read-only here: values are edited as drafts in the rules studio), work-location boundaries and what a punch captures. */
export function SettingsPage() {
  const t = useTranslations('attendance.settings');
  const tf = useTranslations('attendance.fields');
  const locale = useLocale();
  const access = useAccess();
  const errorText = useErrorText();
  const policy = trpc.attendance.policy.get.useQuery(undefined, {
    enabled: access.policy,
    retry: false,
  });
  const boundaries = trpc.attendance.boundaries.list.useQuery(undefined, {
    enabled: access.rosterRead,
    retry: false,
  });
  const [editing, setEditing] = useState<BoundaryRow | null>(null);
  const matrix = policy.data?.matrix;
  const tv = useTranslations('attendance.values');
  const showValue = (value: string, result: string) =>
    result === 'boolean'
      ? t(value === 'true' ? 'yes' : 'no')
      : result === 'text' && tv.has(value as never)
        ? tv(value as never)
        : value;

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.rules ? (
            <Button asChild leading={<ExternalLink />}>
              <Link href="/staff/settings/rules/attendance_policy">{t('openRules')}</Link>
            </Button>
          ) : undefined
        }
      />
      <AttendanceSectionNav />

      {access.policy && (
        <section aria-labelledby="policy-h" className="mb-10">
          <h2 id="policy-h" className="mb-1 text-title-2">
            {t('policyTitle')}
          </h2>
          <p className="mb-3 text-callout text-text-2">{t('policyText')}</p>
          {policy.isLoading && <Skeleton className="h-64 w-full" />}
          {policy.isError && <LoadError query={policy} title={errorText(policy.error)} />}
          {policy.data && !matrix && <Banner tone="warning" title={t('noPolicy')} />}
          {matrix && (
            <>
              <p className="mb-3 flex flex-wrap items-center gap-2 text-callout text-text-2">
                <Badge tone="accent" icon={false}>
                  {t('inForce', { date: formatDay(matrix.effectiveFrom, locale) })}
                </Badge>
                <Badge tone={matrix.verified ? 'positive' : 'warning'}>
                  {matrix.verified ? t('verified') : t('unverified')}
                </Badge>
                {matrix.source === 'demo' && (
                  <Badge tone="neutral" icon={false}>
                    {t('demo')}
                  </Badge>
                )}
                <span className="text-caption">{matrix.versionId}</span>
              </p>
              <div
                role="region"
                aria-label={t('policyTitle')}
                tabIndex={0}
                className="overflow-x-auto rounded-card border border-border bg-surface shadow-card outline-none focus-visible:ring-3 focus-visible:ring-accent"
              >
                <table
                  className="w-max min-w-full border-collapse text-callout"
                  aria-label={t('policyTitle')}
                >
                  <thead>
                    <tr className="bg-surface-2">
                      <th
                        scope="col"
                        className="sticky left-0 z-10 min-w-64 bg-surface-2 px-3 py-2 text-left text-caption text-text-2"
                      >
                        {t('field')}
                      </th>
                      {matrix.grades.map((g) => (
                        <th
                          key={g}
                          scope="col"
                          className="px-3 py-2 text-right text-caption text-text-2"
                        >
                          {g}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.fields.map((field) => (
                      <tr key={field.name} className="border-t border-border">
                        <th
                          scope="row"
                          className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-normal"
                        >
                          {tf(field.name as 'grace_minutes')}
                        </th>
                        {matrix.grades.map((g) => (
                          <td key={g} className="num px-3 py-2 text-right">
                            {showValue(field.values[g] ?? '', field.result)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>
      )}

      {access.rosterRead && (
        <section aria-labelledby="boundaries-h" className="mb-10">
          <h2 id="boundaries-h" className="mb-1 text-title-2">
            {t('boundariesTitle')}
          </h2>
          <p className="mb-3 text-callout text-text-2">{t('boundariesText')}</p>
          {boundaries.isLoading && <Skeleton className="h-40 w-full" />}
          <div className="grid gap-4 md:grid-cols-2">
            {boundaries.data?.map((b) => (
              <Card key={b.locationId} as="article" aria-label={b.name}>
                <CardHeader
                  title={`${b.name} · ${b.code}`}
                  subtitle={b.city}
                  action={
                    access.locationManage ? (
                      <Button size="sm" onClick={() => setEditing(b)}>
                        {t('setBoundary')}
                      </Button>
                    ) : undefined
                  }
                />
                <p className="mt-3 text-callout text-text-2">
                  {b.source === 'none'
                    ? t('noBoundary')
                    : t('boundary', {
                        lat: b.centreLat?.toFixed(5) ?? '',
                        lng: b.centreLng?.toFixed(5) ?? '',
                        radius: b.radiusM ?? 0,
                      })}
                </p>
                {b.source === 'core' && (
                  <Badge tone="neutral" icon={false}>
                    {t('fromRecord')}
                  </Badge>
                )}
              </Card>
            ))}
          </div>
        </section>
      )}

      {access.locationView && <RetentionSection canEdit={access.locationManage} />}

      <section aria-labelledby="capture-h">
        <h2 id="capture-h" className="mb-3 text-title-2">
          {t('captureTitle')}
        </h2>
        <Card>
          <ul className="list-disc space-y-2 pl-5 text-callout text-text-2">
            <li>{t('captureTime')}</li>
            <li>{t('captureLocation')}</li>
            <li>{t('captureSelfie')}</li>
            <li>{t('captureAudit')}</li>
          </ul>
        </Card>
      </section>

      {editing && <BoundarySheet value={editing} onClose={() => setEditing(null)} />}
    </Page>
  );
}

/** How long positions are kept. */
function RetentionSection({ canEdit }: { canEdit: boolean }) {
  const t = useTranslations('attendance.settings');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const current = trpc.attendance.places.retention.useQuery(undefined, { retry: false });
  const save = trpc.attendance.places.saveRetention.useMutation();
  const [typed, setTyped] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const days = typed ?? current.data?.retentionDays?.toString() ?? '';
  const waiting = current.data?.pendingDays ?? null;
  // The request for a shorter period, when it is this person's to decide (never their own).
  const [toDecide] = useDecidable('attendance.location_retention');
  return (
    <section aria-labelledby="retention-h" className="mb-10">
      <h2 id="retention-h" className="mb-1 text-title-2">
        {t('locationTitle')}
      </h2>
      <p className="mb-3 text-callout text-text-2">{t('locationText')}</p>
      {current.isLoading && <Skeleton className="h-24 w-full" />}
      {current.isError && <LoadError query={current} title={errorText(current.error)} />}
      {current.data && (
        <Card>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={async (event) => {
              event.preventDefault();
              setFailure(null);
              try {
                const saved = await save.mutateAsync({
                  retentionDays: Math.round(Number(days)),
                });
                await Promise.all([
                  utils.attendance.places.invalidate(),
                  utils.attendance.me.invalidate(),
                ]);
                setTyped(null);
                toast({
                  tone: 'positive',
                  title: t(saved.awaitingApproval ? 'retentionSent' : 'saved'),
                });
              } catch (error) {
                setFailure(errorText(error));
              }
            }}
          >
            <Field label={t('retentionDays')} className="sm:w-56">
              <Input
                inputMode="numeric"
                value={days}
                disabled={!canEdit || waiting !== null}
                onChange={(e) => setTyped(e.target.value)}
              />
            </Field>
            {canEdit && (
              <Button
                type="submit"
                loading={save.isPending}
                disabled={!days.trim() || waiting !== null}
              >
                {t('save')}
              </Button>
            )}
          </form>
          {failure && <Banner tone="negative" title={failure} />}
          {waiting !== null && (
            <div
              className="mt-3 flex flex-wrap items-center gap-3 text-callout text-text-2"
              data-testid="retention-pending"
            >
              <p>{t('retentionWaiting', { days: waiting })}</p>
              {toDecide && (
                <DecisionButtons
                  requestId={toDecide}
                  subject={t('retentionWaiting', { days: waiting })}
                  onDone={() => void utils.attendance.places.invalidate()}
                />
              )}
            </div>
          )}
          {current.data.retentionDays === null && (
            <p className="mt-3 text-callout text-text-2">{t('retentionUnset')}</p>
          )}
          <p className="mt-3 text-callout text-text-2">{t('noticeWording')}</p>
        </Card>
      )}
    </section>
  );
}

function BoundarySheet({ value, onClose }: { value: BoundaryRow; onClose: () => void }) {
  const t = useTranslations('attendance.settings');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const save = trpc.attendance.boundaries.save.useMutation();
  const [lat, setLat] = useState(value.centreLat?.toString() ?? '');
  const [lng, setLng] = useState(value.centreLng?.toString() ?? '');
  const [radius, setRadius] = useState(value.radiusM?.toString() ?? '150');
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('boundarySheet', { name: value.name })}
        description={t('boundarySheetText')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={async () => {
                setFailure(null);
                try {
                  await save.mutateAsync({
                    locationId: value.locationId,
                    centreLat: Number(lat),
                    centreLng: Number(lng),
                    radiusM: Math.round(Number(radius)),
                  });
                  await utils.attendance.boundaries.invalidate();
                  toast({ tone: 'positive', title: t('saved') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5">
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('latitude')} required>
            <Input
              name="latitude"
              autoComplete="off"
              inputMode="decimal"
              value={lat}
              onChange={(e) => setLat(e.target.value)}
            />
          </Field>
          <Field label={t('longitude')} required>
            <Input
              name="longitude"
              autoComplete="off"
              inputMode="decimal"
              value={lng}
              onChange={(e) => setLng(e.target.value)}
            />
          </Field>
          <Field label={t('radius')} required>
            <Input
              name="radius"
              autoComplete="off"
              inputMode="numeric"
              value={radius}
              onChange={(e) => setRadius(e.target.value)}
            />
          </Field>
        </div>
      </SheetContent>
    </Sheet>
  );
}
