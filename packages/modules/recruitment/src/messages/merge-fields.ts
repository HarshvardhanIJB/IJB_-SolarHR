/*
 * Merge fields for candidate messages (REC-10). A template may use only these; a message is
 * rendered from values the server looks up, never from text typed into the placeholder.
 * Pure: the browser imports it for the template editor.
 */

export const mergeFields = [
  'candidateName',
  'firstName',
  'openingTitle',
  'applicationNumber',
  'stageName',
  'senderName',
  'companyName',
  'applyLink',
  // WP-15: filled by the interview and assessment services from their own records.
  'interviewRound',
  'interviewDate',
  'interviewTime',
  'interviewMode',
  'interviewPlace',
  'portalLink',
  'assessmentTitle',
  'assessmentLink',
  'assessmentDeadline',
] as const;
export type MergeField = (typeof mergeFields)[number];

export type MergeValues = Partial<Record<MergeField, string>>;

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

export const MESSAGE_LIMITS = { subject: 200, email: 5000, sms: 480 } as const;

export const messageChannels = ['email', 'sms'] as const;
export type MessageChannel = (typeof messageChannels)[number];

export const messagePurposes = [
  'general',
  'status_update',
  'interview_invite',
  'rejection',
  'invite_to_apply',
  'assessment',
] as const;
export type MessagePurpose = (typeof messagePurposes)[number];

export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

/** Placeholders in the text that are not on the allow-list. */
export function unknownPlaceholders(...texts: (string | null | undefined)[]): string[] {
  const allowed = new Set<string>(mergeFields);
  return [...new Set(texts.flatMap((t) => (t ? placeholdersIn(t) : [])))].filter(
    (name) => !allowed.has(name),
  );
}

/** Fills the placeholders. A field without a value renders as an empty string. */
export function renderMerge(text: string, values: MergeValues): string {
  return text.replace(PLACEHOLDER, (_m, name: string) => {
    const value = (values as Record<string, string | undefined>)[name];
    return value ?? '';
  });
}

/** Fields the text uses that have no value (for a warning in the preview). */
export function missingFields(text: string, values: MergeValues): string[] {
  return placeholdersIn(text).filter(
    (name) => !(values as Record<string, string | undefined>)[name],
  );
}

export function firstNameOf(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? '';
}
