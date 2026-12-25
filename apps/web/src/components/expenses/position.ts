/** Where the browser says it is, or why it does not. Never stored on the device. */
export type BillPosition =
  | { state: 'recorded'; lat: number; lng: number; accuracyM: number }
  | { state: 'none'; reason: 'refused' | 'unavailable' };

/**
 * Asks once, at the moment a bill is photographed or chosen. Refusing, having no signal or taking
 * too long is allowed: the upload goes on and records that there is no location.
 */
export function askPosition(timeoutMs = 10_000): Promise<BillPosition> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      return resolve({ state: 'none', reason: 'unavailable' });
    }
    // A prompt left unanswered gives no callback at all.
    const gaveUp = setTimeout(
      () => resolve({ state: 'none', reason: 'unavailable' }),
      timeoutMs + 2_000,
    );
    const answer = (position: BillPosition) => {
      clearTimeout(gaveUp);
      resolve(position);
    };
    navigator.geolocation.getCurrentPosition(
      (p) =>
        answer({
          state: 'recorded',
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracyM: p.coords.accuracy,
        }),
      (error) =>
        answer({
          state: 'none',
          reason: error.code === error.PERMISSION_DENIED ? 'refused' : 'unavailable',
        }),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}
