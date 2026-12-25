import { and, eq } from '@solarhr/db/orm';
import { people, taxDeclarations, taxRegimeReopens } from '@solarhr/db';
import {
  completeProofUpload,
  decideProof,
  getWindowSettings,
  proposeWindow,
  requestProofUpload,
  requestReopen,
  saveDraft,
  submitDeclaration,
  type DeclarationDataInput,
} from '@solarhr/module-tax-declarations';
import { addDays } from '../clock';
import type { StoryContext, Tally } from '../context';
import { timeline } from '../timeline';
import { HR, part, type Chapter } from './shared';

/*
 * The yearly tax declaration, through the module's own services: payroll sets this year's dates and
 * HR approves them; each demo sign-in with a person declares; some proofs are accepted, one is sent
 * back and others wait for payroll; and one reopening of a locked regime is left waiting. Before
 * pay, so the runs of this release use the declarations.
 *
 * Who does what: payroll (Vikram) proposes the dates and verifies; the HR administrator approves
 * the dates. The one request left waiting is that reopening, asked by Vikram: the second payroll
 * sign-in (Arjun) holds it. A second run adds nothing.
 */

const PAYROLL = 'payroll';

type Verdict = { outcome: 'accepted'; amount: string } | { outcome: 'rejected'; reason: string };

interface Plan {
  who: string;
  regime: 'new' | 'old';
  data: (rented: { from: string; to: string }) => DeclarationDataInput;
  /** Items a proof is added to, with payroll's decision (null: left waiting). */
  proofs: { item: string | 'rent'; verdict: Verdict | null }[];
}

const rupees = (value: number) => String(value * 100);
/**
 * Rent in Pune with an invented landlord's PAN, from the first month the story pays in this tax year:
 * rent for a month with no pay on record blocks the person's pay run.
 */
const PUNE_RENT = (monthly: number) => (rented: { from: string; to: string }) => [
  {
    from: rented.from,
    to: rented.to,
    city: 'pune',
    monthlyRent: rupees(monthly),
    landlordPan: 'ZZZPZ0002Z',
  },
];

const PLANS: Plan[] = [
  {
    who: 'employee',
    regime: 'old',
    data: (rented) => ({
      claims: { investments: rupees(1_50_000), health_self: rupees(22_000) },
      rent: PUNE_RENT(14_000)(rented).map((l) => ({
        ...l,
        landlordName: 'Demo Landlord Kulkarni',
      })),
    }),
    proofs: [
      { item: 'investments', verdict: { outcome: 'accepted', amount: rupees(1_20_000) } },
      {
        item: 'rent',
        verdict: { outcome: 'rejected', reason: 'Two months of receipts are missing.' },
      },
      { item: 'health_self', verdict: null },
    ],
  },
  {
    who: 'manager',
    regime: 'new',
    data: () => ({ claims: { nps_employer: rupees(60_000) } }),
    proofs: [{ item: 'nps_employer', verdict: null }],
  },
  {
    who: 'director',
    regime: 'old',
    data: () => ({
      claims: { investments: rupees(1_50_000), nps_additional: rupees(50_000) },
      homeLoanInterest: rupees(2_00_000),
    }),
    proofs: [{ item: 'self_occupied_interest', verdict: null }],
  },
  {
    who: HR,
    regime: 'old',
    data: () => ({ claims: { investments: rupees(90_000), donations: rupees(10_000) } }),
    proofs: [{ item: 'donations', verdict: { outcome: 'accepted', amount: rupees(10_000) } }],
  },
  {
    who: PAYROLL,
    regime: 'old',
    data: () => ({ claims: { investments: rupees(80_000) } }),
    // Their own: only the second payroll person can verify it.
    proofs: [{ item: 'investments', verdict: null }],
  },
  ...(['payrollexec', 'hrexec', 'itsupport', 'officeadmin'] as const).map((who, index): Plan => ({
    who,
    regime: 'new',
    data: () => ({ claims: { health_self: rupees(8_000 + 1_000 * index) } }),
    proofs: [],
  })),
  {
    who: 'interviewer',
    regime: 'old',
    data: (rented) => ({ claims: {}, rent: PUNE_RENT(11_000)(rented) }),
    proofs: [],
  },
];

/** A one-page PDF with nothing but its label: invented. */
const proofPdf = (label: string) =>
  Buffer.from(
    `%PDF-1.4\n% Invented demo proof: ${label}\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n`,
  );

async function addProof(ctx: StoryContext, who: string, taxYear: string, itemKey: string) {
  const bytes = proofPdf(itemKey);
  const ticket = await ctx.as(who, (s) =>
    requestProofUpload(s, {
      taxYear,
      itemKey,
      fileName: 'receipt.pdf',
      mediaType: 'application/pdf',
      sizeBytes: bytes.length,
    }),
  );
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`proof upload refused by the storage (${response.status})`);
  const done = await ctx.as(who, (s) =>
    completeProofUpload(s, { taxYear, itemKey, intentId: ticket.intentId }),
  );
  if (done.status !== 'completed') throw new Error(`proof rejected: ${done.code}`);
  return done.id;
}

async function personOf(ctx: StoryContext, key: string): Promise<string | null> {
  if (!(await ctx.hasUser(key))) return null;
  const [row] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, ctx.orgId), eq(people.userId, await ctx.userId(key))));
  return row?.id ?? null;
}

async function run(ctx: StoryContext, tally: Tally): Promise<void> {
  if (!(await ctx.hasUser(PAYROLL))) return;
  const settings = await ctx.as(PAYROLL, (s) => getWindowSettings(s));
  const year = settings.years[0];
  if (!year) {
    tally.note('the demo rule packs have no tax year for today, so nobody declares');
    return;
  }
  const taxYear = year.taxYear;
  const paidFrom = `${(await timeline(ctx)).start}-01`;
  const rented = { from: paidFrom > year.start ? paidFrom : year.start, to: year.end };
  const soon = (days: number) => {
    const later = addDays(ctx.today, days);
    return later > year.end ? year.end : later;
  };
  if (!year.active && !year.pending) {
    await part(tally, 'tax declaration dates', async () => {
      const { id } = await ctx.as(PAYROLL, (s) =>
        proposeWindow(s, {
          taxYear,
          declareOpens: year.start,
          declareCloses: soon(30),
          proofOpens: year.start,
          proofCloses: year.end,
          verifiedOnlyFrom: soon(62).slice(0, 7),
        }),
      );
      const request = await ctx.requestOf('tax.declaration_window', id);
      if (request) await ctx.approve(request.id, HR, new Date());
      tally.add('dates approved');
    });
  }

  for (const plan of PLANS) {
    const personId = await personOf(ctx, plan.who);
    if (!personId) continue;
    const [had] = await ctx.db
      .select({ id: taxDeclarations.id })
      .from(taxDeclarations)
      .where(and(eq(taxDeclarations.personId, personId), eq(taxDeclarations.taxYear, taxYear)));
    if (had) continue;
    await part(tally, `tax declaration of ${plan.who}`, async () => {
      const data = plan.data(rented);
      await ctx.as(plan.who, (s) => saveDraft(s, { taxYear, regime: plan.regime, data }));
      const { versionNo } = await ctx.as(plan.who, (s) => submitDeclaration(s, { taxYear }));
      tally.add('declarations');
      for (const proof of plan.proofs) {
        const rent = data.rent?.[0];
        const itemKey =
          proof.item === 'rent' && rent ? `rent:${rent.from}:${rent.to}:${rent.city}` : proof.item;
        const proofId = await addProof(ctx, plan.who, taxYear, itemKey);
        tally.add('proofs');
        const verdict = proof.verdict;
        if (!verdict) continue;
        await ctx.as(PAYROLL, (s) =>
          decideProof(s, {
            personId,
            taxYear,
            versionNo,
            itemKey,
            proofIds: [proofId],
            ...verdict,
          }),
        );
        tally.add('proofs decided');
      }
    });
  }

  const manager = await personOf(ctx, 'manager');
  if (manager && (await ctx.hasUser('payrollexec'))) {
    const [asked] = await ctx.db
      .select({ id: taxRegimeReopens.id })
      .from(taxRegimeReopens)
      .where(and(eq(taxRegimeReopens.personId, manager), eq(taxRegimeReopens.taxYear, taxYear)));
    if (!asked)
      await part(tally, 'a regime reopening', async () => {
        await ctx.as(PAYROLL, (s) =>
          requestReopen(s, {
            personId: manager,
            taxYear,
            reason: 'Chose the new regime by mistake; written request received.',
          }),
        );
        tally.add('reopening waiting');
      });
  }
}

export const taxChapter: Chapter = {
  key: 'tax',
  statementBudget: 820,
  dependsOn: ['people'],
  order: ['declarations', 'proofs', 'proofs decided'],
  run,
};
