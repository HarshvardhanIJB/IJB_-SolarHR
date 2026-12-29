import { businessDate, loadActor, sendBackRequest } from '@solarhr/core';
import { salaryBandFor } from '@solarhr/module-compensation';
import { storeDocument } from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { simplePdf } from '@solarhr/module-joining';
import { and, eq, like } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  approvalRequests,
  candidateNotes,
  candidateReferences,
  candidates,
  interviewScorecards,
  interviews,
  jobOpenings,
  locations,
  offers,
  offerVersions,
  positions,
  requisitions,
  users,
} from '@solarhr/db';
import {
  addNote,
  addReference,
  APPLICATION_CONSENT,
  createOpening,
  createRequisition,
  enterApplication,
  getRequisition,
  listCosts,
  listJdTemplates,
  listRejectionReasons,
  moveApplication,
  proposeDecision,
  publishOpening,
  recordCost,
  recordReferenceOutcome,
  RESUME_OWNER_TYPE,
  createTrackingLink,
  scheduleInterview,
  submitApplication,
  submitRequisition,
  submitScorecard,
  updateCandidateProfile,
  updateOpening,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import {
  acceptOffer,
  confirmTypedFigures,
  loadDraft,
  loadWording,
  runLetterSweep,
  saveProposal,
  saveWording,
  sendOffer,
  submitProposal,
} from '@solarhr/module-offers';
import { getMyCase, saveMySection, submitMyItem } from '@solarhr/module-onboarding';
import { addDays, weekday } from '../clock';
import { DEMO_DOMAIN, type StoryContext, type Tally } from '../context';
import { realTimeStore } from './joiners';
import { HR, HR_CHECKER, part, personByName, type Chapter } from './shared';

/*
 * Hiring: candidates at every stage of the published Quality Engineer opening and of a second opening
 * the story raises (a Design Engineer, through a requisition approved by the department head and HR);
 * an interview in the coming week and one completed with both scorecards; a hire decision approved and
 * an offer waiting for approval; the seeded candidate login's offer sent and accepted, which opens the
 * onboarding case, where they have filled in the first step and sent it: it waits for HR.
 *
 * Sending an offer needs its letter drawn (a PDF, by Chromium). The release step runs where there is no
 * browser: there the letter is left for the worker, and the next release sends and accepts the offer.
 * DEMO_STORY_RENDER=true lets the story draw letters itself (local runs, the tests).
 */

const QUALITY_SLUG = 'quality-engineer-ahmedabad-demo';
const DESIGN_REF = 'Design engineer for the growing rooftop pipeline (demo story)';

interface Applicant {
  name: string;
  phone: string;
  stage: 'new' | 'screening' | 'interview' | 'on_hold' | 'rejected' | 'withdrawn';
  experience: number;
  location: string;
  /** Referred by this colleague (an employee referral). */
  referrer?: string;
}

const QUALITY_APPLICANTS: Applicant[] = [
  {
    name: 'Arvind Demo-Rawat',
    phone: '9000030001',
    stage: 'new',
    experience: 3,
    location: 'Vadodara',
  },
  {
    name: 'Bhavna Demo-Soni',
    phone: '9000030002',
    stage: 'screening',
    experience: 4,
    location: 'Ahmedabad',
  },
  {
    name: 'Chetan Demo-Ghosh',
    phone: '9000030003',
    stage: 'interview',
    experience: 5,
    location: 'Surat',
  },
  {
    name: 'Deepa Demo-Nanda',
    phone: '9000030004',
    stage: 'on_hold',
    experience: 2,
    location: 'Rajkot',
  },
  {
    name: 'Eknath Demo-Pande',
    phone: '9000030005',
    stage: 'rejected',
    experience: 1,
    location: 'Nagpur',
  },
  {
    name: 'Farida Demo-Khan',
    phone: '9000030006',
    stage: 'withdrawn',
    experience: 6,
    location: 'Ahmedabad',
  },
];

const DESIGN_APPLICANTS: Applicant[] = [
  {
    name: 'Gaurav Demo-Bhatt',
    phone: '9000030011',
    stage: 'interview',
    experience: 4,
    location: 'Pune',
  },
  {
    name: 'Irfan Demo-Khan',
    phone: '9000030013',
    stage: 'screening',
    experience: 3,
    location: 'Pune',
    referrer: 'Divya Demo-Pillai',
  },
  {
    name: 'Hema Demo-Iyengar',
    phone: '9000030012',
    // In the interview stage, so the engineering team's "In interview" view has someone.
    stage: 'interview',
    experience: 2,
    location: 'Mumbai',
  },
];

const ratings = (rating: number, note: string) =>
  Object.fromEntries(
    ['technical_depth', 'problem_solving', 'communication', 'safety_quality', 'ownership'].map(
      (k) => [k, { rating, note }],
    ),
  );

/** A working day at least `days` ahead. */
function workingDayAhead(from: string, days: number): string {
  let d = addDays(from, days);
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
  return d;
}

async function openingBySlug(ctx: StoryContext, slug: string) {
  const [row] = await ctx.db
    .select({ id: jobOpenings.id, status: jobOpenings.status })
    .from(jobOpenings)
    .where(and(eq(jobOpenings.orgId, ctx.orgId), eq(jobOpenings.slug, slug)));
  return row;
}

async function applicationOf(ctx: StoryContext, openingId: string, fullName: string) {
  const [row] = await ctx.db
    .select({ id: applications.id, status: applications.status })
    .from(applications)
    .where(
      and(
        eq(applications.orgId, ctx.orgId),
        eq(applications.openingId, openingId),
        eq(applications.fullName, fullName),
      ),
    );
  return row;
}

/** The second opening: a requisition for the vacant design seat, approved, and an opening published. */
async function designOpening(ctx: StoryContext, tally: Tally): Promise<string | null> {
  const [existing] = await ctx.db
    .select({ id: requisitions.id })
    .from(requisitions)
    .where(and(eq(requisitions.orgId, ctx.orgId), eq(requisitions.justification, DESIGN_REF)));
  let requisitionId = existing?.id;
  if (!requisitionId) {
    const [seat] = await ctx.db
      .select({ id: positions.id })
      .from(positions)
      .where(and(eq(positions.orgId, ctx.orgId), eq(positions.code, 'POS-0006')));
    if (!seat) {
      tally.skip('the design opening: seat POS-0006 is not there');
      return null;
    }
    const manager = await ctx.userId('manager');
    const made = await ctx.as('hrexec', (s) =>
      createRequisition(s, {
        positionId: seat.id,
        reason: 'replacement',
        budgetMinPaise: '60000000',
        budgetMaxPaise: '78000000',
        targetJoinDate: addDays(ctx.today, 60),
        justification: DESIGN_REF,
        hiringManagerUserId: manager,
      }),
    );
    await ctx.as('hrexec', (s) => submitRequisition(s, made.id));
    requisitionId = made.id;
    tally.add('requisitions raised');
  }
  const view = await ctx.as(HR, (s) => getRequisition(s, requisitionId!));
  if (view.state === 'submitted' && view.approvalRequestId)
    await ctx.approveAll(
      'recruitment.requisition',
      requisitionId,
      ['manager', HR, 'director'],
      ctx.clock.now,
    );
  const [opening] = await ctx.db
    .select({ id: jobOpenings.id, status: jobOpenings.status })
    .from(jobOpenings)
    .where(and(eq(jobOpenings.orgId, ctx.orgId), eq(jobOpenings.requisitionId, requisitionId)));
  let openingId = opening?.id;
  if (!openingId) {
    // The job description starts from the seeded "Design Engineer" template of the JD library.
    const templates = await ctx.as(HR, (s) => listJdTemplates(s));
    const templateVersionId = templates.find((t) => t.name === 'Design Engineer')?.latest?.id;
    const made = await ctx.as(HR, (s) =>
      createOpening(s, {
        requisitionId: requisitionId!,
        jd: templateVersionId ? { source: 'template', templateVersionId } : { source: 'none' },
      }),
    );
    openingId = made.id;
  }
  if (opening?.status !== 'published') {
    const [pune] = await ctx.db
      .select({ id: locations.id, name: locations.name })
      .from(locations)
      .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, 'PUN-HO')));
    await ctx.as(HR, (s) =>
      updateOpening(s, openingId!, {
        publicTitle: 'Design Engineer (Solar PV)',
        summary:
          'Prepare layouts and single-line diagrams for rooftop and ground-mount plants with the Pune design team.',
        locationId: pune?.id ?? null,
        locationLabel: pune?.name ?? 'Pune Head Office',
        employmentType: 'full_time',
        experienceMinYears: 2,
        experienceMaxYears: 5,
        keyRequirements: ['Degree in Electrical engineering', 'Two or more years of PV design'],
        closesOn: addDays(ctx.today, 90),
        showPay: false,
      }),
    );
    await ctx.as(HR, (s) => publishOpening(s, openingId!));
    // Links are added while an opening is open: this is the first one an owner opens.
    await ctx.as(HR, (s) =>
      createTrackingLink(s, {
        openingId: openingId!,
        sourceTypeKey: 'job_board',
        label: 'Job board listing',
      }),
    );
    tally.add('openings published');
  }
  return openingId;
}

/** The resume HR received and filed with the application: invented. */
async function resumeOf(ctx: StoryContext, name: string): Promise<string> {
  const bytes = Buffer.from(
    simplePdf(`Demo resume: ${name}`, [
      `Resume of ${name}.`,
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );
  return ctx.as(HR, async (s) => {
    const { document } = await storeDocument(
      s,
      {
        source: 'upload',
        typeKey: 'resume',
        ownerEntityType: RESUME_OWNER_TYPE,
        ownerEntityId: s.actor.userId!,
        title: 'Resume',
        fileName: 'resume.pdf',
        mediaType: 'application/pdf',
        bytes,
      },
      { store: realTimeStore() },
    );
    return document.id;
  });
}

async function enter(ctx: StoryContext, tally: Tally, openingId: string, person: Applicant) {
  if (await applicationOf(ctx, openingId, person.name)) {
    tally.add('candidates kept');
    return;
  }
  const referrer = person.referrer ? await personByName(ctx, person.referrer) : null;
  const referrerPersonId = referrer?.personId ?? null;
  const resumeDocumentId = await resumeOf(ctx, person.name);
  const application = await ctx.as(HR, (s) =>
    enterApplication(s, {
      openingId,
      resumeDocumentId,
      fullName: person.name,
      phone: person.phone,
      email: `${person.name.split(' ')[0]!.toLowerCase()}.candidate@example.test`,
      totalExperienceYears: person.experience,
      currentLocation: person.location,
      noticePeriodDays: 30,
      solarExperience: person.experience > 2,
      solarExperienceYears: person.experience > 2 ? person.experience - 1 : null,
      experienceSummary: 'Invented summary for the demo.',
      ...(referrerPersonId
        ? { sourceKey: 'referral' as const, referrerPersonId }
        : {
            sourceKey: person.experience % 2 === 0 ? ('job_board' as const) : ('walk_in' as const),
          }),
      consentMethod: 'verbal',
      consentConfirmed: true,
    }),
  );
  tally.add('candidates added');
  if (person.stage === 'new') return;
  const steps: Applicant['stage'][] =
    person.stage === 'rejected' || person.stage === 'withdrawn' || person.stage === 'on_hold'
      ? ['screening', person.stage]
      : person.stage === 'interview'
        ? ['screening', 'interview']
        : [person.stage];
  const reason = (await ctx.as(HR, (s) => listRejectionReasons(s)))[0];
  for (const toKind of steps) {
    await ctx.as(HR, (s) =>
      moveApplication(s, {
        applicationId: application.id,
        toKind,
        ...(toKind === 'rejected' && reason
          ? { reasonId: reason.id, note: 'Not enough hands-on inspection experience yet.' }
          : {}),
        ...(toKind === 'withdrawn' ? { note: 'Took another offer closer to home.' } : {}),
      }),
    );
  }
}

async function schedule(
  ctx: StoryContext,
  applicationId: string,
  input: { date: string; time: string; roundName: string; panel: string[] },
) {
  const [have] = await ctx.db
    .select({ id: interviews.id })
    .from(interviews)
    .where(eq(interviews.applicationId, applicationId));
  if (have) return have.id;
  const panel: { userId: string; isLead: boolean }[] = [];
  for (const [i, key] of input.panel.entries())
    panel.push({ userId: await ctx.userId(key), isLead: i === 0 });
  const result = await ctx.as(HR, (s) =>
    scheduleInterview(s, {
      applicationId,
      roundName: input.roundName,
      date: input.date,
      time: input.time,
      durationMinutes: 45,
      mode: 'video',
      videoLink: 'https://meet.example.test/demo-interview',
      panel,
    }),
  );
  if (!result.done) throw new Error('the interview clashed with another one');
  return result.id;
}

/** The seeded candidate login applies to the Quality opening with a resume of their own. */
async function candidateApplies(ctx: StoryContext, openingId: string): Promise<string | null> {
  const [user] = await ctx.db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, ctx.orgId), eq(users.email, `candidate@${DEMO_DOMAIN}`)));
  if (!user) return null;
  const found = await applicationOf(ctx, openingId, user.name);
  if (found) return found.id;
  const candidate = await loadActor(ctx.db, { orgId: ctx.orgId, userId: user.id });
  const resume = await import('@solarhr/core').then(({ withScope }) =>
    withScope(ctx.db, candidate, async (s) => {
      const { document } = await storeDocument(s, {
        // an invented candidate's own resume: named explicitly, because a file stored with no source is the system's.
        source: 'upload',
        typeKey: 'resume',
        ownerEntityType: RESUME_OWNER_TYPE,
        ownerEntityId: user.id,
        subjectUserId: user.id,
        title: 'Resume',
        fileName: 'resume.pdf',
        mediaType: 'application/pdf',
        bytes: Buffer.concat([
          Buffer.from('%PDF-1.4\n% invented resume for the demo\n'),
          Buffer.alloc(64, 32),
        ]),
      });
      return document.id;
    }),
  );
  const applied = await submitApplication(ctx.db, candidate, {
    slug: QUALITY_SLUG,
    fullName: user.name,
    email: `candidate@${DEMO_DOMAIN}`,
    totalExperienceYears: 4,
    currentLocation: 'Ahmedabad',
    noticePeriodDays: 30,
    solarExperience: true,
    solarExperienceYears: 3,
    experienceSummary: 'Quality inspections on rooftop and ground-mount plants. Invented summary.',
    resumeDocumentId: resume,
    consentAccepted: true,
    consentVersion: APPLICATION_CONSENT.version,
  } as SubmitApplicationInput);
  return applied.id;
}

/** A completed final round with both scorecards, a hire decision approved by HR. */
/** Who prepares and who checks: HR executive and HR admin in Pune (DHE), HR admin and the second HR person elsewhere. */
interface Team {
  maker: string;
  checker: string;
}
const PUNE: Team = { maker: 'hrexec', checker: HR };
const AHMEDABAD: Team = { maker: HR, checker: HR_CHECKER };

async function interviewedAndDecided(
  ctx: StoryContext,
  tally: Tally,
  applicationId: string,
  candidate: string,
  team: Team,
) {
  const interviewId = await schedule(ctx, applicationId, {
    date: workingDayAhead(ctx.today, 1),
    time: '10:00',
    roundName: 'Final interview',
    panel: ['manager', 'interviewer'],
  });
  for (const [key, score, note] of [
    ['manager', 4, 'Clear on string sizing and earthing; asked good questions about the site.'],
    ['interviewer', 4, 'Walked through a real layout and its trade-offs calmly.'],
  ] as const) {
    const [mine] = await ctx.db
      .select({ status: interviewScorecards.status })
      .from(interviewScorecards)
      .where(
        and(
          eq(interviewScorecards.interviewId, interviewId),
          eq(interviewScorecards.interviewerUserId, await ctx.userId(key)),
        ),
      );
    if (mine?.status === 'submitted') continue;
    await part(tally, `the scorecard of ${key} for ${candidate}`, async () => {
      await ctx.as(key, (s) =>
        submitScorecard(s, {
          interviewId,
          ratings: ratings(score, note),
          recommendation: 'hire',
          summary: `${note} Recommend hire.`,
        }),
      );
      tally.add('scorecards submitted');
    });
  }
  const [row] = await ctx.db
    .select({ status: applications.status })
    .from(applications)
    .where(eq(applications.id, applicationId));
  if (row?.status === 'offer') return;
  await part(tally, `the hire decision for ${candidate}`, async () => {
    const decision = await ctx.as(team.maker, (s) =>
      proposeDecision(s, {
        applicationId,
        decision: 'hire',
        rationale: 'Both interviewers recommend hire; strong on design basics and site sense.',
      }),
    );
    const requestId = (decision as { requestId?: string | null }).requestId;
    if (requestId) await ctx.approve(requestId, team.checker, ctx.clock.now);
    tally.add('hire decisions approved');
  });
}

/** The details HR has confirmed on a candidate's record, and a note, each written once. */
async function detailsAndNote(
  ctx: StoryContext,
  applicationId: string,
  details: Parameters<typeof updateCandidateProfile>[2],
  body: string,
) {
  const [row] = await ctx.db
    .select({ candidateId: candidates.id, confirmed: candidates.profileUpdatedAt })
    .from(applicationPipeline)
    .innerJoin(candidates, eq(candidates.id, applicationPipeline.candidateId))
    .where(eq(applicationPipeline.applicationId, applicationId));
  if (!row) return;
  const { candidateId } = row;
  if (!row.confirmed) await ctx.as(HR, (s) => updateCandidateProfile(s, candidateId, details));
  const [note] = await ctx.db
    .select({ id: candidateNotes.id })
    .from(candidateNotes)
    .where(eq(candidateNotes.candidateId, candidateId));
  if (!note) await ctx.as(HR, (s) => addNote(s, { candidateId, applicationId, body }));
}

/**
 * The candidate at the top of HR's list, still in the interview stage: the interview is ahead, so
 * there is no decision, assessment, check or reference yet, and HR's own file is started.
 */
async function beforeTheInterview(ctx: StoryContext, applicationId: string) {
  await schedule(ctx, applicationId, {
    date: workingDayAhead(ctx.today, 6),
    time: '15:00',
    roundName: 'Technical interview',
    panel: ['manager', 'interviewer'],
  });
  await detailsAndNote(
    ctx,
    applicationId,
    {
      totalYears: 2,
      location: 'Mumbai',
      skills: ['AutoCAD', 'Single-line diagrams', 'Shading analysis'],
    },
    'Spoke on the phone: can join in 30 days and is willing to move to Pune.',
  );
}

/** What HR keeps on a candidate with an offer: confirmed details, a note and two references. */
async function candidateFile(ctx: StoryContext, tally: Tally, applicationId: string) {
  await detailsAndNote(
    ctx,
    applicationId,
    {
      totalYears: 4,
      location: 'Pune',
      skills: ['PVsyst', 'AutoCAD', 'String sizing', 'Earthing design'],
      solarExperience: {
        has: true,
        years: 3,
        projectKinds: ['Rooftop', 'Ground mount'],
        evidence: 'Designed rooftop plants up to 2 MW. Invented for the demo.',
      },
      education: [
        {
          institution: 'Demo College of Engineering',
          degree: 'B.E.',
          fieldOfStudy: 'Electrical Engineering',
          year: '2022',
        },
      ],
      experience: [
        {
          employer: 'Demo Rooftop Designs (invented)',
          title: 'Design Engineer',
          from: '2022-07',
          to: null,
        },
      ],
    },
    'Can join in 30 days. Asked about site travel: about one week a month is fine.',
  );
  const [reference] = await ctx.db
    .select({ id: candidateReferences.id })
    .from(candidateReferences)
    .where(eq(candidateReferences.applicationId, applicationId));
  if (reference) return;
  for (const referee of [
    {
      name: 'Mohan Demo-Kelkar',
      relationship: 'Reporting manager',
      phone: '9000030021',
      notes: 'Careful with drawings and meets his dates.',
    },
    {
      name: 'Leena Demo-Sathe',
      relationship: 'Project lead',
      phone: '9000030022',
      notes: 'Good on site questions; would work with him again.',
    },
  ]) {
    const { notes, ...contact } = referee;
    const { id } = await ctx.as(HR, (s) =>
      addReference(s, {
        applicationId,
        organisation: 'Demo Rooftop Designs (invented)',
        ...contact,
      }),
    );
    await ctx.as(HR, (s) => recordReferenceOutcome(s, { id, outcome: 'positive', notes }));
  }
  tally.add('candidate files completed');
}

async function offerFor(
  ctx: StoryContext,
  tally: Tally,
  applicationId: string,
  input: {
    grade: string;
    aboveBand: boolean;
    joiningIn: number;
    send: boolean;
    team: Team;
    /** Goes to a second round: sent back once, with the letter reworded for this candidate. */
    negotiated?: boolean;
  },
) {
  const { maker, checker } = input.team;
  const [existing] = await ctx.db
    .select({ id: offers.id, state: offers.state })
    .from(offers)
    .where(eq(offers.applicationId, applicationId));
  let offerId = existing?.id;
  if (!existing) {
    const [place] = await ctx.db
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, 'AMD-BR')));
    const joiningDate = workingDayAhead(ctx.today, input.joiningIn);
    const band = await ctx.as(maker, (s) => salaryBandFor(s, input.grade, joiningDate));
    if (!band) throw new Error(`no salary band for ${input.grade}`);
    // Inside the band (its middle), or a little above it with a reason (the director then approves too).
    const raw = input.aboveBand
      ? (band.maxPaise * 105n) / 100n
      : (band.minPaise + band.maxPaise) / 2n;
    await ctx.as(maker, (s) =>
      saveProposal(s, applicationId, {
        annualPay: ((raw / 100_000n) * 100_000n).toString(),
        joiningDate,
        locationId: place?.id ?? null,
        ...(input.aboveBand
          ? { exceptionReason: 'Strong PV design portfolio; matches the pay of the current role.' }
          : {}),
      }),
    );
    const submitted = await ctx.as(maker, (s) => submitProposal(s, applicationId));
    offerId = submitted.offerId;
    tally.add('offers proposed');
    // HR reviews; a director step (grade rank or an exception) waits unless the offer goes out now.
    await ctx.approve(submitted.approvalRequestId, checker, ctx.clock.now);
    if (input.send)
      await ctx.approveAll(
        'offers.offer_version',
        submitted.versionId,
        ['director'],
        ctx.clock.now,
      );
  }
  if (input.negotiated) await secondRound(ctx, tally, applicationId, input.team);
  if (!input.send || !offerId) return;
  const [now] = await ctx.db
    .select({ state: offers.state })
    .from(offers)
    .where(eq(offers.id, offerId));
  if (now?.state === 'accepted') return;
  if (now?.state === 'approved') {
    if (process.env['DEMO_STORY_RENDER'] === 'true') {
      const renderer = createChromiumPdfRenderer();
      try {
        await runLetterSweep(ctx.db, { renderer });
      } finally {
        await renderer.close();
      }
    }
    try {
      await ctx.as(maker, (s) => sendOffer(s, offerId!));
      tally.add('offers sent');
    } catch (error) {
      if ((error as { code?: string }).code === 'errors.offers.letterNotReady') {
        tally.add('offer letters waiting for the worker');
        tally.note(
          'offer letters are waiting for the worker to draw them; the next deploy sends the offers and continues with onboarding and joining',
        );
        return;
      }
      throw error;
    }
  }
  const [user] = await ctx.db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, ctx.orgId), eq(users.email, `candidate@${DEMO_DOMAIN}`)));
  if (!user) return;
  const candidate = await loadActor(ctx.db, { orgId: ctx.orgId, userId: user.id });
  await acceptOffer(ctx.db, candidate, {
    offerId,
    method: 'typed',
    typedName: user.name,
    consentAccepted: true,
  });
  tally.add('offers accepted');
}

const JOINING_BONUS =
  'We will also pay a one-time joining bonus of ₹40,000 with your first salary.';

/**
 * A negotiation: the director sends the first round back, HR raises the pay a little, writes the
 * agreed bonus into this candidate's letter and sends it for approval again, where the director
 * reads what changed.
 */
async function secondRound(ctx: StoryContext, tally: Tally, applicationId: string, team: Team) {
  const [offer] = await ctx.db
    .select({ id: offers.id, state: offers.state, versionNo: offers.currentVersionNo })
    .from(offers)
    .where(eq(offers.applicationId, applicationId));
  if (!offer || offer.versionNo !== 1 || offer.state !== 'pending_approval') return;
  const [version] = await ctx.db
    .select({ id: offerVersions.id })
    .from(offerVersions)
    .where(and(eq(offerVersions.offerId, offer.id), eq(offerVersions.versionNo, 1)));
  const [request] = await ctx.db
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.entityId, version!.id),
        eq(approvalRequests.entityType, 'offers.offer_version'),
        eq(approvalRequests.status, 'pending'),
      ),
    );
  if (!request) return;
  await ctx.as('director', (s) =>
    sendBackRequest(
      s,
      request.id,
      { comment: 'He is asking for a joining bonus. Agree it and put it in his letter.' },
      { now: ctx.clock.now },
    ),
  );
  const draft = await ctx.as(team.maker, (s) => loadDraft(s, applicationId));
  if (!draft) return;
  await ctx.as(team.maker, (s) =>
    saveProposal(s, applicationId, {
      annualPay: (((BigInt(draft.annualPay) * 102n) / 100n / 100_000n) * 100_000n).toString(),
      joiningDate: draft.joiningDate,
      locationId: draft.locationId,
      ...(draft.exceptionReason ? { exceptionReason: draft.exceptionReason } : {}),
    }),
  );
  await ctx.as(team.maker, async (s) => {
    const wording = await loadWording(s, applicationId);
    const blocks = wording.blocks.map((b) =>
      b.kind === 'text' ? b : { kind: 'fixed' as const, ref: b.ref },
    );
    // Right under the table of pay and dates.
    const table = blocks.findIndex((b) => b.kind === 'fixed');
    blocks.splice(table + 1, 0, { kind: 'text', text: JOINING_BONUS });
    await saveWording(s, applicationId, { blocks });
  });
  const submitted = await ctx.as(team.maker, (s) => submitProposal(s, applicationId));
  // The bonus is a typed figure: HR ticks that they read it before approving.
  await ctx.as(team.checker, (s) => confirmTypedFigures(s, offer.id, { versionNo: 2 }));
  await ctx.approve(submitted.approvalRequestId, team.checker, ctx.clock.now);
  tally.add('offers taken to a second round');
}

/** The candidate fills in the first step of onboarding and HR checks it. */
async function onboardingPartWay(ctx: StoryContext, tally: Tally) {
  const [user] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, ctx.orgId), eq(users.email, `candidate@${DEMO_DOMAIN}`)));
  if (!user) return;
  const candidate = await loadActor(ctx.db, { orgId: ctx.orgId, userId: user.id });
  const view = await getMyCase(ctx.db, candidate);
  if (!view) return;
  const personal = view.steps.flatMap((s) => s.items).find((i) => i.key === 'personal');
  if (!personal || personal.status !== 'not_started') return;
  await saveMySection(ctx.db, candidate, 'personal', {
    dateOfBirth: '1996-08-21',
    gender: 'male',
    maritalStatus: 'single',
    nationality: 'Indian',
    personalEmail: 'nikhil.candidate@example.test',
    firstJob: false,
  });
  await submitMyItem(ctx.db, candidate, 'personal');
  // Sent this morning: it waits for HR at the onboarding desk.
  tally.add('onboarding steps waiting for HR');
}

/** What the story's hiring cost (WP-19), recorded once on each of these requisitions. */
async function hiringCosts(ctx: StoryContext, tally: Tally) {
  const raised = await ctx.db
    .select({ id: requisitions.id, decidedAt: requisitions.decidedAt })
    .from(requisitions)
    .where(
      and(eq(requisitions.orgId, ctx.orgId), like(requisitions.justification, '%(demo story%')),
    )
    .orderBy(requisitions.number);
  const zone = 'Asia/Kolkata';
  const spent = [
    { kind: 'job_board' as const, amountPaise: '800000', note: 'Job board listing' },
    { kind: 'agency_fee' as const, amountPaise: '4500000', note: 'Placement agency' },
    { kind: 'referral_bonus' as const, amountPaise: '500000', note: 'Employee referral' },
  ];
  for (const [i, requisition] of raised.entries()) {
    if (!requisition.decidedAt) continue;
    const already = await ctx.as(HR, (s) => listCosts(s, { requisitionId: requisition.id }));
    if (already.length > 0) continue;
    const day = businessDate(zone, requisition.decidedAt);
    // A job board for every seat; some also paid an agency or a referral.
    for (const cost of [spent[0]!, ...(i % 3 === 1 ? [spent[1]!] : i % 3 === 2 ? [spent[2]!] : [])])
      await ctx.as(HR, (s) =>
        recordCost(s, {
          requisitionId: requisition.id,
          incurredOn: day < ctx.today ? day : ctx.today,
          ...cost,
        }),
      );
    tally.add('hiring costs recorded');
  }
}

export const hiringChapter: Chapter = {
  key: 'hiring',
  // A deliberate guess with a resume for each applicant and a tracking link (2282 counted before
  // them), to be set from GitHub's printed count.
  statementBudget: 2700,
  dependsOn: ['people'],
  order: [
    'candidates added',
    'candidates kept',
    'offers proposed',
    'offers accepted',
    'hiring costs recorded',
  ],
  async run(ctx, tally) {
    const quality = await openingBySlug(ctx, QUALITY_SLUG);
    if (!quality || quality.status !== 'published') {
      tally.skip('the Quality Engineer opening is not published');
    } else {
      for (const person of QUALITY_APPLICANTS)
        await part(tally, person.name, () => enter(ctx, tally, quality.id, person));
      const chetan = await applicationOf(ctx, quality.id, 'Chetan Demo-Ghosh');
      if (chetan)
        await part(tally, 'the interview in the coming week', async () => {
          await schedule(ctx, chetan.id, {
            date: workingDayAhead(ctx.today, 4),
            time: '11:30',
            roundName: 'Technical interview',
            // HR sits on this panel too: the HR administrator has an interview coming up.
            panel: ['interviewer', 'manager', HR],
          });
        });
      await part(tally, "the candidate login's application, offer and onboarding", async () => {
        const applicationId = await candidateApplies(ctx, quality.id);
        if (!applicationId) return;
        const [row] = await ctx.db
          .select({ status: applications.status })
          .from(applications)
          .where(eq(applications.id, applicationId));
        if (row?.status === 'new') {
          await ctx.as(HR, (s) => moveApplication(s, { applicationId, toKind: 'screening' }));
          await ctx.as(HR, (s) => moveApplication(s, { applicationId, toKind: 'interview' }));
        }
        await interviewedAndDecided(ctx, tally, applicationId, 'the candidate login', AHMEDABAD);
        await offerFor(ctx, tally, applicationId, {
          grade: 'L6',
          aboveBand: false,
          joiningIn: 21,
          send: true,
          team: AHMEDABAD,
        });
        await onboardingPartWay(ctx, tally);
      });
    }
    await part(tally, 'the design opening', async () => {
      const openingId = await designOpening(ctx, tally);
      if (!openingId) return;
      for (const person of DESIGN_APPLICANTS) await enter(ctx, tally, openingId, person);
      const hema = await applicationOf(ctx, openingId, 'Hema Demo-Iyengar');
      if (hema)
        await part(tally, "Hema's interview and file", () => beforeTheInterview(ctx, hema.id));
      const gaurav = await applicationOf(ctx, openingId, 'Gaurav Demo-Bhatt');
      if (!gaurav) return;
      await interviewedAndDecided(ctx, tally, gaurav.id, 'Gaurav Demo-Bhatt', PUNE);
      await part(tally, "Gaurav's file", () => candidateFile(ctx, tally, gaurav.id));
      await offerFor(ctx, tally, gaurav.id, {
        grade: 'L6',
        aboveBand: true,
        joiningIn: 30,
        send: false,
        team: PUNE,
        negotiated: true,
      });
    });
    await part(tally, 'what hiring cost', () => hiringCosts(ctx, tally));
  },
};
