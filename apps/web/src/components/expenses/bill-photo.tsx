'use client';

import { Badge, Button, Field, Input, toast } from '@solarhr/ui';
import { MapPin, TriangleAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDay, useErrorText, useMoney } from './hooks';
import type { BillView } from './hooks';

/*
 * What is said about a bill's photo, wherever a bill is shown: what was read from it and changed,
 * where and when it was captured (only the server decides who is told), and what it matches among
 * bills claimed or paid before.
 */

export type BillPhoto = NonNullable<BillView['photo']>;
type Place = NonNullable<BillPhoto['location']>;

const MONEY_FIELDS = new Set([
  'amountPaise',
  'taxableValuePaise',
  'cgstPaise',
  'sgstPaise',
  'igstPaise',
  'cessPaise',
]);

export function ReadingNote({ photo }: { photo: BillPhoto | null }) {
  const t = useTranslations('expenses.photo');
  const money = useMoney();
  const day = useDay();
  const reading = photo?.reading;
  if (!reading?.confirmed || Object.keys(reading.proposed).length === 0) return null;
  const words = (field: string, value: string) => {
    if (!value) return t('empty');
    if (MONEY_FIELDS.has(field)) return money(value);
    return field === 'billDate' ? day(value) : value;
  };
  return (
    <div className="mt-2 flex flex-col gap-1" data-testid="reading-note">
      <div>
        <Badge tone="accent" icon={false}>
          {t('readLabel')}
        </Badge>
      </div>
      {reading.corrections.length === 0 ? (
        <p className="text-caption text-text-2">{t('asRead')}</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {reading.corrections.map((c) => (
            <li key={c.field} className="text-caption text-text-2" data-testid="correction">
              {t('changed', {
                field: t(`field_${c.field}` as never),
                proposed: words(c.field, c.proposed),
                confirmed: words(c.field, c.confirmed),
              })}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function PlaceNote({ place }: { place: Place | null | undefined }) {
  const t = useTranslations('expenses.place');
  const day = useDay();
  if (!place) return null;
  const coordinate = (value: number) => value.toFixed(5);
  const distance = (metres: number) =>
    metres < 1000
      ? t('metres', { value: metres })
      : t('kilometres', { value: (metres / 1000).toFixed(1) });
  return (
    <div className="mt-2 flex gap-2 text-caption text-text-2" data-testid="bill-place">
      <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <span>{t('uploadedAt', { date: day(place.capturedOn), time: place.capturedTime })}</span>
        {place.place ? (
          <span className="num" data-testid="bill-coordinates">
            {t('at', {
              lat: coordinate(place.place.lat),
              lng: coordinate(place.place.lng),
              accuracy: Math.round(place.place.accuracyM),
            })}
          </span>
        ) : (
          <span data-testid="bill-no-location">
            {place.state === 'removed' ? t('removed') : t(`none_${place.reason}` as never)}
          </span>
        )}
        {!place.fileSearched && !place.photoPlace && (
          <span data-testid="pdf-not-searched">{t('pdfNotSearched')}</span>
        )}
        {place.photoTakenOn && (
          <span>
            {t('photoTaken', { date: day(place.photoTakenOn), time: place.photoTakenTime ?? '' })}
          </span>
        )}
        {place.photoPlace && (
          <span className="num" data-testid="photo-coordinates">
            {t('photoAt', {
              lat: coordinate(place.photoPlace.lat),
              lng: coordinate(place.photoPlace.lng),
            })}
            {place.photoDistanceM !== null &&
              ` · ${t('photoApart', { distance: distance(place.photoDistanceM) })}`}
          </span>
        )}
        {place.fromWork && (
          <span data-testid="from-work">
            {t('fromWork', {
              distance: distance(place.fromWork.distanceM),
              name: place.fromWork.name,
            })}
          </span>
        )}
        {place.fromDestination?.kind === 'site' && (
          <span data-testid="from-destination">
            {t('fromSite', {
              distance: distance(place.fromDestination.distanceM),
              name: place.fromDestination.name,
            })}
          </span>
        )}
        {place.fromDestination?.kind === 'no_coordinates' && (
          <span data-testid="from-destination">
            {t('noCoordinates', { cities: place.fromDestination.cities.join(', ') })}
          </span>
        )}
      </div>
    </div>
  );
}

/** What a bill matches, and the reason it goes on: typed by the claimant, read by the approver. */
export function DuplicateNote({
  bill,
  editable = false,
  onSaved,
}: {
  bill: Pick<BillView, 'id' | 'duplicates' | 'duplicateReason'>;
  editable?: boolean;
  onSaved?: () => void;
}) {
  const t = useTranslations('expenses.duplicate');
  const errorText = useErrorText();
  const [reason, setReason] = useState(bill.duplicateReason ?? '');
  const save = trpc.expenses.bills.duplicateReason.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      onSaved?.();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (bill.duplicates.length === 0) return null;
  return (
    <div
      className="mt-2 flex flex-col gap-2 rounded-card border border-warning bg-surface-2 p-3"
      data-testid="duplicate-note"
    >
      <p className="flex items-center gap-2 text-callout text-warning-ink">
        <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
        {t('title')}
      </p>
      <ul className="flex flex-col gap-0.5 text-callout">
        {bill.duplicates.map((d, i) => (
          <li key={`${d.source}-${d.label ?? 'hidden'}-${i}`} data-testid="duplicate-match">
            {d.label
              ? t(`${d.source}_${d.match}` as 'claim_file', { label: d.label })
              : t(`${d.source}Hidden_${d.match}` as never)}
          </li>
        ))}
      </ul>
      {editable ? (
        <div className="flex flex-wrap items-end gap-2">
          <Field
            label={t('reasonLabel')}
            hint={t('reasonHint')}
            required
            className="min-w-0 flex-1"
          >
            <Input
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (reason.trim().length >= 5) save.mutate({ billId: bill.id, reason });
              }}
              data-testid="duplicate-reason"
            />
          </Field>
          <Button
            size="sm"
            loading={save.isPending}
            disabled={reason.trim().length < 5 || reason.trim() === bill.duplicateReason}
            onClick={() => save.mutate({ billId: bill.id, reason })}
          >
            {t('save')}
          </Button>
        </div>
      ) : (
        <p className="text-callout text-text-2" data-testid="duplicate-given">
          {bill.duplicateReason ? t('given', { reason: bill.duplicateReason }) : t('missing')}
        </p>
      )}
    </div>
  );
}
