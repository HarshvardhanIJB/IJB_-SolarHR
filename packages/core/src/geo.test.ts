import { describe, expect, it } from 'vitest';
import { geofenceSchema, isWithinGeofence } from './geo';

describe('geofence', () => {
  it('checks circles by distance', () => {
    const fence = geofenceSchema.parse({
      type: 'circle',
      lat: 18.5204,
      lng: 73.8567,
      radiusM: 200,
    });
    expect(isWithinGeofence(fence, { lat: 18.521, lng: 73.857 })).toBe(true);
    expect(isWithinGeofence(fence, { lat: 18.53, lng: 73.8567 })).toBe(false);
  });

  it('checks polygons by ray casting', () => {
    const fence = geofenceSchema.parse({
      type: 'polygon',
      points: [
        [27.53, 71.91],
        [27.55, 71.91],
        [27.55, 71.94],
        [27.53, 71.94],
      ],
    });
    expect(isWithinGeofence(fence, { lat: 27.54, lng: 71.92 })).toBe(true);
    expect(isWithinGeofence(fence, { lat: 27.56, lng: 71.92 })).toBe(false);
  });

  it('rejects invalid boundaries', () => {
    expect(() => geofenceSchema.parse({ type: 'circle', lat: 100, lng: 0, radiusM: 5 })).toThrow();
    expect(() => geofenceSchema.parse({ type: 'polygon', points: [[0, 0]] })).toThrow();
  });
});
