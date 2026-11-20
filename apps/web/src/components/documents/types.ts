/*
 * Contracts of the reusable document pieces. They know nothing about people: a screen supplies
 * an adapter that calls its own server procedures (which decide owner, scope and permissions), so
 * the candidate portal, expenses and others can reuse the same controls.
 */

export type ExpiryState = 'none' | 'valid' | 'expiring' | 'expired';

export interface DocumentTypeInfo {
  key: string;
  name: string;
  expires: boolean;
  sensitive: boolean;
  consentRequired: boolean;
  consentPurpose: string | null;
  consentTextVersion: string | null;
  /** A consent for this type is already on record. */
  consentGiven: boolean;
  allowedMediaTypes: string[];
  maxSizeBytes: number;
}

export interface DocumentSummary {
  id: string;
  title: string;
  typeKey: string;
  typeName: string;
  expiresOn: string | null;
  expiry: ExpiryState;
  /** Days until expiry; negative once expired. */
  daysLeft: number | null;
  uploadedAt: string;
  correctionRequested?: boolean;
}

export interface DocumentVersionInfo {
  id: string;
  versionNo: number;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  createdAt: string | Date;
  purged: boolean;
}

export interface UploadRequest {
  typeKey: string;
  /** Adds a version to this document instead of creating a new one. */
  documentId?: string | undefined;
  title: string;
  fileName: string;
  mediaType: string;
  sizeBytes: number;
  expiresOn?: string | null | undefined;
}

export interface UploadTicketInfo {
  intentId: string;
  url: string;
  headers: Record<string, string>;
}

/** What the upload control needs from the screen's server calls. */
export interface DocumentUploadAdapter {
  request(input: UploadRequest): Promise<UploadTicketInfo>;
  complete(intentId: string): Promise<unknown>;
  /** Records the consent shown to the person (only called when the type requires one). */
  recordConsent?(typeKey: string, text: string): Promise<unknown>;
}

/** What the viewer needs to show a document and its versions. */
export interface DocumentReadAdapter {
  versions(documentId: string): Promise<DocumentVersionInfo[]>;
  download(
    documentId: string,
    versionId?: string,
  ): Promise<{ url: string; fileName: string; mediaType?: string }>;
}
