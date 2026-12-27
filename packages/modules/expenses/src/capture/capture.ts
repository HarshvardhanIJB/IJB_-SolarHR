import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  billCaptures,
  documentUploadIntents,
  documentVersions,
  employments,
  locations,
  positionVersions,
  travelLegs,
} from '@solarhr/db';
import {
  NotFoundError,
  ValidationError,
  businessDate,
  distanceMeters,
  geofenceSchema,
  type ScopedSession,
} from '@solarhr/core';
import {
  completeUpload,
  contentMatchesMediaType,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { getObjectStore } from '@solarhr/core/storage';
import { orgTimeZone, zonedMs } from '@solarhr/module-attendance';
import { now as clockNow } from '../clock';
import { scrubPhotoLocation, type PhotoFacts } from '../pure/photo';

/*
 * The moment a bill's file is uploaded (row 41): what the browser said about where and when, what
 * the photo itself carries, and the stored file with its own location blanked. Every upload of a
 * bill goes through here, whether or not a reader is switched on.
 */

export type CaptureRow = typeof billCaptures.$inferSelect;

/** What the browser answered when asked where it is. Refusing is allowed and recorded. */
export type PositionInput =
  | { state: 'recorded'; lat: number; lng: number; accuracyM: number }
  | { state: 'none'; reason: 'refused' | 'unavailable' | 'not_asked' };

export const NO_POSITION: PositionInput = { state: 'none', reason: 'not_asked' };

export interface CaptureOwner {
  ownerKind: 'expense_bill' | 'petty_draft';
  /** The document store's owner type of the file. */
  ownerEntityType: string;
  /** The bill or draft, which may not exist yet. */
  ownerId: string;
  claimId?: string | null;
  floatId?: string | null;
  personId: string;
  legalEntityId: string;
}

function checkPosition(position: PositionInput): void {
  if (position.state !== 'recorded') return;
  const { lat, lng, accuracyM } = position;
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !Number.isFinite(accuracyM) ||
    Math.abs(lat) > 90 ||
    Math.abs(lng) > 180 ||
    accuracyM < 0
  ) {
    throw new ValidationError('errors.expenses.badPosition');
  }
}

/** The camera's clock as an instant: by the offset it wrote, or the organisation's time zone. */
function takenInstant(taken: PhotoFacts['takenAt'], zone: string): Date | null {
  if (!taken) return null;
  const at = taken.offset
    ? new Date(`${taken.local}${taken.offset}`)
    : new Date(
        zonedMs(taken.local.slice(0, 10), taken.local.slice(11, 16), zone) +
          Number(taken.local.slice(17, 19)) * 1000,
      );
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * An upload that was refused. It is returned, not thrown: the rejection and its audit entry are
 * written in this transaction and have to commit. The route tells the person afterwards.
 */
export interface Refused {
  rejected: string;
}

/**
 * The upload that was stored, or the refusal as the error it is. Call it outside the transaction
 * that finished the upload: thrown inside, it would take the record of the refusal with it.
 */
export function storedUpload<T extends object>(result: T): Exclude<T, Refused> {
  if ('rejected' in result && typeof result.rejected === 'string') {
    throw new ValidationError(result.rejected);
  }
  return result as Exclude<T, Refused>;
}

/**
 * Finishes a bill upload. The caller has checked that they may attach a file to `owner`;
 * `documents` is the session the document store is reached with. The photo's location is read,
 * then blanked in the stored bytes before the version is made, so no download ever carries it and
 * the version's hash is always that of the blanked file.
 */
export async function commitBillPhoto(
  s: ScopedSession,
  input: {
    intentId: string;
    owner: CaptureOwner;
    documents: ScopedSession;
    position: PositionInput;
  },
  deps: DocumentDeps = {},
): Promise<{ documentId: string; capture: CaptureRow; rejected?: undefined } | Refused> {
  const { owner, position } = input;
  checkPosition(position);
  if (!s.actor.userId) throw new NotFoundError();
  // Only an upload this person asked for this owner is read and rewritten.
  const [intent] = await s.tx
    .select()
    .from(documentUploadIntents)
    .where(
      and(
        eq(documentUploadIntents.orgId, s.actor.orgId),
        eq(documentUploadIntents.id, input.intentId),
        eq(documentUploadIntents.ownerEntityType, owner.ownerEntityType),
        eq(documentUploadIntents.ownerEntityId, owner.ownerId),
        eq(documentUploadIntents.requestedBy, s.actor.userId),
      ),
    )
    .for('update');
  if (!intent) throw new NotFoundError();
  const store = deps.store ?? getObjectStore();
  // A closed upload is left to the document store to refuse.
  const bytes = intent.status === 'pending' ? await store.get(intent.storageKey) : null;
  let facts: PhotoFacts = { place: null, takenAt: null };
  let sizeBytes = intent.declaredSizeBytes;
  // A file that is not what it was said to be is not read: the document store refuses it.
  if (
    bytes &&
    bytes.length === sizeBytes &&
    contentMatchesMediaType(bytes, intent.declaredMediaType)
  ) {
    const scrubbed = scrubPhotoLocation(bytes);
    facts = scrubbed;
    if (!scrubbed.bytes) {
      // Never stored as it came: the upload goes, on the record, and the person is told.
      const code = 'errors.expenses.unreadablePhoto';
      await store.delete(intent.storageKey);
      await s.tx
        .update(documentUploadIntents)
        .set({ status: 'rejected', rejectionCode: code })
        .where(eq(documentUploadIntents.id, intent.id));
      await s.audit({
        action: 'expenses.bill.upload_refused',
        entityType: 'expenses.bill_upload',
        entityId: intent.id,
        metadata: { code },
      });
      return { rejected: code };
    }
    if (scrubbed.changed) {
      await store.put(intent.storageKey, scrubbed.bytes, {
        contentType: intent.declaredMediaType,
      });
      // Less than was uploaded is kept, and the document store checks the size it was told.
      sizeBytes = scrubbed.bytes.length;
      await s.tx
        .update(documentUploadIntents)
        .set({ declaredSizeBytes: sizeBytes })
        .where(eq(documentUploadIntents.id, intent.id));
    }
  }
  const result = await completeUpload(input.documents, input.intentId, {
    ...deps,
    completing: owner.ownerEntityType,
  });
  if (result.status === 'rejected') {
    // The document store keeps the file of an upload that ran out of time, and the sweep looks at
    // pending ones only. If it cannot be removed this throws, and the upload stays pending for it.
    if (result.code === 'errors.documents.intentExpired') await store.delete(intent.storageKey);
    return { rejected: result.code };
  }
  const zone = await orgTimeZone(s);
  const [capture] = await s.tx
    .insert(billCaptures)
    .values({
      orgId: s.actor.orgId,
      documentId: result.document.id,
      versionNo: result.version.versionNo,
      ownerKind: owner.ownerKind,
      ownerId: owner.ownerId,
      claimId: owner.claimId ?? null,
      floatId: owner.floatId ?? null,
      personId: owner.personId,
      legalEntityId: owner.legalEntityId,
      capturedBy: s.actor.userId,
      mediaType: intent.declaredMediaType,
      sizeBytes,
      locationState: position.state,
      noLocationReason: position.state === 'none' ? position.reason : null,
      lat: position.state === 'recorded' ? position.lat : null,
      lng: position.state === 'recorded' ? position.lng : null,
      accuracyM: position.state === 'recorded' ? position.accuracyM : null,
      photoLat: facts.place?.lat ?? null,
      photoLng: facts.place?.lng ?? null,
      photoTakenAt: takenInstant(facts.takenAt, zone),
      capturedAt: clockNow(),
    })
    .returning();
  await s.audit({
    action: 'expenses.bill.captured',
    entityType: 'expenses.bill_capture',
    entityId: capture!.id,
    // Never the coordinates: the audit log is read by more people than a location may be.
    metadata: {
      documentId: result.document.id,
      location: position.state,
      photoPlace: facts.place
        ? 'found'
        : intent.declaredMediaType === 'application/pdf'
          ? 'not_searched'
          : 'none',
    },
  });
  return { documentId: result.document.id, capture: capture! };
}

/**
 * The latest capture of each owner (a replaced photo adds a capture), for the file as it is now. A
 * version added by another road than the claim screens has no capture: what was said of the file
 * before it is not said of it, so it reads as "no location recorded" and as nothing read.
 */
export async function capturesOf(
  s: ScopedSession,
  ownerIds: readonly string[],
): Promise<Map<string, CaptureRow & { replaced: boolean }>> {
  if (ownerIds.length === 0) return new Map();
  const rows = await s.tx
    .select()
    .from(billCaptures)
    .where(and(eq(billCaptures.orgId, s.actor.orgId), inArray(billCaptures.ownerId, [...ownerIds])))
    .orderBy(desc(billCaptures.versionNo));
  if (rows.length === 0) return new Map();
  const versions = await s.tx
    .select({
      documentId: documentVersions.documentId,
      latest: sql<number>`max(${documentVersions.versionNo})::int`,
    })
    .from(documentVersions)
    .where(
      and(
        eq(documentVersions.orgId, s.actor.orgId),
        inArray(
          documentVersions.documentId,
          rows.map((r) => r.documentId),
        ),
      ),
    )
    .groupBy(documentVersions.documentId);
  const latest = new Map(versions.map((v) => [v.documentId, v.latest]));
  const out = new Map<string, CaptureRow & { replaced: boolean }>();
  for (const row of rows) {
    if (out.has(row.ownerId)) continue;
    const replaced = (latest.get(row.documentId) ?? row.versionNo) > row.versionNo;
    out.set(
      row.ownerId,
      replaced
        ? {
            ...row,
            replaced,
            locationState: 'none',
            noLocationReason: 'not_asked',
            lat: null,
            lng: null,
            accuracyM: null,
            photoLat: null,
            photoLng: null,
            photoTakenAt: null,
          }
        : { ...row, replaced },
    );
  }
  return out;
}

export interface Fence {
  name: string;
  city: string;
  lat: number;
  lng: number;
}

/** The centre of a location's boundary: the circle's, or the average of the polygon's corners. */
function fenceCentre(geofence: unknown): { lat: number; lng: number } | null {
  const parsed = geofenceSchema.safeParse(geofence);
  if (!parsed.success) return null;
  const fence = parsed.data;
  if (fence.type === 'circle') return { lat: fence.lat, lng: fence.lng };
  const n = fence.points.length;
  return {
    lat: fence.points.reduce((sum, p) => sum + p[0], 0) / n,
    lng: fence.points.reduce((sum, p) => sum + p[1], 0) / n,
  };
}

export interface PlaceReference {
  /** The person's work location on the day of the capture, when it has a boundary. */
  work: Fence | null;
  /** For a trip's bill: company sites in a destination city, or the cities without any. */
  trip: { sites: Fence[]; cities: string[] } | null;
}

/** What a capture's place is measured against. No map and no geocoder: only our own boundaries. */
export async function placeReference(
  s: ScopedSession,
  input: { personId: string; on: string; tripId: string | null },
): Promise<PlaceReference> {
  const [seat] = await s.tx
    .select({
      name: locations.name,
      city: locations.city,
      geofence: locations.geofence,
    })
    .from(employments)
    .innerJoin(positionVersions, eq(positionVersions.positionId, employments.positionId))
    .innerJoin(locations, eq(locations.id, positionVersions.locationId))
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        eq(employments.personId, input.personId),
        lte(employments.startDate, input.on),
        or(isNull(employments.endDate), gte(employments.endDate, input.on)),
        lte(positionVersions.effectiveFrom, input.on),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, input.on)),
      ),
    )
    .orderBy(desc(employments.startDate), desc(positionVersions.effectiveFrom))
    .limit(1);
  const centre = seat ? fenceCentre(seat.geofence) : null;
  const work = seat && centre ? { name: seat.name, city: seat.city, ...centre } : null;
  if (!input.tripId) return { work, trip: null };
  const legs = await s.tx
    .select({ city: travelLegs.toCity, isReturn: travelLegs.isReturn })
    .from(travelLegs)
    .where(and(eq(travelLegs.orgId, s.actor.orgId), eq(travelLegs.tripId, input.tripId)));
  const cities = [...new Set(legs.filter((l) => !l.isReturn).map((l) => l.city.trim()))];
  if (cities.length === 0) return { work, trip: null };
  const rows = await s.tx
    .select({ name: locations.name, city: locations.city, geofence: locations.geofence })
    .from(locations)
    .where(
      and(
        eq(locations.orgId, s.actor.orgId),
        inArray(
          sql`lower(btrim(${locations.city}))`,
          cities.map((c) => c.toLowerCase()),
        ),
      ),
    );
  const sites = rows.flatMap((r) => {
    const c = fenceCentre(r.geofence);
    return c ? [{ name: r.name, city: r.city, ...c }] : [];
  });
  return { work, trip: { sites, cities } };
}

export interface LocationView {
  state: 'recorded' | 'none' | 'removed';
  reason: string | null;
  place: { lat: number; lng: number; accuracyM: number } | null;
  photoPlace: { lat: number; lng: number } | null;
  /** False for a PDF: it is not rebuilt or searched through, so no place found says nothing. */
  fileSearched: boolean;
  /** The organisation's date and time, never the browser's. */
  capturedOn: string;
  capturedTime: string;
  photoTakenOn: string | null;
  photoTakenTime: string | null;
  /** Between where the browser was and where the photo says it was taken. */
  photoDistanceM: number | null;
  /** Minutes from the photo being taken to it being uploaded (negative: the camera is ahead). */
  photoAgeMinutes: number | null;
  fromWork: { name: string; distanceM: number } | null;
  fromDestination:
    | { kind: 'site'; name: string; distanceM: number }
    | { kind: 'no_coordinates'; cities: string[] }
    | null;
}

/** A capture's location as words and numbers for one who is allowed to see it (checked by the caller). */
export async function locationView(
  s: ScopedSession,
  capture: CaptureRow,
  tripId: string | null,
): Promise<LocationView> {
  const zone = await orgTimeZone(s);
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const capturedOn = businessDate(zone, capture.capturedAt);
  const place =
    capture.lat !== null && capture.lng !== null
      ? { lat: capture.lat, lng: capture.lng, accuracyM: capture.accuracyM ?? 0 }
      : null;
  const photoPlace =
    capture.photoLat !== null && capture.photoLng !== null
      ? { lat: capture.photoLat, lng: capture.photoLng }
      : null;
  const at = place ?? photoPlace;
  const reference = await placeReference(s, {
    personId: capture.personId,
    on: capturedOn,
    tripId,
  });
  let fromDestination: LocationView['fromDestination'] = null;
  if (reference.trip && at) {
    const nearest = reference.trip.sites
      .map((site) => ({ name: site.name, distanceM: Math.round(distanceMeters(at, site)) }))
      .sort((a, b) => a.distanceM - b.distanceM)[0];
    fromDestination = nearest
      ? { kind: 'site', ...nearest }
      : { kind: 'no_coordinates', cities: reference.trip.cities };
  }
  return {
    state: capture.locationState as LocationView['state'],
    reason: capture.noLocationReason,
    place,
    photoPlace,
    fileSearched: capture.mediaType !== 'application/pdf',
    capturedOn,
    capturedTime: clock.format(capture.capturedAt),
    photoTakenOn: capture.photoTakenAt ? businessDate(zone, capture.photoTakenAt) : null,
    photoTakenTime: capture.photoTakenAt ? clock.format(capture.photoTakenAt) : null,
    photoDistanceM: place && photoPlace ? Math.round(distanceMeters(place, photoPlace)) : null,
    photoAgeMinutes: capture.photoTakenAt
      ? Math.round((capture.capturedAt.getTime() - capture.photoTakenAt.getTime()) / 60_000)
      : null,
    fromWork:
      reference.work && at
        ? {
            name: reference.work.name,
            distanceM: Math.round(distanceMeters(at, reference.work)),
          }
        : null,
    fromDestination,
  };
}
