/*
 * Reusable document pieces (WP-12): an upload control with camera capture, a document list with
 * versions-aware rows and expiry state, a consent step (inside the upload control) and a viewer
 * panel. They depend only on `@solarhr/ui` and the contracts in `types.ts`; a screen supplies the
 * adapters that call its own server procedures. Text lives in `messages/en/documents.json`.
 */
export { DocumentUpload, type DocumentUploadProps } from './document-upload';
export { DocumentList, type DocumentListProps } from './document-list';
export { DocumentViewerPanel, type DocumentViewerPanelProps } from './document-viewer-panel';
export { acceptFor, checkFile, formatBytes, putToSignedUrl } from './upload';
export type * from './types';
