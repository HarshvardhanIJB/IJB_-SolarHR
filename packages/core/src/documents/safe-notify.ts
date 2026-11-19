import { ScopedSession } from '../access/scope';
import { getFieldCipher } from '../crypto/sensitive';
import { findSensitiveValue, SensitiveContentError } from '../notifications/guard';
import { notify, type NotifyInput, type NotifyResult } from '../notifications/service';

/*
 * The notification guard refuses anything that looks like an Aadhaar, PAN, bank number, OTP or
 * salary figure. Values our jobs and services put into notifications that people supply (a
 * document title, a signer's capacity, a document type name) can legitimately contain a long
 * number, and a refused notification must never fail the action it announces. So those values are
 * checked first and replaced by a neutral wording when they look sensitive, and if the finished
 * text is still refused (a combination of harmless parts) the notification is sent again with
 * the neutral wording for all of them. Ids, dates, letter numbers and signing references are not
 * user text and never contain such patterns; references are generated to be digit-free.
 */

/** What a person-supplied variable shows when its value cannot be shown. */
export const NEUTRAL_WORDING: Record<string, string> = {
  documentTitle: 'a document',
  roleLabel: 'signer',
  typeName: 'Document',
};

export function safeText(value: string, fallback: string): string {
  return findSensitiveValue(value) ? fallback : value;
}

function neutralise(vars: NotifyInput['vars'], all: boolean): NotifyInput['vars'] {
  const out = { ...vars };
  for (const [name, fallback] of Object.entries(NEUTRAL_WORDING)) {
    const value = out[name];
    if (typeof value === 'string' && (all || findSensitiveValue(value))) out[name] = fallback;
  }
  return out;
}

/** `notify` that cannot fail the caller because of what a person typed into a title or label. */
export async function notifySafely(s: ScopedSession, input: NotifyInput): Promise<NotifyResult> {
  try {
    // A savepoint: a refusal part-way leaves no half-written notification behind.
    return await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        ...input,
        vars: neutralise(input.vars, false),
      }),
    );
  } catch (error) {
    if (!(error instanceof SensitiveContentError)) throw error;
    return notify(s, { ...input, vars: neutralise(input.vars, true) });
  }
}
