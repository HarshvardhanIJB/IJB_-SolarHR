import type { DocumentTypeInfo } from './types';

/** Why a chosen file cannot be uploaded for a type, as a translation key under `documents.errors`. */
export function checkFile(
  type: Pick<DocumentTypeInfo, 'allowedMediaTypes' | 'maxSizeBytes'>,
  file: Pick<File, 'type' | 'size'>,
): 'unsupportedType' | 'tooLarge' | 'empty' | null {
  if (file.size === 0) return 'empty';
  if (!type.allowedMediaTypes.includes(file.type)) return 'unsupportedType';
  if (file.size > type.maxSizeBytes) return 'tooLarge';
  return null;
}

/** `1.2 MB` style size. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** File extensions for the file picker's `accept`, from the media types a type allows. */
export function acceptFor(type: Pick<DocumentTypeInfo, 'allowedMediaTypes'>): string {
  return type.allowedMediaTypes.join(',');
}

/** PUTs the file to a signed URL with the exact headers the server returned; reports progress 0 to 1. */
export function putToSignedUrl(
  url: string,
  headers: Record<string, string>,
  file: File,
  onProgress: (fraction: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error(`upload failed (${request.status})`));
    request.onerror = () => reject(new Error('upload failed'));
    request.send(file);
  });
}
