import { contentMatchesMediaType } from '../documents/media';
import type { ObjectStore } from '../storage';

/** A stored picture as a data URI, only when its bytes are what they claim: PNG or JPEG. */
function imageDataUri(bytes: Buffer | null): string | null {
  if (!bytes) return null;
  for (const mediaType of ['image/png', 'image/jpeg'] as const) {
    if (contentMatchesMediaType(bytes, mediaType))
      return `data:${mediaType};base64,${bytes.toString('base64')}`;
  }
  return null;
}

/** A legal entity's logo and letterhead as data URIs (null where it has none), for any paper. */
export async function entityImages(
  entity: { logoFileKey: string | null; letterheadFileKey: string | null },
  store: ObjectStore,
): Promise<{ logo: string | null; letterhead: string | null }> {
  const fetch = async (key: string | null) => (key ? imageDataUri(await store.get(key)) : null);
  return {
    logo: await fetch(entity.logoFileKey),
    letterhead: await fetch(entity.letterheadFileKey),
  };
}
