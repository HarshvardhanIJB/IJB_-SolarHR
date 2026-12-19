import { and, eq } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { z } from 'zod';
import {
  LOAN_STATUSES,
  changeInput,
  disburseLoan,
  getLoan,
  listLoans,
  loanInput,
  loanOfChange,
  loanPermissions as p,
  raisablePeople,
  requestChange,
  requestLoan,
} from '@solarhr/module-loans';
import { permissionProcedure, router } from '../trpc';

/*
 * Loans and salary advances (WP-38). Every procedure goes through the module's services, which
 * apply permission and scope again; this file checks the shape of the input. Amounts that travel in
 * and out are text paise. The employee's own screens use the same procedures: their role holds
 * `loans.loan.request` and `loans.loan.read` at self scope, so they only ever see their own loans.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const loansRouter = router({
  list: permissionProcedure(p['loans.loan.read'])
    .input(
      z.object({ personId: id.optional(), status: z.enum(LOAN_STATUSES).optional() }).optional(),
    )
    .query(({ ctx, input }) => ctx.scope((s) => listLoans(s, input ?? {}))),
  /** The signed-in person's own loans only, whatever else their role may read (the employee screen). */
  mine: permissionProcedure(p['loans.loan.request']).query(({ ctx }) =>
    ctx.scope(async (s) => {
      if (!s.actor.userId) return [];
      const [own] = await s.tx
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
      return own ? listLoans(s, { personId: own.id }) : [];
    }),
  ),
  get: permissionProcedure(p['loans.loan.read'])
    .input(z.object({ loanId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => getLoan(s, input.loanId))),
  /** Where the inbox lands for a change to a loan: the loan it belongs to. */
  locate: permissionProcedure(p['loans.loan.read'])
    .input(z.object({ changeId: id }))
    .query(({ ctx, input }) => ctx.scope((s) => loanOfChange(s, input.changeId))),
  request: permissionProcedure(p['loans.loan.request'])
    .input(z.object({ loan: loanInput.omit({ personId: true }) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestLoan(s, input.loan))),
  raise: permissionProcedure(p['loans.loan.raise'])
    .input(z.object({ loan: loanInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestLoan(s, input.loan))),
  people: permissionProcedure(p['loans.loan.raise']).query(({ ctx }) =>
    ctx.scope((s) => raisablePeople(s)),
  ),
  disburse: permissionProcedure(p['loans.loan.disburse'])
    .input(z.object({ loanId: id, reference: z.string().max(120), paidOn: date }))
    .mutation(({ ctx, input }) =>
      ctx.scope((s) =>
        disburseLoan(s, input.loanId, { reference: input.reference, paidOn: input.paidOn }),
      ),
    ),
  requestChange: permissionProcedure(p['loans.change.request'])
    .input(z.object({ loanId: id, change: changeInput }))
    .mutation(({ ctx, input }) => ctx.scope((s) => requestChange(s, input.loanId, input.change))),
});
