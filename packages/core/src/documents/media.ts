import { ValidationError } from '../errors';

/*
 * Media-type checks run on the server against the bytes, never on the client's claim. Only the
 * formats HR needs are supported; anything else (SVG, HTML, scripts) is refused.
 */

const OOXML = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export const supportedMediaTypes = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'text/plain',
  'text/csv',
  // Only for bundles the product makes itself (the vault's exports); no upload type allows it.
  'application/zip',
  ...OOXML,
] as const;

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

/** True when the content is consistent with the declared media type. */
export function contentMatchesMediaType(bytes: Uint8Array, mediaType: string): boolean {
  if (bytes.length === 0) return false;
  switch (mediaType) {
    case 'application/pdf':
      // The header may follow up to 1 KiB of leading bytes.
      return Buffer.from(bytes.subarray(0, 1024)).includes('%PDF-');
    case 'image/png':
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case 'application/zip':
      return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
    case 'image/gif':
      return startsWith(bytes, [0x47, 0x49, 0x46, 0x38]);
    case 'image/webp':
      return (
        startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
        startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
      );
    case 'text/plain':
    case 'text/csv': {
      if (bytes.includes(0)) return false;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return true;
      } catch {
        return false;
      }
    }
    default:
      return OOXML.has(mediaType) && startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  }
}

export function isSupportedMediaType(mediaType: string): boolean {
  return (supportedMediaTypes as readonly string[]).includes(mediaType);
}

/** Throws a ValidationError unless the file is allowed for the type and its bytes match. */
export function assertUploadAllowed(
  type: { allowedMediaTypes: readonly string[]; maxSizeBytes: number },
  file: { mediaType: string; size: number },
  bytes?: Uint8Array,
): void {
  if (!isSupportedMediaType(file.mediaType) || !type.allowedMediaTypes.includes(file.mediaType)) {
    throw new ValidationError('errors.documents.mediaTypeNotAllowed');
  }
  if (file.size <= 0) throw new ValidationError('errors.documents.empty');
  if (file.size > type.maxSizeBytes) throw new ValidationError('errors.documents.tooLarge');
  if (bytes) {
    if (bytes.length !== file.size) throw new ValidationError('errors.documents.sizeMismatch');
    if (!contentMatchesMediaType(bytes, file.mediaType)) {
      throw new ValidationError('errors.documents.contentMismatch');
    }
  }
}
