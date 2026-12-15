import { businessDate, createDelegation, isValidSensitive } from '@solarhr/core';
import { and, desc, eq, gte, inArray, isNull, lte } from '@solarhr/db/orm';
import {
  approvalDelegations,
  assetHoldings,
  attendanceLocations,
  assetReports,
  assets,
  assetTypes,
  allowanceExceptions,
  costCentres,
  departments,
  designations,
  documents,
  educationRecords,
  emergencyContacts,
  employments,
  familyMembers,
  grades,
  joiningAcknowledgements,
  joiningPolicies,
  joiningPolicyVersions,
  leaveAdjustments,
  leaveTypes,
  legalEntities,
  locations,
  nominees,
  people,
  personAddresses,
  personChangeRequests,
  personDetails,
  personIdentifiers,
  positionChangeRequests,
  positions,
  jobOpenings,
  positionVersions,
  priorExperiences,
  requisitions,
} from '@solarhr/db';
import {
  ASSET_OWNER_TYPE,
  completeAssetUpload,
  completeReportPhoto,
  createAsset,
  DOCUMENT_TYPES,
  issueHandover,
  REPORT_OWNER_TYPE,
  requestAssetUpload,
  requestReportPhoto,
  signHandover,
} from '@solarhr/module-assets';
import { ALLOWANCE_EXCEPTION, requestException } from '@solarhr/module-compensation';
import { saveBoundary } from '@solarhr/module-attendance';
import { ADJUSTMENT_ENTITY, requestAdjustment } from '@solarhr/module-leave';
import { proposeChange } from '@solarhr/module-org';
import { createOpening, createRequisition, submitRequisition } from '@solarhr/module-recruitment';
import {
  openAcknowledgement,
  requestAcknowledgement,
  signAcknowledgement,
  simplePdf,
} from '@solarhr/module-joining';
import {
  AADHAAR_CONSENT_TYPE,
  CHANGE_OWNER,
  completeChangeDocument,
  completePersonUpload,
  IDENTIFIER_CHANGE,
  PERSON_OWNER,
  proposeIdentifier,
  recordPersonConsent,
  requestChangeDocument,
  requestPersonUpload,
  saveListRow,
  saveNomination,
  setAddress,
  updateDetails,
} from '@solarhr/module-people';
import { addDays, addMonths, atStoryTime } from '../clock';
import { CAST } from '../cast';
import { isRefusal, type StoryContext, type Tally } from '../context';
import { receiptPng } from './expenses';
import { JOINER_NAMES, realTimeStore } from './joiners';
import { HR, HR_CHECKER, part, SEEDED_NAMES, type Chapter } from './shared';

/*
 * Profiles: what a visitor opens first on anyone's record, filled where it is empty. For the core
 * seed's people, the cast and the story's joiners (never anyone a visitor added): a current and a
 * permanent address, one family member, an emergency contact, education, earlier work (for those
 * who had a job before), PF, gratuity and insurance nominations, the Aadhaar consent and number (proposed
 * by HR, approved by a second HR person, sealed by the service) and an education certificate. A
 * value already there is never changed. Then the company policies each demo sign-in acknowledged
 * (one signed a few weeks ago, one still due), and a laptop and an email account issued to each
 * demo sign-in who holds nothing. A cast birthday moved since the first version is moved on a
 * person who still carries the first version's day.
 */

/** Everyone the story fills: the seed's people, the cast and the joiners, in a fixed order. */
function storyNames(): string[] {
  return [...SEEDED_NAMES, ...CAST.map((m) => m.name), ...JOINER_NAMES];
}

interface Person {
  personId: string;
  name: string;
  userId: string | null;
  joined: string;
  gender: string | null;
  dob: string | null;
  city: string;
  stateCode: string;
  n: number;
}

const PINCODES: Record<string, string[]> = {
  MH: ['411004', '411007', '411014', '411021', '411028', '411038', '411045', '411052'],
  GJ: ['380006', '380009', '380013', '380015', '380052', '380054', '380058', '380061'],
  RJ: ['342001', '342003', '342005', '342008', '342011', '342013', '342015', '342027'],
};
const HOMETOWNS = [
  { city: 'Nashik', stateCode: 'MH', pincode: '422005' },
  { city: 'Vadodara', stateCode: 'GJ', pincode: '390007' },
  { city: 'Jaipur', stateCode: 'RJ', pincode: '302015' },
  { city: 'Indore', stateCode: 'MP', pincode: '452010' },
  { city: 'Nagpur', stateCode: 'MH', pincode: '440010' },
  { city: 'Rajkot', stateCode: 'GJ', pincode: '360005' },
  { city: 'Kolhapur', stateCode: 'MH', pincode: '416003' },
  { city: 'Udaipur', stateCode: 'RJ', pincode: '313001' },
];
const STREETS = ['Example Road', 'Demo Lane', 'Sample Nagar', 'Example Park', 'Demo Chowk'];
const BUILDINGS = ['Demo Residency', 'Sample Heights', 'Example Enclave', 'Demo Greens'];
const QUALIFICATIONS = [
  { level: 'graduate', qualification: 'B.E. Electrical Engineering' },
  { level: 'graduate', qualification: 'B.Com' },
  { level: 'graduate', qualification: 'B.Tech Mechanical Engineering' },
  { level: 'post_graduate', qualification: 'MBA (Human Resources)' },
  { level: 'graduate', qualification: 'B.Sc. Physics' },
  { level: 'diploma', qualification: 'Diploma in Electrical Engineering' },
  { level: 'graduate', qualification: 'B.E. Civil Engineering' },
  { level: 'post_graduate', qualification: 'M.Com' },
] as const;
const EMPLOYERS = [
  'Sample Power Systems Pvt Ltd (invented)',
  'Example Infra Projects Ltd (invented)',
  'Demo Engineering Services (invented)',
  'Sample Renewables Pvt Ltd (invented)',
];
const MEN = ['Ravi', 'Sanjay', 'Mahesh', 'Anil', 'Dinesh', 'Prakash', 'Vijay', 'Ashok'];
const WOMEN = ['Sunita', 'Meena', 'Asha', 'Rekha', 'Shobha', 'Kalpana', 'Usha', 'Geeta'];

const pick = <T>(list: readonly T[], n: number): T => list[n % list.length]!;
const surnameOf = (name: string) => name.split(' ').slice(1).join(' ') || name;
const yearOf = (iso: string) => Number(iso.slice(0, 4));
const pad = (value: number) => String(value).padStart(2, '0');
const isoDay = (year: number, month: number, day: number) => `${year}-${pad(month)}-${pad(day)}`;

/** An Aadhaar-shaped number in the story's own block (9999 0000 5nn + the Verhoeff digit). */
function inventedAadhaar(n: number): string | null {
  const base = `999900005${String(n).padStart(2, '0')}`.slice(0, 11);
  for (let digit = 0; digit <= 9; digit += 1)
    if (isValidSensitive('aadhaar', `${base}${digit}`)) return `${base}${digit}`;
  return null;
}

/** The people the story fills, with where they work today (for their city) and their number. */
async function storyPeople(ctx: StoryContext): Promise<Person[]> {
  const names = storyNames();
  const rows = await ctx.db
    .select({
      personId: people.id,
      name: people.fullName,
      userId: people.userId,
      joined: employments.startDate,
      gender: personDetails.gender,
      dob: personDetails.dateOfBirth,
      city: locations.city,
      stateCode: locations.stateCode,
    })
    .from(people)
    .innerJoin(employments, and(eq(employments.personId, people.id), isNull(employments.endDate)))
    .innerJoin(
      positionVersions,
      and(
        eq(positionVersions.positionId, employments.positionId),
        isNull(positionVersions.effectiveTo),
      ),
    )
    .leftJoin(locations, eq(locations.id, positionVersions.locationId))
    .leftJoin(personDetails, eq(personDetails.personId, people.id))
    .where(and(eq(people.orgId, ctx.orgId), inArray(people.fullName, names)));
  return rows
    .filter((r) => r.joined <= ctx.today)
    .map((r) => ({
      ...r,
      city: r.city ?? 'Pune',
      stateCode: r.stateCode ?? 'MH',
      n: names.indexOf(r.name) + 1,
    }))
    .sort((a, b) => a.n - b.n);
}

/** HR prepares; on HR's own record the second HR person does (nobody edits their own file here). */
async function makerFor(ctx: StoryContext, person: Person): Promise<string> {
  return person.userId && person.userId === (await ctx.userId(HR)) ? HR_CHECKER : HR;
}

/** Which list sections of a person already hold an active row. */
async function listsHeld(ctx: StoryContext, personId: string) {
  const { db } = ctx;
  const family = await db.$count(
    familyMembers,
    and(eq(familyMembers.personId, personId), eq(familyMembers.active, true)),
  );
  const emergency = await db.$count(
    emergencyContacts,
    and(eq(emergencyContacts.personId, personId), eq(emergencyContacts.active, true)),
  );
  const education = await db.$count(
    educationRecords,
    and(eq(educationRecords.personId, personId), eq(educationRecords.active, true)),
  );
  const experience = await db.$count(
    priorExperiences,
    and(eq(priorExperiences.personId, personId), eq(priorExperiences.active, true)),
  );
  return {
    family: family > 0,
    emergency: emergency > 0,
    education: education > 0,
    experience: experience > 0,
  };
}

async function fillProfile(ctx: StoryContext, tally: Tally, person: Person) {
  const { personId, n } = person;
  const maker = await makerFor(ctx, person);
  const surname = surnameOf(person.name);
  const born = person.dob ? yearOf(person.dob) : 1990;
  const male = person.gender === 'male';
  // Married people name their spouse; younger people a parent.
  const family =
    born < 1993
      ? {
          relation: 'Spouse',
          fullName: `${male ? pick(WOMEN, n) : pick(MEN, n)} ${surname}`,
          dateOfBirth: isoDay(born + 2, (n % 12) + 1, (n % 27) + 1),
          isDependent: true,
          occupation: male ? 'Teacher' : 'Engineer',
        }
      : {
          relation: n % 2 === 0 ? 'Mother' : 'Father',
          fullName: `${n % 2 === 0 ? pick(WOMEN, n + 3) : pick(MEN, n + 3)} ${surname}`,
          dateOfBirth: isoDay(born - 27, ((n + 5) % 12) + 1, ((n + 9) % 27) + 1),
          isDependent: true,
          occupation: n % 2 === 0 ? 'Homemaker' : 'Retired',
        };
  let filled = 0;
  const held = await listsHeld(ctx, personId);

  const addresses = await ctx.db
    .select({ kind: personAddresses.kind })
    .from(personAddresses)
    .where(and(eq(personAddresses.personId, personId), isNull(personAddresses.effectiveTo)));
  const kinds = new Set(addresses.map((a) => a.kind));
  if (!kinds.has('current')) {
    await ctx.as(maker, (s) =>
      setAddress(s, personId, {
        kind: 'current',
        line1: `${(n % 40) + 2}, ${pick(BUILDINGS, n)}, ${pick(STREETS, n + 1)}`,
        city: person.city,
        stateCode: person.stateCode,
        pincode: pick(PINCODES[person.stateCode] ?? PINCODES['MH']!, n),
        effectiveFrom: person.joined,
      }),
    );
    filled += 1;
  }
  if (!kinds.has('permanent')) {
    const home = pick(HOMETOWNS, n);
    await ctx.as(maker, (s) =>
      setAddress(s, personId, {
        kind: 'permanent',
        line1: `${(n % 60) + 11}, ${pick(STREETS, n + 2)}, near ${pick(BUILDINGS, n + 3)}`,
        city: home.city,
        stateCode: home.stateCode,
        pincode: home.pincode,
        effectiveFrom: person.joined,
      }),
    );
    filled += 1;
  }
  if (!held.family) {
    await ctx.as(maker, (s) => saveListRow(s, personId, 'family', family));
    filled += 1;
  }
  if (!held.emergency) {
    await ctx.as(maker, (s) =>
      saveListRow(s, personId, 'emergency', {
        fullName: family.fullName,
        relation: family.relation,
        phone: `+9190000${50000 + n}`,
        priority: 1,
      }),
    );
    filled += 1;
  }
  if (!held.education) {
    const q = pick(QUALIFICATIONS, n);
    await ctx.as(maker, (s) =>
      saveListRow(s, personId, 'education', {
        level: q.level,
        qualification: q.qualification,
        institution: 'Example Institute of Technology (invented)',
        boardOrUniversity: 'Demo State University (invented)',
        yearOfPassing: born + (q.level === 'post_graduate' ? 24 : q.level === 'diploma' ? 20 : 22),
        result: 'First class',
      }),
    );
    filled += 1;
  }
  // Earlier work: only for someone who joined at least three years after finishing studies.
  const firstJob = `${born + 23}-07-01`;
  const lastDay = addDays(person.joined, -16);
  if (lastDay > addDays(firstJob, 365 * 2) && !held.experience) {
    await ctx.as(maker, (s) =>
      saveListRow(s, personId, 'experience', {
        employer: pick(EMPLOYERS, n),
        designation: pick(['Engineer', 'Executive', 'Associate', 'Officer'], n),
        fromDate: firstJob,
        toDate: lastDay,
        reasonForLeaving: 'Better role',
      }),
    );
    filled += 1;
  }
  const nominated = new Set(
    (
      await ctx.db
        .select({ type: nominees.nominationType })
        .from(nominees)
        .where(and(eq(nominees.personId, personId), isNull(nominees.effectiveTo)))
    ).map((r) => r.type),
  );
  for (const nominationType of ['pf', 'gratuity', 'insurance'] as const) {
    if (nominated.has(nominationType)) continue;
    await ctx.as(maker, (s) =>
      saveNomination(s, personId, {
        nominationType,
        effectiveFrom: person.joined,
        nominees: [
          {
            fullName: family.fullName,
            relation: family.relation,
            dateOfBirth: family.dateOfBirth,
            shareBp: 10_000,
          },
        ],
      }),
    );
    filled += 1;
  }
  if (filled > 0) tally.add('profile sections filled', filled);
}

/** The Aadhaar consent and number: proposed by HR, approved by a second HR person, sealed. */
async function fillAadhaar(ctx: StoryContext, tally: Tally, person: Person) {
  const [held] = await ctx.db
    .select({ id: personIdentifiers.id })
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.personId, person.personId),
        eq(personIdentifiers.kind, 'aadhaar'),
        inArray(personIdentifiers.status, ['pending', 'active']),
      ),
    );
  if (held) return;
  const value = inventedAadhaar(person.n);
  if (!value) return;
  const maker = await makerFor(ctx, person);
  await ctx.as(maker, (s) =>
    recordPersonConsent(s, person.personId, {
      typeKey: AADHAAR_CONSENT_TYPE,
      text: 'I agree that the company keeps my Aadhaar number for my employment records.',
    }),
  );
  const proposal = await ctx.as(maker, (s) =>
    proposeIdentifier(s, person.personId, {
      kind: 'aadhaar',
      value,
      effectiveFrom: person.joined,
    }),
  );
  await ctx.approveAll(IDENTIFIER_CHANGE, proposal.id, [HR_CHECKER, HR, 'admin'], ctx.clock.now);
  tally.add('Aadhaar numbers recorded');
}

/** Sends a file to the storage's signed address, as a browser would. */
async function put(ticket: { url: string; headers: Record<string, string> }, bytes: Buffer) {
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`the storage refused the upload (${response.status})`);
}

/** One document on file: an education certificate (an invented one-page PDF). */
async function fillDocument(ctx: StoryContext, tally: Tally, person: Person) {
  const [doc] = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, ctx.orgId),
        eq(documents.ownerEntityType, PERSON_OWNER),
        eq(documents.ownerEntityId, person.personId),
      ),
    )
    .limit(1);
  if (doc) return;
  const maker = await makerFor(ctx, person);
  const store = realTimeStore();
  const bytes = Buffer.from(
    simplePdf('Demo document: education certificate', [
      `Demo document for ${person.name}.`,
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );
  const ticket = await ctx.as(maker, (s) =>
    requestPersonUpload(
      s,
      person.personId,
      {
        typeKey: 'education_certificate',
        title: 'Degree certificate',
        fileName: 'degree-certificate.pdf',
        mediaType: 'application/pdf',
        sizeBytes: bytes.length,
      },
      { store },
    ),
  );
  await put(ticket, bytes);
  await ctx.as(maker, (s) => completePersonUpload(s, person.personId, ticket.intentId, { store }));
  tally.add('documents filed');
}

/** A cast birthday the first version gave is moved to the spread-out one (any other stays). */
async function moveBirthdays(ctx: StoryContext, tally: Tally, list: Person[]) {
  for (const member of CAST) {
    if (!member.dobWas) continue;
    const person = list.find((p) => p.name === member.name);
    if (!person || person.dob !== member.dobWas) continue;
    await ctx.as(HR, (s) => updateDetails(s, person.personId, { dateOfBirth: member.dob }));
    tally.add('birthdays moved');
  }
}

// ------------------------------------------------------------------------------------ policies

/** The demo sign-ins with a person record (the former employee left: policies are for staff). */
const SIGN_INS = [
  'hradmin',
  'hrexec',
  'payroll',
  'payrollexec',
  'manager',
  'employee',
  'director',
  'interviewer',
  'itsupport',
  'officeadmin',
];

const SIGNED_POLICY = 'code_of_conduct';
const DUE_POLICY = 'it_use_policy';

async function versionOf(ctx: StoryContext, key: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: joiningPolicyVersions.id })
    .from(joiningPolicyVersions)
    .innerJoin(joiningPolicies, eq(joiningPolicies.id, joiningPolicyVersions.policyId))
    .where(
      and(
        eq(joiningPolicies.orgId, ctx.orgId),
        eq(joiningPolicies.key, key),
        lte(joiningPolicyVersions.effectiveFrom, ctx.today),
      ),
    )
    .orderBy(desc(joiningPolicyVersions.effectiveFrom), desc(joiningPolicyVersions.versionNo))
    .limit(1);
  return row?.id ?? null;
}

async function personOfLogin(ctx: StoryContext, key: string): Promise<string | null> {
  if (!(await ctx.hasUser(key))) return null;
  const userId = await ctx.userId(key);
  const [row] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .innerJoin(employments, and(eq(employments.personId, people.id), isNull(employments.endDate)))
    .where(and(eq(people.orgId, ctx.orgId), eq(people.userId, userId)));
  return row?.id ?? null;
}

/** Each demo sign-in signed the code of conduct a few weeks ago; the IT policy is still due. */
async function policies(ctx: StoryContext, tally: Tally) {
  const signedVersion = await versionOf(ctx, SIGNED_POLICY);
  const dueVersion = await versionOf(ctx, DUE_POLICY);
  if (!signedVersion || !dueVersion) {
    tally.skip('policies: the library has no code of conduct or IT use policy in force');
    return;
  }
  const store = realTimeStore();
  for (const [i, key] of SIGN_INS.entries()) {
    const personId = await personOfLogin(ctx, key);
    if (!personId) continue;
    const asked = await ctx.db
      .select({ versionId: joiningAcknowledgements.policyVersionId })
      .from(joiningAcknowledgements)
      .where(eq(joiningAcknowledgements.personId, personId));
    const versions = new Set(asked.map((a) => a.versionId));
    // Both asked a month ago: the code of conduct due a week later, the IT policy in twelve days.
    const askedOn = addDays(ctx.today, -30);
    const asks: { versionId: string; due: string }[] = [
      { versionId: signedVersion, due: addDays(askedOn, 7) },
      { versionId: dueVersion, due: addDays(ctx.today, 12) },
    ];
    for (const { versionId, due } of asks) {
      if (versions.has(versionId)) continue;
      await atStoryTime(ctx.clock.at(askedOn, '10:30'), () =>
        ctx.as(HR, (s) =>
          requestAcknowledgement(s, {
            policyVersionId: versionId,
            personIds: [personId],
            dueDate: due,
          }),
        ),
      );
      tally.add('policies asked');
    }
    // Read from the database first: a second run asks nothing of the services.
    const [ack] = await ctx.db
      .select({ id: joiningAcknowledgements.id, status: joiningAcknowledgements.status })
      .from(joiningAcknowledgements)
      .where(
        and(
          eq(joiningAcknowledgements.personId, personId),
          eq(joiningAcknowledgements.policyVersionId, signedVersion),
        ),
      );
    if (!ack || ack.status === 'signed') continue;
    await part(tally, `the code of conduct signed by ${key}`, async () => {
      const [person] = await ctx.db
        .select({ name: people.fullName })
        .from(people)
        .where(eq(people.id, personId));
      await atStoryTime(ctx.clock.at(addDays(askedOn, 2 + (i % 4)), '11:15'), () =>
        ctx.as(key, async (s) => {
          await openAcknowledgement(s, ack.id, { store });
          await signAcknowledgement(
            s,
            {
              ackId: ack.id,
              signature: { method: 'typed', typedName: person!.name, consentAccepted: true },
            },
            { store },
          );
        }),
      );
      tally.add('policies signed');
    });
  }
}

// ------------------------------------------------------------------------------- things issued

/** The demo sign-ins who held nothing yet get a laptop and an email account from IT support. */
const ISSUE_TO = [
  'hradmin',
  'hrexec',
  'payroll',
  'payrollexec',
  'manager',
  'director',
  'officeadmin',
];

async function issued(ctx: StoryContext, tally: Tally) {
  if (!(await ctx.hasUser('itsupport'))) return;
  const types = await ctx.db
    .select({ id: assetTypes.id, code: assetTypes.code })
    .from(assetTypes)
    .where(and(eq(assetTypes.orgId, ctx.orgId), inArray(assetTypes.code, ['LAPTOP', 'EMAIL'])));
  const laptop = types.find((t) => t.code === 'LAPTOP')?.id;
  const email = types.find((t) => t.code === 'EMAIL')?.id;
  if (!laptop || !email) {
    tally.skip('things issued: no laptop or email account type in the catalogue');
    return;
  }
  const store = realTimeStore();
  for (const [i, key] of ISSUE_TO.entries()) {
    const personId = await personOfLogin(ctx, key);
    if (!personId) continue;
    const [holding] = await ctx.db
      .select({ id: assetHoldings.id })
      .from(assetHoldings)
      .where(eq(assetHoldings.personId, personId))
      .limit(1);
    if (holding) continue;
    await part(tally, `the laptop for ${key}`, async () => {
      const tag = `DHE-LT-${String(101 + i)}`;
      const issuedOn = addDays(ctx.today, -(45 + i * 6));
      let [asset] = await ctx.db
        .select({ id: assets.id, status: assets.status })
        .from(assets)
        .where(and(eq(assets.orgId, ctx.orgId), eq(assets.tag, tag)));
      if (!asset) {
        const bought = await atStoryTime(ctx.clock.at(addDays(issuedOn, -10), '12:00'), () =>
          ctx.as('itsupport', (s) =>
            createAsset(s, {
              typeId: laptop,
              tag,
              serialNo: `DEMO-LT-5${String(101 + i)}`,
              name: 'Demo Notebook 14',
              purchaseDate: addDays(issuedOn, -10),
              purchaseValuePaise: '6000000',
              warrantyEnd: addDays(issuedOn, 3 * 365),
            }),
          ),
        );
        asset = { id: bought.id, status: 'in_stock' };
        tally.add('laptops bought');
      }
      if (asset.status !== 'in_stock') {
        tally.skip(`the laptop for ${key}: ${tag} is no longer in stock`);
        return;
      }
      const assetId = asset.id;
      const made = await atStoryTime(ctx.clock.at(issuedOn, '10:00'), () =>
        ctx.as('itsupport', (s) =>
          issueHandover(
            s,
            {
              personId,
              issuedOn,
              note: 'Laptop and email account for daily work.',
              items: [
                { typeId: laptop, assetId, condition: 'new' as const },
                { typeId: email, accessLevel: 'Standard' },
              ],
            },
            { store },
          ),
        ),
      );
      tally.add('handovers issued');
      if (made.acknowledgement !== 'requested') return;
      const [holder] = await ctx.db
        .select({ name: people.fullName })
        .from(people)
        .where(eq(people.id, personId));
      const signature = { handoverId: made.id, method: 'typed' as const, typedName: holder!.name };
      await atStoryTime(ctx.clock.at(issuedOn, '15:00'), () =>
        ctx.as(key, (s) => signHandover(s, signature, { store })),
      );
    });
  }
}

/** A purchase record on each item of the story's register, and a photo with the damaged phone. */
async function assetPapers(ctx: StoryContext, tally: Tally) {
  if (!(await ctx.hasUser('itsupport'))) return;
  const store = realTimeStore();
  const items = await ctx.db
    .select({ id: assets.id, tag: assets.tag, name: assets.name })
    .from(assets)
    .where(eq(assets.orgId, ctx.orgId));
  const papers = await ctx.db
    .select({ owner: documents.ownerEntityId, type: documents.ownerEntityType })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, ctx.orgId),
        inArray(documents.ownerEntityType, [ASSET_OWNER_TYPE, REPORT_OWNER_TYPE]),
      ),
    );
  const filed = new Set(papers.map((p) => p.owner));
  // The seed's stock and the story's laptops (a visitor's items are theirs).
  for (const item of items.filter((i) => i.tag.startsWith('DHE-') && !filed.has(i.id))) {
    const bytes = Buffer.from(
      simplePdf(`Demo document: purchase record ${item.tag}`, [
        `Purchase record of ${item.name} (${item.tag}).`,
        'Invented for the SolarHR demo.',
      ]),
    );
    const upload = {
      typeKey: DOCUMENT_TYPES.purchase,
      title: 'Purchase record',
      fileName: 'purchase-record.pdf',
      mediaType: 'application/pdf',
      sizeBytes: bytes.length,
    };
    const ticket = await ctx.as('itsupport', (s) =>
      requestAssetUpload(s, item.id, upload, { store }),
    );
    await put(ticket, bytes);
    await ctx.as('itsupport', (s) => completeAssetUpload(s, item.id, ticket.intentId, { store }));
    tally.add('asset papers filed');
  }
  const kiran = await personOfLogin(ctx, 'itsupport');
  if (!kiran) return;
  const [report] = await ctx.db
    .select({ id: assetReports.id })
    .from(assetReports)
    .where(eq(assetReports.personId, kiran));
  if (!report || filed.has(report.id)) return;
  const photo = receiptPng(7);
  const ticket = await ctx.as('itsupport', (s) =>
    requestReportPhoto(
      s,
      report.id,
      { fileName: 'cracked-screen.png', mediaType: 'image/png', sizeBytes: photo.length },
      { store },
    ),
  );
  await put(ticket, photo);
  await ctx.as('itsupport', (s) => completeReportPhoto(s, report.id, ticket.intentId, { store }));
  tally.add('asset papers filed');
}

/** The employee's address change waiting for HR carries its proof (a rent agreement page). */
async function changeProof(ctx: StoryContext, tally: Tally) {
  const sameer = await personOfLogin(ctx, 'employee');
  if (!sameer) return;
  const [change] = await ctx.db
    .select({ id: personChangeRequests.id })
    .from(personChangeRequests)
    .where(
      and(
        eq(personChangeRequests.personId, sameer),
        eq(personChangeRequests.section, 'address'),
        eq(personChangeRequests.status, 'pending'),
      ),
    );
  if (!change) return;
  const [proof] = await ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, ctx.orgId),
        eq(documents.ownerEntityType, CHANGE_OWNER),
        eq(documents.ownerEntityId, change.id),
      ),
    );
  if (proof) return;
  const store = realTimeStore();
  const bytes = Buffer.from(
    simplePdf('Demo document: rent agreement (first page)', [
      'Rent agreement for the new flat, first page.',
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );
  const upload = {
    title: 'Rent agreement',
    fileName: 'rent-agreement.pdf',
    mediaType: 'application/pdf',
    sizeBytes: bytes.length,
  };
  const ticket = await ctx.as('employee', (s) =>
    requestChangeDocument(s, change.id, upload, { store }),
  );
  await put(ticket, bytes);
  await ctx.as('employee', (s) => completeChangeDocument(s, change.id, ticket.intentId, { store }));
  tally.add('proofs attached');
}

/**
 * The director's coming site visits: their approvals go to the HR administrator for a week, from
 * twelve days on (made again on a release after it ended).
 */
async function delegation(ctx: StoryContext, tally: Tally) {
  if (!(await ctx.hasUser('director')) || !(await ctx.hasUser(HR))) return;
  const director = await ctx.userId('director');
  const delegateId = await ctx.userId(HR);
  const [ahead] = await ctx.db
    .select({ id: approvalDelegations.id })
    .from(approvalDelegations)
    .where(
      and(
        eq(approvalDelegations.orgId, ctx.orgId),
        eq(approvalDelegations.delegatorId, director),
        gte(approvalDelegations.endsOn, ctx.today),
        isNull(approvalDelegations.revokedAt),
      ),
    );
  if (ahead) return;
  const plan = {
    delegateId,
    startsOn: addDays(ctx.today, 12),
    endsOn: addDays(ctx.today, 18),
    reason: 'Site visits in Rajasthan with the project lenders.',
  };
  await ctx.as('director', (s) => createDelegation(s, plan));
  tally.add('delegations made');
}

/**
 * The attendance boundary of each office, set by HR from the circle kept on its location record
 * (the check already used that circle; now the attendance settings show it). A site drawn as a
 * polygon keeps its own shape and is left alone.
 */
async function boundaries(ctx: StoryContext, tally: Tally) {
  const rows = await ctx.db
    .select({ id: locations.id, geofence: locations.geofence })
    .from(locations)
    .where(eq(locations.orgId, ctx.orgId));
  for (const row of rows) {
    const fence = row.geofence as { type?: string; lat?: number; lng?: number; radiusM?: number };
    if (fence?.type !== 'circle' || fence.lat === undefined || fence.lng === undefined) continue;
    if (!fence.radiusM) continue;
    const [set] = await ctx.db
      .select({ id: attendanceLocations.id })
      .from(attendanceLocations)
      .where(eq(attendanceLocations.locationId, row.id));
    if (set) continue;
    const boundary = {
      locationId: row.id,
      centreLat: fence.lat,
      centreLng: fence.lng,
      radiusM: fence.radiusM,
    };
    await ctx.as(HR, (s) => saveBoundary(s, boundary));
    tally.add('boundaries set');
  }
}

/** A day of earned leave given back to the design engineer who worked a commissioning weekend. */
const ADJUSTED = 'Divya Demo-Pillai';
const ADJUSTMENT_REASON = 'A day back for the commissioning weekend at the Nashik rooftop.';

async function leaveAdjustment(ctx: StoryContext, tally: Tally, list: Person[]) {
  const person = list.find((p) => p.name === ADJUSTED);
  if (!person) return;
  const [done] = await ctx.db
    .select({ id: leaveAdjustments.id })
    .from(leaveAdjustments)
    .where(
      and(
        eq(leaveAdjustments.personId, person.personId),
        eq(leaveAdjustments.reason, ADJUSTMENT_REASON),
      ),
    );
  if (done) return;
  const [earned] = await ctx.db
    .select({ id: leaveTypes.id })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, ctx.orgId), eq(leaveTypes.code, 'EL')));
  if (!earned) return;
  const asked = addDays(ctx.today, -6);
  const at = ctx.clock.at(asked, '15:00');
  const row = await atStoryTime(at, () =>
    ctx.as(HR, (s) =>
      requestAdjustment(
        s,
        {
          personId: person.personId,
          leaveTypeId: earned.id,
          milliDays: 1000,
          reason: ADJUSTMENT_REASON,
        },
        { now: at },
      ),
    ),
  );
  await ctx.approveAll(ADJUSTMENT_ENTITY, row.id, [HR_CHECKER, 'director'], at);
  tally.add('leave adjustments approved');
}

// ------------------------------------------------------------------------------- pay exception

/** Who has the one approved allowance above the grade's entitlement (a site posting). */
const EXCEPTION_FOR = 'Aditya Demo-Kumar';

/** A site allowance above entitlement from next month for a year: asked by HR, approved by two. */
async function payException(ctx: StoryContext, tally: Tally, list: Person[]) {
  const person = list.find((p) => p.name === EXCEPTION_FOR);
  if (!person) return;
  const [employment] = await ctx.db
    .select({ id: employments.id })
    .from(employments)
    .where(and(eq(employments.personId, person.personId), isNull(employments.endDate)));
  if (!employment) return;
  const [had] = await ctx.db
    .select({ id: allowanceExceptions.id })
    .from(allowanceExceptions)
    .where(eq(allowanceExceptions.employmentId, employment.id));
  if (had) return;
  const fromDate = `${addMonths(ctx.clock.month, 1)}-01`;
  const made = await ctx.as(HR, (s) =>
    requestException(s, employment.id, {
      allowanceKey: 'site',
      amount: '450000',
      reason: 'Posted at the Jodhpur site for the whole of the commissioning phase.',
      fromDate,
      toDate: addDays(`${addMonths(ctx.clock.month, 13)}-01`, -1),
    }),
  );
  await ctx.approveAll(ALLOWANCE_EXCEPTION, made.id, [HR_CHECKER, 'director'], ctx.clock.now);
  tally.add('pay exceptions approved');
}

// -------------------------------------------------------------------------------- organisation

const SEAT_CHANGE = 'org.position_change';
/** A trainee seat made and then frozen (hiring of trainees paused), found by its reason. */
const FROZEN_SEAT = 'Growth plan GP-90: graduate engineer trainee';
/** A second CAD seat proposed by the engineering manager, waiting for HR. */
const PROPOSED_SEAT = 'Growth plan GP-91: second CAD engineer for the rooftop pipeline';

/** An engineering seat in the Pune company under the engineering manager's seat. */
async function engineeringSeat(ctx: StoryContext, title: string, grade: string) {
  const { db, orgId } = ctx;
  const [department] = await db
    .select({ id: departments.id })
    .from(departments)
    .where(and(eq(departments.orgId, orgId), eq(departments.code, 'ENG')));
  const [designation] = await db
    .select({ id: designations.id })
    .from(designations)
    .where(and(eq(designations.orgId, orgId), eq(designations.code, 'ENG')));
  const [band] = await db
    .select({ id: grades.id })
    .from(grades)
    .where(and(eq(grades.orgId, orgId), eq(grades.code, grade)));
  const [entity] = await db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.code, 'DHE')));
  const [place] = await db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.code, 'PUN-HO')));
  const [centre] = await db
    .select({ id: costCentres.id })
    .from(costCentres)
    .where(and(eq(costCentres.orgId, orgId), eq(costCentres.code, 'CC-200')));
  const [manager] = await db
    .select({ id: positions.id })
    .from(positions)
    .where(and(eq(positions.orgId, orgId), eq(positions.code, 'POS-0004')));
  if (!department || !band || !manager) return null;
  return {
    title,
    designationId: designation?.id ?? null,
    departmentId: department.id,
    gradeId: band.id,
    legalEntityId: entity?.id ?? null,
    locationId: place?.id ?? null,
    costCentreId: centre?.id ?? null,
    reportsToPositionId: manager.id,
    isDepartmentHead: false,
  };
}

async function changeByReason(ctx: StoryContext, reason: string) {
  const [row] = await ctx.db
    .select({
      id: positionChangeRequests.id,
      status: positionChangeRequests.status,
      positionId: positionChangeRequests.positionId,
    })
    .from(positionChangeRequests)
    .where(
      and(eq(positionChangeRequests.orgId, ctx.orgId), eq(positionChangeRequests.reason, reason)),
    );
  return row ?? null;
}

/**
 * A new site engineer seat, approved; its requisition, raised by the HR executive and approved by
 * the head of engineering, waits for HR.
 */
const REQUISITION_SEAT = 'Growth plan GP-92: site engineer for rooftop installations';

async function requisitionWaiting(ctx: StoryContext, tally: Tally) {
  if (!(await ctx.hasUser('manager')) || !(await ctx.hasUser('hrexec'))) return;
  if (!(await changeByReason(ctx, REQUISITION_SEAT))) {
    const values = await engineeringSeat(ctx, 'Site Engineer (Rooftop)', 'L7');
    if (!values) return;
    const opened = addDays(ctx.today, -10);
    const proposal = await ctx.as(HR, (s) =>
      proposeChange(s, { kind: 'create', effectiveFrom: opened, reason: REQUISITION_SEAT, values }),
    );
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, ctx.clock.at(opened, '16:00'));
    tally.add('seats added');
  }
  const seat = await changeByReason(ctx, REQUISITION_SEAT);
  if (seat?.status !== 'approved' || !seat.positionId) return;
  const [raised] = await ctx.db
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(
      and(eq(requisitions.orgId, ctx.orgId), eq(requisitions.justification, REQUISITION_SEAT)),
    );
  if (raised) return;
  const manager = await ctx.userId('manager');
  const positionId = seat.positionId;
  const made = await ctx.as('hrexec', (s) =>
    createRequisition(s, {
      positionId,
      reason: 'new_seat',
      budgetMinPaise: '42000000',
      budgetMaxPaise: '54000000',
      targetJoinDate: addDays(ctx.today, 75),
      justification: REQUISITION_SEAT,
      hiringManagerUserId: manager,
    }),
  );
  await ctx.as('hrexec', (s) => submitRequisition(s, made.id));
  // The head of engineering approves their step; the request then waits for HR.
  const request = await ctx.requestOf('recruitment.requisition', made.id);
  if (request?.status === 'pending') {
    try {
      await ctx.approve(request.id, 'manager', ctx.clock.now);
    } catch (error) {
      if (!isRefusal(error)) throw error;
    }
  }
  tally.add('requisitions waiting');
}

/** A second site engineer seat whose requisition is approved and whose opening is being written. */
const DRAFT_SEAT = 'Growth plan GP-93: site engineer for ground-mount plants';

async function openingInDraft(ctx: StoryContext, tally: Tally) {
  if (!(await ctx.hasUser('manager')) || !(await ctx.hasUser('hrexec'))) return;
  if (!(await changeByReason(ctx, DRAFT_SEAT))) {
    const values = await engineeringSeat(ctx, 'Site Engineer (Ground-mount)', 'L7');
    if (!values) return;
    const opened = addDays(ctx.today, -20);
    const proposal = await ctx.as(HR, (s) =>
      proposeChange(s, { kind: 'create', effectiveFrom: opened, reason: DRAFT_SEAT, values }),
    );
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, ctx.clock.at(opened, '16:00'));
    tally.add('seats added');
  }
  const seat = await changeByReason(ctx, DRAFT_SEAT);
  if (seat?.status !== 'approved' || !seat.positionId) return;
  let [raised] = await ctx.db
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(and(eq(requisitions.orgId, ctx.orgId), eq(requisitions.justification, DRAFT_SEAT)));
  if (!raised) {
    const manager = await ctx.userId('manager');
    const positionId = seat.positionId;
    raised = await ctx.as('hrexec', (s) =>
      createRequisition(s, {
        positionId,
        reason: 'new_seat',
        budgetMinPaise: '42000000',
        budgetMaxPaise: '54000000',
        targetJoinDate: addDays(ctx.today, 90),
        justification: DRAFT_SEAT,
        hiringManagerUserId: manager,
      }),
    );
    const requisitionId = raised.id;
    await ctx.as('hrexec', (s) => submitRequisition(s, requisitionId));
    await ctx.approveAll(
      'recruitment.requisition',
      requisitionId,
      ['manager', HR, 'director'],
      ctx.clock.now,
    );
    tally.add('requisitions approved');
  }
  const requisitionId = raised.id;
  const [opening] = await ctx.db
    .select({ id: jobOpenings.id })
    .from(jobOpenings)
    .where(and(eq(jobOpenings.orgId, ctx.orgId), eq(jobOpenings.requisitionId, requisitionId)));
  if (opening) return;
  // Written by HR, not published yet: the opening is still being prepared.
  await ctx.as(HR, (s) => createOpening(s, { requisitionId, jd: { source: 'none' } }));
  tally.add('openings in draft');
}

/** A frozen seat and a seat proposal waiting for its approval, through the structure changes. */
async function organisation(ctx: StoryContext, tally: Tally) {
  const made = await changeByReason(ctx, FROZEN_SEAT);
  if (!made) {
    const values = await engineeringSeat(ctx, 'Graduate Engineer Trainee', 'L7');
    if (!values) return;
    const opened = addDays(ctx.today, -75);
    const proposal = await ctx.as(HR, (s) =>
      proposeChange(s, { kind: 'create', effectiveFrom: opened, reason: FROZEN_SEAT, values }),
    );
    await ctx.approve(proposal.approvalRequestId, HR_CHECKER, ctx.clock.at(opened, '16:00'));
    tally.add('seats added');
  }
  const seat = await changeByReason(ctx, FROZEN_SEAT);
  const freezeReason = 'Hiring of trainees paused until the next financial year.';
  const frozen = await changeByReason(ctx, freezeReason);
  if (seat?.status === 'approved' && seat.positionId && !frozen) {
    const frozenOn = addDays(ctx.today, -20);
    const freeze = {
      kind: 'freeze' as const,
      positionId: seat.positionId,
      effectiveFrom: frozenOn,
      reason: freezeReason,
    };
    const proposal = await ctx.as(HR, (s) => proposeChange(s, freeze));
    const decided = ctx.clock.at(frozenOn, '16:00');
    await ctx.approveAll(SEAT_CHANGE, proposal.request.id, [HR_CHECKER, 'director'], decided);
    tally.add('seats frozen');
  }
  if (!(await changeByReason(ctx, PROPOSED_SEAT))) {
    const values = await engineeringSeat(ctx, 'CAD Engineer', 'L7');
    if (!values) return;
    const from = `${addMonths(ctx.clock.month, 1)}-01`;
    await ctx.as('manager', (s) =>
      proposeChange(s, { kind: 'create', effectiveFrom: from, reason: PROPOSED_SEAT, values }),
    );
    tally.add('seats proposed');
  }
}

export const profilesChapter: Chapter = {
  key: 'profiles',
  dependsOn: ['people'],
  order: ['profile sections filled', 'Aadhaar numbers recorded', 'documents filed'],
  async run(ctx, tally) {
    const work = async () => {
      const list = await storyPeople(ctx);
      await moveBirthdays(ctx, tally, list);
      for (const person of list) {
        await part(tally, `the profile of ${person.name}`, async () => {
          await fillProfile(ctx, tally, person);
          await fillAadhaar(ctx, tally, person);
          await fillDocument(ctx, tally, person);
        });
      }
      await policies(ctx, tally);
      await issued(ctx, tally);
      await part(tally, 'the papers of the asset register', () => assetPapers(ctx, tally));
      await part(tally, 'the proof of the address change', () => changeProof(ctx, tally));
      await part(tally, 'the pay exception', () => payException(ctx, tally, list));
      await part(tally, 'the office boundaries', () => boundaries(ctx, tally));
      await part(tally, 'the leave adjustment', () => leaveAdjustment(ctx, tally, list));
      await part(tally, "the director's delegation", () => delegation(ctx, tally));
      await part(tally, 'the frozen and proposed seats', () => organisation(ctx, tally));
      await part(tally, 'the requisition waiting for HR', () => requisitionWaiting(ctx, tally));
      await part(tally, 'the opening in draft', () => openingInDraft(ctx, tally));
    };
    // Shifted only when the story's today is not the real one (tests that move the clock on).
    if (ctx.today === businessDate(ctx.clock.timeZone)) await work();
    else await atStoryTime(ctx.clock.at(ctx.today, '12:00'), work);
  },
};
