import { z } from 'zod';
import { and, eq } from '@solarhr/db/orm';
import { absencePayChoices, ABSENCE_PAY_CHOICES } from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import { convertAbsenceToLossOfPay } from '@solarhr/module-leave';
import { ABSENCE_AUDIT } from '../constants';
import { orgToday, requireUser, trustedSession } from '../context';
import { offboardingPermissions as p } from '../permissions';
import { monthOf } from '../pure/absence';
import { addDays, monthEnd } from '../pure/dates';
import { absenceEvent, absentDays, actOn } from './shared';

/*
 * How a person who has stopped coming is paid while their case is open: HR chooses, for each pay
 * month, to pay the days worked (every absent day is first recorded as loss of pay, which can be
 * reversed if they return and leave is granted) or to leave them out of the run (everything is paid
 * later: by a supplementary run on return or resignation, by the settlement on abandonment). The
 * pay run is blocked until one is chosen; neither forfeits anything.
 */

export const payChoiceInput = z.object({
  caseId: z.uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  choice: z.enum(ABSENCE_PAY_CHOICES),
  reason: z.string().trim().min(5).max(300),
});

export async function chooseAbsencePay(
  s: ScopedSession,
  raw: z.input<typeof payChoiceInput>,
): Promise<{ lossOfPayDays: number }> {
  const input = payChoiceInput.parse(raw);
  const userId = requireUser(s);
  const row = await actOn(s, input.caseId, p['offboarding.absence.decide']);
  if (row.stage !== 'open' && row.stage !== 'deciding')
    throw new ConflictError('errors.offboarding.absenceNotOpen');
  const month = `${input.month}-01`;
  const today = await orgToday(s.tx, s.actor.orgId);
  if (month > monthOf(today) || monthEnd(month) < row.absentFrom)
    throw new ValidationError('errors.offboarding.badPayMonth');
  // A month with no day worked has nothing to pay: the person is left out of it.
  if (input.choice === 'pay_worked' && row.lastAttendedOn < month)
    throw new ValidationError('errors.offboarding.noDayWorked');

  let recorded = 0;
  if (input.choice === 'pay_worked') {
    const yesterday = addDays(today, -1);
    const to = monthEnd(month) < yesterday ? monthEnd(month) : yesterday;
    const days = await absentDays(s, row.personId, row.absentFrom, to);
    // As the caller: recording loss of pay needs the right to record it, here as anywhere.
    for (const day of days) {
      if (day.state !== 'undecided') continue;
      await convertAbsenceToLossOfPay(s, {
        personId: row.personId,
        date: day.date,
        reason: 'Absent without notice: loss of pay, reversed if leave is granted.',
      });
      recorded += 1;
    }
  }
  await trustedSession(s)
    .tx.insert(absencePayChoices)
    .values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      month,
      choice: input.choice,
      reason: input.reason,
      chosenBy: userId,
    })
    .onConflictDoUpdate({
      target: [absencePayChoices.caseId, absencePayChoices.month],
      set: { choice: input.choice, reason: input.reason, chosenBy: userId },
    });
  await absenceEvent(s, row, `pay_${input.choice}`, {
    comment: `${input.month}: ${input.reason}`,
  });
  await s.audit({
    action: 'offboarding.absence.pay_chosen',
    entityType: ABSENCE_AUDIT,
    entityId: row.id,
    after: { month: input.month, choice: input.choice, lossOfPayDays: recorded },
    metadata: { reason: input.reason },
  });
  return { lossOfPayDays: recorded };
}

export async function payChoicesOf(s: ScopedSession, caseId: string) {
  return trustedSession(s)
    .tx.select()
    .from(absencePayChoices)
    .where(and(eq(absencePayChoices.orgId, s.actor.orgId), eq(absencePayChoices.caseId, caseId)));
}
