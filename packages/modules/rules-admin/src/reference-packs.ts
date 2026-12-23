import { and, eq } from '@solarhr/db/orm';
import { rulePacks } from '@solarhr/db';
import { systemActor, withScope, type ReferenceContext } from '@solarhr/core';
import type { PackDefinition } from '@solarhr/rules';
import { ruleRepository } from './repository';

/**
 * A module's own rule packs (policy shapes, no values) as reference data: each pack is added once
 * (`<module>:pack:<key>`) through the rules repository, so it is validated like any other. Values
 * never come from here: a real site's administrator enters the first version; the demo seed adds
 * its demo version after this.
 */
export async function packsReference(
  ctx: ReferenceContext,
  module: string,
  packs: readonly PackDefinition[],
): Promise<number> {
  let added = 0;
  for (const pack of packs) {
    await ctx.once(`${module}:pack:${pack.key}`, async () => {
      const [stored] = await ctx.db
        .select({ key: rulePacks.key })
        .from(rulePacks)
        .where(and(eq(rulePacks.orgId, ctx.orgId), eq(rulePacks.key, pack.key)));
      if (stored) return false;
      await withScope(ctx.db, systemActor(ctx.orgId), (s) => ruleRepository(s).savePack(pack));
      added += 1;
      return true;
    });
  }
  return added;
}
