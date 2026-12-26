import { and, eq } from '@solarhr/db/orm';
import { onboardingItems, type FormKind } from '@solarhr/db';
import { addEvent, sessionToday, type CaseAccess } from '../context';
import { moveItem } from '../items';
import { formStatus } from '../form-state';
import { loadKit } from './definitions';
import { loadCaseKit, type FormStanding } from './load';

/*
 * A company form that stands for one of the four statutory declarations. When the kit has one that
 * applies to the joiner, that is the form they sign: the product's own layout is not asked for as
 * well, and the signature on the company's form completes the section.
 */

export interface StandingFor {
  code: string;
  /** Every box of the joiner's is signed (online or on the scan) and still covers the record. */
  signed: boolean;
  standing: FormStanding;
}

/** The company form in place of this declaration for this case, or null: the product's own is used. */
export async function kitFormFor(access: CaseAccess, kind: FormKind): Promise<StandingFor | null> {
  const kit = await loadKit(access.s.tx, access.s.actor.orgId, await sessionToday(access.s));
  if (!kit?.forms.some((f) => f.standsFor === kind)) return null;
  const loaded = await loadCaseKit(access, { kit });
  const standing = loaded?.standings.find((s) => s.form.standsFor === kind);
  if (!standing || standing.applies === 'not') return null;
  return {
    code: standing.form.code,
    signed:
      standing.slots.some((s) => s.slot.party === 'joiner') &&
      standing.slots
        .filter((s) => s.slot.party === 'joiner')
        .every((s) => s.state === 'signed' || s.state === 'paper'),
    standing,
  };
}

/** After the record changed: a section signed through a company form that no longer covers it goes back. */
export async function refreshKitSections(access: CaseAccess): Promise<void> {
  const kit = await loadKit(access.s.tx, access.s.actor.orgId, await sessionToday(access.s));
  for (const form of kit?.forms ?? []) {
    if (!form.standsFor) continue;
    const company = await kitFormFor(access, form.standsFor);
    if (!company || company.signed) continue;
    // Signed on the product's own form before the company had one: that signature still counts.
    if ((await formStatus(access, form.standsFor)).signedCurrent) continue;
    const [item] = await access.s.tx
      .select()
      .from(onboardingItems)
      .where(
        and(eq(onboardingItems.caseId, access.row.id), eq(onboardingItems.key, form.standsFor)),
      );
    if (item?.status !== 'submitted') continue;
    await moveItem(access, item, { action: 'save', detail: { reason: 'form_stale' } });
    await addEvent(access.s, {
      caseId: access.row.id,
      itemId: item.id,
      kind: 'form_stale',
      detail: { kind: form.standsFor },
    });
  }
}
