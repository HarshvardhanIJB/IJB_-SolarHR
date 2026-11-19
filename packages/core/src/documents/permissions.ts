import { documents, documentTypes } from '@solarhr/db';
import { definePermissions } from '../access/permissions';
import { defineResource } from '../access/scope';

export const documentPermissions = definePermissions({
  'documents.document.read': 'View documents in scope (types that are not sensitive)',
  'documents.document.upload': 'Upload documents and new versions in scope',
  'documents.document.delete': 'Delete documents in scope',
  'documents.sensitive.read': 'View and download sensitive documents such as identity documents',
  'documents.type.manage': 'Define document types',
  'documents.consent.record': 'Record consent on behalf of another person',
  'documents.correction.manage': 'Resolve correction requests on personal documents',
  'documents.retention.purge': 'Confirm the purge of documents past their retention period',
  'documents.expiry.alert': 'Receive document expiry and retention alerts',
});

const p = documentPermissions;

/** Scope columns come from the owner record: legal entity, department and the person. */
export const documentsResource = defineResource({
  type: 'documents.document',
  table: documents,
  permissions: {
    read: p['documents.document.read'],
    create: p['documents.document.upload'],
    update: p['documents.document.upload'],
    delete: p['documents.document.delete'],
  },
  scope: {
    entity: documents.legalEntityId,
    department: documents.departmentId,
    subject: documents.subjectUserId,
  },
});

export const documentTypesResource = defineResource({
  type: 'documents.document_type',
  table: documentTypes,
  permissions: {
    read: p['documents.document.read'],
    create: p['documents.type.manage'],
    update: p['documents.type.manage'],
    delete: p['documents.type.manage'],
  },
  scope: {},
  orgWideRead: true,
});
