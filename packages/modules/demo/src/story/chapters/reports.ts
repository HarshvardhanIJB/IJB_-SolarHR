import { and, eq } from '@solarhr/db/orm';
import { documents, documentTypes } from '@solarhr/db';
import { simplePdf } from '@solarhr/module-joining';
import { completePersonUpload, PERSON_OWNER, requestPersonUpload } from '@solarhr/module-people';
import { addDays } from '../clock';
import type { StoryContext, Tally } from '../context';
import { realTimeStore } from './joiners';
import { HR, part, personByName, SEEDED_NAMES, type Chapter, type PersonRef } from './shared';

/*
 * Reports (WP-60): everything they list comes from the other chapters but one list, documents that
 * are about to expire, which nothing else files. Two invented people get a licence that runs out in
 * the coming weeks, and one more in the other company, so neither company's vault overview has
 * nothing coming up. A person who has one already is left alone.
 */

const TYPE = 'professional_licence';
/** The two above go to people of the second company; this one is for the first. */
const FIRST_COMPANY = { name: 'Isha Demo-Banerjee', days: 24, title: 'Certificate of practice' };
const LICENCES = [
  { days: 24, title: 'Electrical supervisor licence' },
  { days: 49, title: 'Wireman permit' },
];

async function holds(ctx: StoryContext, personId: string): Promise<boolean> {
  const [found] = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .innerJoin(documentTypes, eq(documentTypes.id, documents.documentTypeId))
    .where(
      and(
        eq(documents.orgId, ctx.orgId),
        eq(documents.ownerEntityType, PERSON_OWNER),
        eq(documents.ownerEntityId, personId),
        eq(documentTypes.key, TYPE),
      ),
    )
    .limit(1);
  return found !== undefined;
}

async function file(
  ctx: StoryContext,
  tally: Tally,
  person: PersonRef,
  days: number,
  title: string,
) {
  if (await holds(ctx, person.personId)) return;
  const store = realTimeStore();
  const bytes = Buffer.from(
    simplePdf(`Demo document: ${title}`, [
      `Demo document for ${person.name}.`,
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );
  const ticket = await ctx.as(HR, (s) =>
    requestPersonUpload(
      s,
      person.personId,
      {
        typeKey: TYPE,
        title,
        fileName: 'licence.pdf',
        mediaType: 'application/pdf',
        sizeBytes: bytes.length,
        expiresOn: addDays(ctx.clock.today, days),
      },
      { store },
    ),
  );
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`the storage refused the upload (${response.status})`);
  await ctx.as(HR, (s) => completePersonUpload(s, person.personId, ticket.intentId, { store }));
  tally.add('licences filed');
}

export const reportsChapter: Chapter = {
  key: 'reports',
  // A deliberate guess with the third licence, to be set from GitHub's printed count.
  statementBudget: 120,
  dependsOn: ['people'],
  order: ['licences filed'],
  async run(ctx, tally) {
    await part(tally, 'expiring licences', async () => {
      // The seed's own people, from the end of its list: none of them is a demo sign-in's maker.
      const names = [...SEEDED_NAMES].reverse();
      let filed = 0;
      for (const name of names) {
        if (filed >= LICENCES.length) break;
        const person = await personByName(ctx, name);
        if (!person) continue;
        const licence = LICENCES[filed]!;
        await file(ctx, tally, person, licence.days, licence.title);
        filed += 1;
      }
      const other = await personByName(ctx, FIRST_COMPANY.name);
      if (other) await file(ctx, tally, other, FIRST_COMPANY.days, FIRST_COMPANY.title);
    });
  },
};
