/** Reads an image file and returns a JPEG no larger than `maxSide` pixels, as base64 (no data URL prefix). */
export async function imageToJpegBase64(
  file: File,
  maxSide = 960,
  quality = 0.82,
): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas');
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob: Blob = await new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/jpeg', quality),
  );
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/**
 * How long a press waits for the device before it goes on without a position. A browser's own
 * timeout does not run while its permission prompt is unanswered, so an ignored prompt would
 * otherwise leave the button working until the page is reloaded.
 */
export const POSITION_WAIT_SECONDS = 20;

/** The device position at this moment, or null when it is refused, unavailable or too slow. Never stored on the client. */
export function currentPosition(
  timeoutMs = 10_000,
): Promise<{ lat: number; lng: number; accuracyM: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null);
    // A later answer from the browser changes nothing: a promise settles once.
    const giveUp = setTimeout(() => resolve(null), POSITION_WAIT_SECONDS * 1000);
    const answer = (position: { lat: number; lng: number; accuracyM: number } | null) => {
      clearTimeout(giveUp);
      resolve(position);
    };
    navigator.geolocation.getCurrentPosition(
      (p) =>
        answer({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: p.coords.accuracy }),
      () => answer(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

/**
 * What to say after a punch or check-in that should have recorded a location: none was read, or the
 * reading was too poor for the server to use. Null when there is nothing to say. A key of
 * `attendance.punch`.
 */
export function unrecordedKey(
  expected: boolean,
  position: unknown,
  locationStatus?: string,
): 'noPosition' | 'weakPosition' | null {
  if (!expected) return null;
  if (!position) return 'noPosition';
  return locationStatus === 'unavailable' ? 'weakPosition' : null;
}
