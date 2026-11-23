import { demoSuggestions } from '@solarhr/db';
import { defineResource } from '@solarhr/core';
import { demoPermissions as p } from './permissions';

export const SUGGESTION_AUDIT = 'demo.suggestion';

/**
 * Suggestions are organisation-wide data for the people who hold the read permission. Creating one
 * is open to every signed-in person (see `createSuggestion`), so `create` and `delete` map to the
 * manage permission and are not used through the scope helper.
 */
export const suggestionsResource = defineResource({
  type: SUGGESTION_AUDIT,
  table: demoSuggestions,
  permissions: {
    read: p['demo.suggestion.read'],
    create: p['demo.suggestion.manage'],
    update: p['demo.suggestion.manage'],
    delete: p['demo.suggestion.manage'],
  },
  scope: {},
  orgWideRead: true,
});
