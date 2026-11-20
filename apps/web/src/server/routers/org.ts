import { z } from 'zod';
import {
  bankAccountsResource,
  corePermissions as p,
  departmentsResource,
  legalEntitiesResource,
  locationsResource,
  maskSensitive,
} from '@solarhr/core';
import { asc } from '@solarhr/db/orm';
import { departments, legalEntityBankAccounts, legalEntities, locations } from '@solarhr/db';
import { permissionProcedure, router } from '../trpc';
import { chart, headcount } from './org-chart';
import { costCentres, designations, grades, orgImport, positions } from './org-structure';

const id = z.uuid();

export const org = router({
  grades,
  designations,
  costCentres,
  positions,
  chart,
  headcount,
  import: orgImport,
  entities: router({
    list: permissionProcedure(p['core.entity.read']).query(async ({ ctx }) => {
      const rows = await ctx.scope((s) =>
        s.list(legalEntitiesResource, { orderBy: [asc(legalEntities.code)] }),
      );
      return rows.map(({ panEnc: _enc, panBidx: _bidx, panLast4, ...entity }) => ({
        ...entity,
        panMasked: maskSensitive('pan', panLast4),
      }));
    }),
  }),

  bankAccounts: router({
    list: permissionProcedure(p['core.bank_account.read']).query(async ({ ctx }) => {
      const rows = await ctx.scope((s) =>
        s.list(bankAccountsResource, { orderBy: [asc(legalEntityBankAccounts.effectiveFrom)] }),
      );
      return rows.map(
        ({ accountNumberEnc: _enc, accountNumberBidx: _bidx, accountNumberLast4, ...account }) => ({
          ...account,
          accountNumberMasked: maskSensitive('bank_account', accountNumberLast4),
        }),
      );
    }),
    /** Full account number; needs sensitive.bank_account.reveal and is audited. */
    revealNumber: permissionProcedure(p['sensitive.bank_account.reveal'])
      .input(z.object({ id, reason: z.string().trim().min(3).max(200) }))
      .mutation(async ({ ctx, input }) => ({
        accountNumber: await ctx.scope((s) =>
          s.reveal(bankAccountsResource, input.id, 'accountNumberEnc', input.reason),
        ),
      })),
  }),

  locations: router({
    list: permissionProcedure(p['core.location.read']).query(({ ctx }) =>
      ctx.scope((s) => s.list(locationsResource, { orderBy: [asc(locations.code)] })),
    ),
  }),

  departments: router({
    list: permissionProcedure(p['core.department.read']).query(({ ctx }) =>
      ctx.scope((s) => s.list(departmentsResource, { orderBy: [asc(departments.name)] })),
    ),
    create: permissionProcedure(p['core.department.manage'])
      .input(
        z.object({
          code: z.string().trim().min(1).max(20),
          name: z.string().trim().min(1).max(120),
          parentId: id.nullable().optional(),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.scope((s) =>
          s.create(departmentsResource, {
            code: input.code,
            name: input.name,
            parentId: input.parentId ?? null,
          }),
        ),
      ),
    update: permissionProcedure(p['core.department.manage'])
      .input(
        z.object({
          id,
          name: z.string().trim().min(1).max(120).optional(),
          active: z.boolean().optional(),
        }),
      )
      .mutation(({ ctx, input }) => {
        const { id: departmentId, ...rest } = input;
        const patch = Object.fromEntries(
          Object.entries(rest).filter(([, value]) => value !== undefined),
        ) as { name?: string; active?: boolean };
        return ctx.scope((s) => s.update(departmentsResource, departmentId, patch));
      }),
  }),
});
