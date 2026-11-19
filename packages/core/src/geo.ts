import { z } from 'zod';

/** GPS boundary of a location: a circle or a polygon of [lat, lng] points. */
export const geofenceSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('circle'),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    radiusM: z.number().positive(),
  }),
  z.object({
    type: z.literal('polygon'),
    points: z.array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])).min(3),
  }),
]);
export type Geofence = z.infer<typeof geofenceSchema>;

const EARTH_RADIUS_M = 6_371_008.8;

export function distanceMeters(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

/** True when the point lies inside the geofence (ray casting for polygons). */
export function isWithinGeofence(fence: Geofence, point: { lat: number; lng: number }): boolean {
  if (fence.type === 'circle') return distanceMeters(fence, point) <= fence.radiusM;
  let inside = false;
  const pts = fence.points;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [latI, lngI] = pts[i]!;
    const [latJ, lngJ] = pts[j]!;
    const crosses =
      lngI > point.lng !== lngJ > point.lng &&
      point.lat < ((latJ - latI) * (point.lng - lngI)) / (lngJ - lngI) + latI;
    if (crosses) inside = !inside;
  }
  return inside;
}
