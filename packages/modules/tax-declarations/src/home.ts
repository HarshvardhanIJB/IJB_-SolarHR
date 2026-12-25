import { hasPermission, type ScopedSession } from '@solarhr/core';
import { ownPerson, today } from './context';
import { inForceOf, itemViews, versionsOf, yearStateOf } from './declarations';
import { verificationQueue } from './verify';
import { yearsAround } from './windows';

/*
 * What the home page shows of tax, asked in a request of its own: an open window, proofs sent back,
 * and for payroll how many people's proofs wait. No amounts.
 */

export interface TaxHome {
  declare: { taxYear: string; closes: string; submitted: boolean } | null;
  /** Items of the person's declaration whose proof was rejected. */
  rejected: { taxYear: string; count: number } | null;
  /** People with proofs waiting for payroll. */
  toVerify: number | null;
}

export async function taxHome(s: ScopedSession): Promise<TaxHome> {
  const out: TaxHome = { declare: null, rejected: null, toVerify: null };
  if (hasPermission(s.actor, 'tax.declaration.own')) {
    const me = await ownPerson(s).catch(() => null);
    if (me) {
      const on = await today(s);
      for (const year of await yearsAround(s, on)) {
        const state = await yearStateOf(s, me.personId, year, on);
        const rows = (await versionsOf(s, [me.personId], year.label)).get(me.personId) ?? [];
        if (state.declarationOpen && state.declarationCloses)
          out.declare = {
            taxYear: year.label,
            closes: state.declarationCloses,
            submitted: rows.some((r) => r.status === 'submitted'),
          };
        if (rows.length === 0) continue;
        const inForce = await inForceOf(s, me.personId, year, rows);
        const rejected = inForce
          ? (await itemViews(s, me.personId, year.label, inForce.data)).filter(
              (i) => i.status === 'rejected',
            ).length
          : 0;
        if (rejected > 0) out.rejected = { taxYear: year.label, count: rejected };
      }
    }
  }
  if (hasPermission(s.actor, 'tax.declaration.verify')) {
    const waiting = (await verificationQueue(s)).rows.length;
    out.toVerify = waiting > 0 ? waiting : null;
  }
  return out;
}
