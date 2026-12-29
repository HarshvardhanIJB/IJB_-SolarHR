import { crc32, deflateSync } from 'node:zlib';
import {
  createAuth,
  createDemoOtpSender,
  getEnv,
  getFieldCipher,
  isValidSensitive,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { getObjectStore, setObjectStore, type ObjectStore } from '@solarhr/core/storage';
import { and, desc, eq, inArray, isNull } from '@solarhr/db/orm';
import { proposeIdentifier } from '@solarhr/module-people';
import {
  applications,
  contributionSettings,
  documents,
  hiringDecisions,
  interviews,
  interviewScorecards,
  jobOpenings,
  joiningConversions,
  joiningReports,
  joinings,
  legalEntities,
  payrollRuns,
  periodClosePeriods,
  joiningTasks,
  locations,
  offers,
  offerVersions,
  onboardingCases,
  payAssignments,
  people,
  personIdentifiers,
  requisitions,
  users,
  type FormKind,
} from '@solarhr/db';
import {
  CONTRIBUTION_SETTING,
  gradePolicy,
  PAY_ASSIGNMENT,
  policyBook,
  salaryBandFor,
} from '@solarhr/module-compensation';
import {
  addMonthsClamped,
  completeMyTask,
  completeTask,
  confirmJoiningReport,
  CONVERSION_APPROVAL,
  listMyAcknowledgements,
  openAcknowledgement,
  openJoining,
  markDidNotJoin,
  postponeJoining,
  prepareConversion,
  prepareUndertaking,
  probationEndFor,
  recordJoiningReport,
  runUndertakingSweep,
  signAcknowledgement,
  signJoiningReport,
  simplePdf,
} from '@solarhr/module-joining';
import {
  acceptOffer,
  runLetterSweep,
  saveProposal,
  sendOffer,
  submitProposal,
} from '@solarhr/module-offers';
import {
  assistedCompleteUpload,
  assistedRecordPaperForm,
  assistedRequestUpload,
  assistedUploadType,
  completeMyUpload,
  decideItem,
  FORM_ITEM_KEYS,
  getCaseView,
  getMyCase,
  getMyDocumentItem,
  getMySection,
  markOriginalSeen,
  requestMyUpload,
  saveMySection,
  startCase,
  submitMyItem,
} from '@solarhr/module-onboarding';
import {
  APPLICATION_CONSENT,
  createJdTemplate,
  createOpening,
  createRequisition,
  createTrackingLink,
  DECISION_ENTITY,
  getRequisition,
  listJdTemplates,
  moveApplication,
  proposeDecision,
  closeOpening,
  publishOpening,
  REQUISITION_ENTITY,
  RESUME_OWNER_TYPE,
  scheduleInterview,
  submitApplication,
  submitRequisition,
  submitScorecard,
  updateOpening,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import type { CastMember } from '../cast';
import { addDays, addMonths, atRealTime, atStoryTime, hashOf, monthOf, weekday } from '../clock';
import { DEMO_DOMAIN, type StoryContext, type Tally } from '../context';
import { newJoinerDay, OPEN_TASK_LATE, taskMayStayOpen } from '../timeline';
import { ensureVacantSeat } from './people';
import { HR, HR_CHECKER, type Chapter } from './shared';

/*
 * Joiners: two invented candidates taken the whole real way from a vacant seat to an employee, each
 * step by the person who would take it and every approval by someone other than its maker:
 *   - a new joiner part-way through probation, joined about a month ago (one joining task may still
 *     be open, see `tasksBeforeJoining`);
 *   - a joiner whose confirmation falls due in the coming two weeks (the probation months are the
 *     grade policy's, read from the rule packs, never written here).
 * Seat (plan reference) → requisition → opening → the candidate's own sign-up by phone code → the
 * application with a resume → screening → interview and both scorecards → hire decision → offer,
 * its letter, sending and acceptance → the onboarding case filled in by the candidate (statutory forms
 * filed on paper by HR) and checked item by item at the desk until verified → the policies signed,
 * the joining tasks done by their owners, the joining report recorded, signed and confirmed → the
 * conversion prepared by one HR person and approved by another, which makes the employee, and the pay
 * it proposes approved.
 *
 * Every step happens on its own day before today (J is the joining day: the seat about J-70, the
 * offer about J-42, onboarding J-36 to J-6, the conversion on J). The services that read the clock
 * themselves run at the story instant (`atStoryTime`); object storage always signs with the real
 * clock (`atRealTime` through the documents' store). J is computed on the first run and read back
 * afterwards (the joining record's date, else the offer's joining date, else the requisition's target
 * date), so a later run continues where the first stopped.
 *
 * The host rule: a joiner never joins inside an attendance period that is already closed, or in a pay
 * month whose regular run is already locked or paid, for the joiner's legal entity (`joiningFloor`).
 * When the storyline reaches the joining after those were closed (the letters waited for the worker
 * while the time and pay chapters closed months), the joining day moves to the floor through the
 * joining module's own postponement; what was done keeps its day, what is still to do follows the new
 * day, and the chapter's line says so.
 *
 * Drawing letters and undertakings needs Chromium: only with DEMO_STORY_RENDER=true; otherwise the
 * storyline stops with the hiring chapter's note and the next release continues it.
 */

const WAITING_NOTE =
  'offer letters are waiting for the worker to draw them; the next deploy sends the offers and continues with onboarding and joining';

interface Joiner {
  key: string;
  name: string;
  first: string;
  surname: string;
  /** 10 digits, +91 is added. */
  phone: string;
  /** For the invented identifiers (PAN, Aadhaar, bank). */
  n: number;
  gender: 'male' | 'female';
  dob: string;
  father: { name: string; dob: string; occupation: string };
  mother: { name: string; dob: string; occupation: string };
  seat: CastMember['seat'];
  ref: string;
  justification: string;
  jdTemplate: { name: string; summary: string; responsibilities: string[]; requirements: string };
  opening: {
    publicTitle: string;
    summary: string;
    keyRequirements: string[];
    experienceMinYears: number;
    experienceMaxYears: number;
  };
  application: {
    totalExperienceYears: number;
    currentLocation: string;
    noticePeriodDays: number;
    solarExperience: boolean;
    solarExperienceYears: number | null;
    experienceSummary: string;
  };
  firstJob: boolean;
  address: { line1: string; line2: string; city: string; stateCode: string; pincode: string };
  education: {
    level: 'secondary' | 'higher_secondary' | 'diploma' | 'graduate';
    qualification: string;
    institution: string;
    boardOrUniversity: string;
    yearOfPassing: number;
    result: string;
  }[];
  /** Earlier jobs (the dates are placed before the joining day: about four years, ending ten weeks before). */
  experience: { employer: string; designation: string; reasonForLeaving: string }[];
  references: { fullName: string; relationship: string; organisation: string; phone: string }[];
  emergency: { fullName: string; relation: string; phone: string };
  /** May keep one joining task open (the new joiner); the other joiner has every task done. */
  leaveOpen: boolean;
  /** The joiner whose confirmation falls due soon (the chapter says when it does if the day moved). */
  confirmationDue: boolean;
  /** Accepts the offer and does not turn up: HR records it on the joining day. */
  noShow?: boolean;
  /** A tracking link HR shared for the opening, on a job board (added while the opening is open). */
  sharedLink?: string;
}

const JOINERS: Joiner[] = [
  {
    key: 'j1',
    name: 'Rohit Demo-Saini',
    first: 'rohit',
    surname: 'saini',
    phone: '9000040001',
    n: 401,
    gender: 'male',
    dob: '2002-03-14',
    father: { name: 'Mahendra Demo-Saini', dob: '1970-07-02', occupation: 'Farmer' },
    mother: { name: 'Sunita Demo-Saini', dob: '1974-01-19', occupation: 'Homemaker' },
    seat: {
      title: 'Junior Site Engineer',
      designation: 'ENG',
      dept: 'SITE',
      grade: 'L7',
      entity: 'DHP',
      location: 'RJ-SITE-01',
      reportsTo: 'harish',
      costCentre: 'CC-300',
    },
    ref: 'GP-27',
    justification:
      'Junior site engineer for the Rajasthan ground-mount build: second shift of module erection (demo story, GP-27)',
    jdTemplate: {
      name: 'Site Engineer',
      summary:
        'Supervise erection, cabling and quality on a solar site, keeping the daily plan, safety and records.',
      responsibilities: [
        'Plan and track the daily work of the erection crews',
        'Check structures, modules and cabling against the drawings',
        'Keep the site safety and quality records',
      ],
      requirements: 'Degree or diploma in Electrical or Civil engineering.',
    },
    opening: {
      publicTitle: 'Junior Site Engineer (Solar, Rajasthan)',
      summary:
        'Join the Rajasthan site team: module erection, DC cabling and daily progress on a ground-mount plant.',
      keyRequirements: ['Degree in Electrical engineering', 'Willing to live at the site'],
      experienceMinYears: 0,
      experienceMaxYears: 2,
    },
    application: {
      totalExperienceYears: 0,
      currentLocation: 'Jaipur',
      noticePeriodDays: 0,
      solarExperience: false,
      solarExperienceYears: null,
      experienceSummary:
        'Final-year project on rooftop solar sizing; internship at a substation. Invented.',
    },
    firstJob: true,
    address: {
      line1: '14 Demo Nagar, Near Water Tank',
      line2: 'Ward 7',
      city: 'Jaipur',
      stateCode: 'RJ',
      pincode: '302012',
    },
    education: [
      {
        level: 'higher_secondary',
        qualification: 'Class XII (Science)',
        institution: 'Demo Senior Secondary School',
        boardOrUniversity: 'Demo State Board',
        yearOfPassing: 2020,
        result: '82%',
      },
      {
        level: 'graduate',
        qualification: 'B.Tech, Electrical Engineering',
        institution: 'Demo Institute of Technology',
        boardOrUniversity: 'Demo Technical University',
        yearOfPassing: 2024,
        result: '7.6 CGPA',
      },
    ],
    experience: [],
    references: [
      {
        fullName: 'Prof. Alok Demo-Mathur',
        relationship: 'Project guide',
        organisation: 'Demo Institute of Technology',
        phone: '9000040011',
      },
      {
        fullName: 'Vikram Demo-Shekhawat',
        relationship: 'Internship supervisor',
        organisation: 'Demo Power Distribution (invented)',
        phone: '9000040012',
      },
    ],
    emergency: { fullName: 'Mahendra Demo-Saini', relation: 'Father', phone: '9000040013' },
    leaveOpen: true,
    confirmationDue: false,
    // The first opening in the list an owner opens.
    sharedLink: 'Job board listing',
  },
  {
    key: 'j2',
    name: 'Mahesh Demo-Prajapati',
    first: 'mahesh',
    surname: 'prajapati',
    phone: '9000040002',
    n: 402,
    gender: 'male',
    dob: '1997-09-08',
    father: { name: 'Ramji Demo-Prajapati', dob: '1966-04-11', occupation: 'Potter' },
    mother: { name: 'Kamla Demo-Prajapati', dob: '1970-12-03', occupation: 'Homemaker' },
    seat: {
      title: 'Electrical Technician',
      designation: 'EXEC',
      dept: 'OM',
      grade: 'L8',
      entity: 'DHP',
      location: 'GJ-SITE-01',
      reportsTo: 'prakash',
      costCentre: 'CC-300',
    },
    ref: 'GP-28',
    justification:
      'Electrical technician for the Gujarat plants: inverter and string maintenance under the O&M contract (demo story, GP-28)',
    jdTemplate: {
      name: 'Electrical Technician (O&M)',
      summary:
        'Keep the plant running: inverter and string checks, preventive maintenance and quick repair of faults.',
      responsibilities: [
        'Carry out the preventive maintenance plan for inverters and strings',
        'Find and repair faults, and record every job',
        'Work safely under the permit-to-work system',
      ],
      requirements: 'ITI or diploma in Electrical; a wireman licence is an advantage.',
    },
    opening: {
      publicTitle: 'Electrical Technician (Solar O&M, Gujarat)',
      summary:
        'Look after our operating plants in Gujarat: inverter checks, string testing and fault repair.',
      keyRequirements: ['ITI or diploma in Electrical', 'Two years of plant or panel work'],
      experienceMinYears: 1,
      experienceMaxYears: 5,
    },
    application: {
      totalExperienceYears: 3,
      currentLocation: 'Mehsana',
      noticePeriodDays: 15,
      solarExperience: true,
      solarExperienceYears: 2,
      experienceSummary:
        'Inverter and string maintenance on rooftop plants for a local installer. Invented.',
    },
    firstJob: false,
    address: {
      line1: '22 Demo Society, Station Road',
      line2: 'Near Demo Temple',
      city: 'Mehsana',
      stateCode: 'GJ',
      pincode: '384002',
    },
    education: [
      {
        level: 'secondary',
        qualification: 'Class X',
        institution: 'Demo High School',
        boardOrUniversity: 'Demo State Board',
        yearOfPassing: 2013,
        result: '71%',
      },
      {
        level: 'diploma',
        qualification: 'ITI, Electrician',
        institution: 'Demo Industrial Training Institute',
        boardOrUniversity: 'Demo Council of Vocational Training',
        yearOfPassing: 2016,
        result: 'First class',
      },
    ],
    experience: [
      {
        employer: 'Demo Rooftop Installers (invented)',
        designation: 'Service Technician',
        reasonForLeaving: 'Looking for larger plants and a steady O&M role.',
      },
    ],
    references: [
      {
        fullName: 'Jayesh Demo-Patel',
        relationship: 'Former supervisor',
        organisation: 'Demo Rooftop Installers (invented)',
        phone: '9000040021',
      },
      {
        fullName: 'Nilesh Demo-Thakor',
        relationship: 'ITI instructor',
        organisation: 'Demo Industrial Training Institute',
        phone: '9000040022',
      },
    ],
    emergency: { fullName: 'Kamla Demo-Prajapati', relation: 'Mother', phone: '9000040023' },
    leaveOpen: false,
    confirmationDue: true,
  }, // The Pune company: a joiner of this month in the engineering team (the manager's first-week goals
  // still open) and one whose confirmation falls due in the coming weeks.
  {
    key: 'j3',
    name: 'Neeraj Demo-Kulkarni',
    first: 'neeraj',
    surname: 'kulkarni',
    phone: '9000040003',
    n: 403,
    gender: 'male',
    dob: '2001-05-26',
    father: {
      name: 'Shrikant Demo-Kulkarni',
      dob: '1969-02-14',
      occupation: 'Bank clerk (retired)',
    },
    mother: { name: 'Vaishali Demo-Kulkarni', dob: '1973-08-30', occupation: 'Teacher' },
    seat: {
      title: 'Graduate Design Engineer',
      designation: 'ENG',
      dept: 'ENG',
      grade: 'L7',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0004',
      costCentre: 'CC-200',
    },
    ref: 'GP-29',
    justification:
      'Graduate design engineer for rooftop layouts and cable schedules in Pune (demo story, GP-29)',
    jdTemplate: {
      name: 'Graduate Design Engineer',
      summary:
        'Draw rooftop layouts, string plans and cable schedules with the design team, checked by a senior engineer.',
      responsibilities: [
        'Prepare rooftop layouts and string plans from the site surveys',
        'Draw cable schedules and bills of quantities',
        'Keep the drawing register up to date',
      ],
      requirements: 'Degree in Electrical engineering; AutoCAD.',
    },
    opening: {
      publicTitle: 'Graduate Design Engineer (Solar, Pune)',
      summary:
        'Start your career in solar design: rooftop layouts, string plans and cable schedules in Pune.',
      keyRequirements: ['Degree in Electrical engineering', 'AutoCAD'],
      experienceMinYears: 0,
      experienceMaxYears: 1,
    },
    application: {
      totalExperienceYears: 0,
      currentLocation: 'Pune',
      noticePeriodDays: 0,
      solarExperience: false,
      solarExperienceYears: null,
      experienceSummary: 'Final-year project on shading losses of rooftop plants. Invented.',
    },
    firstJob: true,
    address: {
      line1: '9 Demo Apartments, Karve Road',
      line2: 'Kothrud',
      city: 'Pune',
      stateCode: 'MH',
      pincode: '411038',
    },
    education: [
      {
        level: 'higher_secondary',
        qualification: 'Class XII (Science)',
        institution: 'Demo Junior College',
        boardOrUniversity: 'Demo State Board',
        yearOfPassing: 2019,
        result: '79%',
      },
      {
        level: 'graduate',
        qualification: 'B.E., Electrical Engineering',
        institution: 'Demo College of Engineering',
        boardOrUniversity: 'Demo University',
        yearOfPassing: 2023,
        result: '8.1 CGPA',
      },
    ],
    experience: [],
    references: [
      {
        fullName: 'Prof. Meera Demo-Joshi',
        relationship: 'Project guide',
        organisation: 'Demo College of Engineering',
        phone: '9000040031',
      },
      {
        fullName: 'Sachin Demo-Pawar',
        relationship: 'Internship mentor',
        organisation: 'Demo Solar Consultants (invented)',
        phone: '9000040032',
      },
    ],
    emergency: { fullName: 'Vaishali Demo-Kulkarni', relation: 'Mother', phone: '9000040033' },
    leaveOpen: true,
    confirmationDue: false,
  },
  {
    key: 'j4',
    name: 'Swati Demo-Deshpande',
    first: 'swati',
    surname: 'deshpande',
    phone: '9000040004',
    n: 404,
    gender: 'female',
    dob: '1998-11-02',
    father: { name: 'Anand Demo-Deshpande', dob: '1967-04-21', occupation: 'Shopkeeper' },
    mother: { name: 'Radha Demo-Deshpande', dob: '1971-10-09', occupation: 'Homemaker' },
    seat: {
      title: 'HR Executive (Joining and Records)',
      designation: 'EXEC',
      dept: 'HR',
      grade: 'L8',
      entity: 'DHE',
      location: 'PUN-HO',
      reportsTo: 'POS-0002',
      costCentre: 'CC-100',
    },
    ref: 'GP-30',
    justification:
      'HR executive for joining paperwork and employee records in Pune (demo story, GP-30)',
    jdTemplate: {
      name: 'HR Executive (Joining and Records)',
      summary:
        'Look after joiners from offer to first week, and keep the employee records complete and current.',
      responsibilities: [
        'Collect and check joining documents',
        'Keep personal and statutory records up to date',
        'Answer employees’ questions about their records',
      ],
      requirements: 'Graduate; MBA or diploma in HR is an advantage.',
    },
    opening: {
      publicTitle: 'HR Executive, Joining and Records (Pune)',
      summary: 'Help our joiners settle in and keep every employee record complete.',
      keyRequirements: ['Graduate', 'One year in HR operations'],
      experienceMinYears: 1,
      experienceMaxYears: 3,
    },
    application: {
      totalExperienceYears: 2,
      currentLocation: 'Pune',
      noticePeriodDays: 30,
      solarExperience: false,
      solarExperienceYears: null,
      experienceSummary: 'Joining and records desk at a staffing firm. Invented.',
    },
    firstJob: false,
    address: {
      line1: '31 Demo Residency, Sinhagad Road',
      line2: 'Vadgaon',
      city: 'Pune',
      stateCode: 'MH',
      pincode: '411041',
    },
    education: [
      {
        level: 'graduate',
        qualification: 'B.Com',
        institution: 'Demo College of Commerce',
        boardOrUniversity: 'Demo University',
        yearOfPassing: 2019,
        result: 'First class',
      },
    ],
    experience: [
      {
        employer: 'Demo Staffing Services (invented)',
        designation: 'HR Assistant',
        reasonForLeaving: 'Looking for an in-house HR role.',
      },
    ],
    references: [
      {
        fullName: 'Kiran Demo-Bhosale',
        relationship: 'Former manager',
        organisation: 'Demo Staffing Services (invented)',
        phone: '9000040041',
      },
      {
        fullName: 'Asha Demo-Gokhale',
        relationship: 'Former colleague',
        organisation: 'Demo Staffing Services (invented)',
        phone: '9000040042',
      },
    ],
    emergency: { fullName: 'Anand Demo-Deshpande', relation: 'Father', phone: '9000040043' },
    leaveOpen: false,
    confirmationDue: true,
  },
  {
    key: 'j5',
    name: 'Tarun Demo-Khandekar',
    first: 'tarun',
    surname: 'khandekar',
    phone: '9000040005',
    n: 405,
    gender: 'male',
    dob: '1999-05-23',
    father: { name: 'Prakash Demo-Khandekar', dob: '1968-09-12', occupation: 'Electrician' },
    mother: { name: 'Meera Demo-Khandekar', dob: '1972-03-30', occupation: 'Homemaker' },
    seat: {
      title: 'Site Supervisor (Earthing and Cabling)',
      designation: 'ENG',
      dept: 'SITE',
      grade: 'L7',
      entity: 'DHP',
      location: 'RJ-SITE-01',
      reportsTo: 'harish',
      costCentre: 'CC-300',
    },
    ref: 'GP-31',
    justification:
      'Supervisor for earthing and cabling work at the Rajasthan site (demo story, GP-31)',
    jdTemplate: {
      name: 'Site Supervisor (Earthing and Cabling)',
      summary: 'Supervise the earthing and cable laying crews on a ground-mount plant.',
      responsibilities: [
        'Plan the day’s work of the cabling crew',
        'Check earthing against the drawings',
        'Keep the site measurement book',
      ],
      requirements: 'Diploma in electrical engineering.',
    },
    opening: {
      publicTitle: 'Site Supervisor, Earthing and Cabling (Rajasthan)',
      summary: 'Lead the cabling crew on a ground-mount solar plant.',
      keyRequirements: ['Diploma in electrical engineering', 'Site experience'],
      experienceMinYears: 1,
      experienceMaxYears: 4,
    },
    application: {
      totalExperienceYears: 3,
      currentLocation: 'Jodhpur',
      noticePeriodDays: 30,
      solarExperience: true,
      solarExperienceYears: 2,
      experienceSummary: 'Cabling and earthing on rooftop and ground-mount plants. Invented.',
    },
    firstJob: false,
    address: {
      line1: '8 Demo Colony, Paota',
      line2: 'Near the bus stand',
      city: 'Jodhpur',
      stateCode: 'RJ',
      pincode: '342006',
    },
    education: [
      {
        level: 'diploma',
        qualification: 'Diploma in Electrical Engineering',
        institution: 'Demo Polytechnic',
        boardOrUniversity: 'Demo Board of Technical Education',
        yearOfPassing: 2018,
        result: 'First class',
      },
    ],
    experience: [
      {
        employer: 'Demo Power Contractors (invented)',
        designation: 'Site Technician',
        reasonForLeaving: 'Looking for a supervisory role.',
      },
    ],
    references: [
      {
        fullName: 'Ramesh Demo-Purohit',
        relationship: 'Former supervisor',
        organisation: 'Demo Power Contractors (invented)',
        phone: '9000040051',
      },
      {
        fullName: 'Nisha Demo-Vyas',
        relationship: 'Former colleague',
        organisation: 'Demo Power Contractors (invented)',
        phone: '9000040052',
      },
    ],
    emergency: { fullName: 'Prakash Demo-Khandekar', relation: 'Father', phone: '9000040053' },
    leaveOpen: false,
    confirmationDue: false,
    noShow: true,
  },
];

// ------------------------------------------------------------------------------------------ errors

/** The storyline waits for the worker (a letter or an undertaking to draw). */
class Waiting extends Error {}

const UNDERTAKINGS_NOTE =
  'undertakings are waiting for the worker to draw them; the next deploy continues the joiners';

/** A service refused a step: the storyline stops there and says which. */
class Refused extends Error {
  constructor(
    readonly what: string,
    cause: unknown,
  ) {
    const code = (cause as { code?: string }).code;
    const message = (cause as { message?: string }).message ?? String(cause);
    super(code && !message.includes(code) ? `${code}: ${message}` : message);
  }
}

async function step<R>(what: string, work: () => Promise<R>): Promise<R> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Waiting || error instanceof Refused) throw error;
    throw new Refused(what, error);
  }
}

function refuse(what: string, why: string): never {
  throw new Refused(what, new Error(why));
}

// -------------------------------------------------------------------------------------- the clock

/** The day `offset` days from J: a weekend day before J moves back to Friday, after J on to Monday. */
function dayOf(j: string, offset: number): string {
  let d = addDays(j, offset);
  const move = offset > 0 ? 1 : -1;
  while (offset !== 0 && (weekday(d) === 0 || weekday(d) === 6)) d = addDays(d, move);
  return d;
}

const isWorkingDay = (date: string) => weekday(date) !== 0 && weekday(date) !== 6;

/** Object storage with the real clock: it signs requests and addresses with the time of day. */
/** An object store whose requests are signed at the real time, whatever the story clock says. */
export function realTimeStore(of?: ObjectStore): ObjectStore {
  let made = of;
  const store = () => (made ??= getObjectStore());
  return {
    put: (key, bytes, options) => atRealTime(() => store().put(key, bytes, options)),
    get: (key) => atRealTime(() => store().get(key)),
    head: (key) => atRealTime(() => store().head(key)),
    delete: (key) => atRealTime(() => store().delete(key)),
    presignGet: (key, options) => atRealTime(() => store().presignGet(key, options)),
    presignPut: (key, options) => atRealTime(() => store().presignPut(key, options)),
  };
}

/**
 * For a step with the story's clock moved that reaches a service storing a file with the default
 * store (an approval that files its own record): the request is signed at the real time all the
 * same. One signed months back is refused, and the storage client then corrects later requests for a
 * skew that is not there, so a later chapter's file is refused too.
 */
export async function withRealTimeDefaultStore<R>(work: () => Promise<R>): Promise<R> {
  const store = getObjectStore();
  setObjectStore(realTimeStore(store));
  try {
    return await work();
  } finally {
    setObjectStore(store);
  }
}

/** HH:MM of the `i`-th of a row of steps that starts at `hour` o'clock, `gap` minutes apart. */
function timeOf(hour: number, i: number, gap = 5): string {
  const minutes = hour * 60 + 5 + i * gap;
  return `${String(Math.min(23, Math.floor(minutes / 60))).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// ------------------------------------------------------------------------------------ invented files

/** A small invented PDF saying what it is and whose. */
const demoPdf = (what: string, name: string) =>
  Buffer.from(
    simplePdf(`Demo document: ${what}`, [
      `Demo document for ${name}.`,
      'Invented for the SolarHR demo. It belongs to no real person.',
    ]),
  );

/** A small plain PNG (a grey head-and-shoulders outline) for the photograph. */
function portraitPng(seed: number): Buffer {
  const w = 96;
  const h = 120;
  const raw = Buffer.alloc((w * 3 + 1) * h, 0xe4);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x += 1) {
      const head = (x - 48) ** 2 + (y - 46) ** 2 < 22 ** 2;
      const body = y > 80 && Math.abs(x - 48) < 20 + (y - 80);
      const v = head || body ? 0x70 + (seed % 32) : 0xe4;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = v;
      raw[o + 1] = v;
      raw[o + 2] = Math.min(255, v + 10);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The file for an upload: a PDF where the item takes one, else the PNG. */
function fileFor(allowed: readonly string[], what: string, joiner: Joiner) {
  if (allowed.includes('application/pdf'))
    return {
      bytes: demoPdf(what, joiner.name),
      mediaType: 'application/pdf',
      fileName: 'demo-document.pdf',
    };
  if (allowed.includes('image/png'))
    return { bytes: portraitPng(joiner.n), mediaType: 'image/png', fileName: 'demo-photo.png' };
  return null;
}

async function putToSignedUrl(
  ticket: { url: string; headers: Record<string, string> },
  bytes: Buffer,
) {
  const response = await fetch(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!response.ok) throw new Error(`the storage refused the upload (${response.status})`);
}

/** Invented identifiers in the joiners' own blocks (the cast uses 1-299, the seeded people 301-312). */
function identifiers(joiner: Joiner) {
  const initial = joiner.surname.charAt(0).toUpperCase();
  const base = `999900004${String(joiner.n).slice(-2).padStart(2, '0')}`.slice(0, 11);
  let aadhaar = '';
  for (let digit = 0; digit <= 9; digit += 1)
    if (isValidSensitive('aadhaar', `${base}${digit}`)) aadhaar = `${base}${digit}`;
  return {
    pan: `ZZZP${initial}2${String(joiner.n).padStart(3, '0')}${String.fromCharCode(65 + (joiner.n % 26))}`,
    aadhaar,
    bank: `000557${String(300000 + joiner.n * 7919).slice(-6)}`,
    ifsc: joiner.seat.entity === 'DHE' ? 'DEMO0001234' : 'DEMO0005678',
  };
}

// ------------------------------------------------------------------------------------ read-only lookups

async function requisitionOf(ctx: StoryContext, justification: string) {
  const [row] = await ctx.db
    .select({ id: requisitions.id, state: requisitions.state, target: requisitions.targetJoinDate })
    .from(requisitions)
    .where(and(eq(requisitions.orgId, ctx.orgId), eq(requisitions.justification, justification)));
  return row;
}

async function openingOf(ctx: StoryContext, requisitionId: string) {
  const [row] = await ctx.db
    .select({ id: jobOpenings.id, status: jobOpenings.status, slug: jobOpenings.slug })
    .from(jobOpenings)
    .where(and(eq(jobOpenings.orgId, ctx.orgId), eq(jobOpenings.requisitionId, requisitionId)));
  return row;
}

async function applicationOf(ctx: StoryContext, openingId: string, fullName: string) {
  const [row] = await ctx.db
    .select({
      id: applications.id,
      status: applications.status,
      candidateUserId: applications.candidateUserId,
    })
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

async function offerOf(ctx: StoryContext, applicationId: string) {
  const [offer] = await ctx.db
    .select({ id: offers.id, state: offers.state, versionNo: offers.currentVersionNo })
    .from(offers)
    .where(and(eq(offers.orgId, ctx.orgId), eq(offers.applicationId, applicationId)));
  if (!offer) return undefined;
  const [version] = await ctx.db
    .select({
      id: offerVersions.id,
      joiningDate: offerVersions.joiningDate,
      letterState: offerVersions.letterState,
    })
    .from(offerVersions)
    .where(and(eq(offerVersions.offerId, offer.id), eq(offerVersions.versionNo, offer.versionNo)));
  return { ...offer, version };
}

async function caseOf(ctx: StoryContext, applicationId: string) {
  const [row] = await ctx.db
    .select({ id: onboardingCases.id, status: onboardingCases.status })
    .from(onboardingCases)
    .where(
      and(eq(onboardingCases.orgId, ctx.orgId), eq(onboardingCases.applicationId, applicationId)),
    );
  return row;
}

async function joiningOf(ctx: StoryContext, applicationId: string) {
  const [row] = await ctx.db
    .select({
      id: joinings.id,
      status: joinings.status,
      joiningDate: joinings.joiningDate,
      employmentId: joinings.employmentId,
      personId: joinings.personId,
      facts: joinings.facts,
    })
    .from(joinings)
    .where(and(eq(joinings.orgId, ctx.orgId), eq(joinings.applicationId, applicationId)));
  return row;
}

/**
 * The opening of the earlier month's joiner is closed by HR the week after the joining: the seat is
 * filled. Once closed (by anyone) it is left as it is.
 */
async function closeFilled(ctx: StoryContext, tally: Tally, joiner: Joiner) {
  const requisition = await requisitionOf(ctx, joiner.justification);
  const opening = requisition ? await openingOf(ctx, requisition.id) : undefined;
  if (!opening || opening.status !== 'published') return;
  const application = await applicationOf(ctx, opening.id, joiner.name);
  const joining = application ? await joiningOf(ctx, application.id) : undefined;
  if (joining?.status !== 'joined') return;
  let day = addDays(joining.joiningDate, 5);
  while (!isWorkingDay(day)) day = addDays(day, 1);
  if (day > ctx.today) return;
  const openingId = opening.id;
  await atStoryTime(ctx.clock.at(day, '11:00'), () =>
    ctx.as(HR, (s) => closeOpening(s, openingId, `Filled: ${joiner.name} joined.`)),
  );
  tally.add('openings closed');
}

async function tasksOf(ctx: StoryContext, joiningId: string) {
  return ctx.db
    .select({
      id: joiningTasks.id,
      key: joiningTasks.key,
      ownerKind: joiningTasks.ownerKind,
      ownerRoleKey: joiningTasks.ownerRoleKey,
      assigneeUserId: joiningTasks.assigneeUserId,
      blocksConversion: joiningTasks.blocksConversion,
      status: joiningTasks.status,
      dueDate: joiningTasks.dueDate,
    })
    .from(joiningTasks)
    .where(eq(joiningTasks.joiningId, joiningId))
    .orderBy(joiningTasks.dueDate, joiningTasks.sortOrder);
}

/** The latest invented location name of a code (the opening's place line). */
async function locationOf(ctx: StoryContext, code: string) {
  const [row] = await ctx.db
    .select({ id: locations.id, name: locations.name })
    .from(locations)
    .where(and(eq(locations.orgId, ctx.orgId), eq(locations.code, code)));
  return row;
}

// ------------------------------------------------------------------------------------- the J anchor

/** The probation months of a grade on a date, from the grade policy (null: none in force). */
async function probationMonths(ctx: StoryContext, grade: string, asOf: string) {
  const text = await ctx.as(
    HR,
    async (s) => gradePolicy(await policyBook(s), grade, asOf).probationMonths,
  );
  const months = text === null ? NaN : Number(text);
  return Number.isInteger(months) && months > 0 ? months : null;
}

/** A working day whose probation (of `months`) ends 3 to 14 days after today, nearest to a week. */
function joiningForConfirmation(today: string, months: number): string | null {
  const around = addMonthsClamped(today, -months);
  let best: { day: string; distance: number } | null = null;
  for (let i = -10; i <= 30; i += 1) {
    const day = addDays(around, i);
    if (!isWorkingDay(day)) continue;
    const end = probationEndFor(day, months);
    if (end < addDays(today, 3) || end > addDays(today, 14)) continue;
    const distance = Math.abs(Date.parse(end) - Date.parse(addDays(today, 7)));
    if (!best || distance < best.distance) best = { day, distance };
  }
  return best?.day ?? null;
}

/** J: read back from what the first run stored, else computed from today. */
async function anchorOf(ctx: StoryContext, joiner: Joiner): Promise<string | null> {
  const requisition = await requisitionOf(ctx, joiner.justification);
  if (requisition) {
    const opening = await openingOf(ctx, requisition.id);
    const application = opening ? await applicationOf(ctx, opening.id, joiner.name) : undefined;
    const joining = application ? await joiningOf(ctx, application.id) : undefined;
    if (joining) return joining.joiningDate;
    const offer = application ? await offerOf(ctx, application.id) : undefined;
    if (offer?.version) return offer.version.joiningDate;
    return requisition.target;
  }
  if (joiner.key === 'j1') {
    let day = addDays(ctx.today, -32);
    while (!isWorkingDay(day)) day = addDays(day, -1);
    return day;
  }
  // A joiner of this month (a first-week task is still open).
  if (joiner.key === 'j3') return newJoinerDay(ctx.today);
  // The one who never came was due today: a day no closed period can hold.
  if (joiner.noShow) return ctx.today;
  const first = await probationMonths(ctx, joiner.seat.grade, ctx.today);
  if (!first) return null;
  let day = joiningForConfirmation(ctx.today, first);
  if (!day) return null;
  const atJoining = await probationMonths(ctx, joiner.seat.grade, day);
  if (atJoining && atJoining !== first) day = joiningForConfirmation(ctx.today, atJoining);
  return day;
}

// ---------------------------------------------------------------------------- the host rule (floor)

interface Floor {
  /** The first day a joiner of the entity may join. */
  day: string;
  /** The day of the month a pay period starts on (1, or 26 in the demo's cycle). */
  startDay: number;
}

/**
 * The first day a joiner of the legal entity may join: the day after its last closed attendance
 * period, and the first day of the month after its last locked or paid regular run, whichever is
 * later. Null while nothing of the entity is closed (the chapter ran before time and pay).
 */
async function joiningFloor(ctx: StoryContext, entityCode: string): Promise<Floor | null> {
  const [entity] = await ctx.db
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, ctx.orgId), eq(legalEntities.code, entityCode)));
  if (!entity) return null;
  const [period] = await ctx.db
    .select({ to: periodClosePeriods.toDate })
    .from(periodClosePeriods)
    .where(
      and(
        eq(periodClosePeriods.orgId, ctx.orgId),
        eq(periodClosePeriods.legalEntityId, entity.id),
        eq(periodClosePeriods.status, 'closed'),
      ),
    )
    .orderBy(desc(periodClosePeriods.toDate))
    .limit(1);
  const [run] = await ctx.db
    .select({ to: payrollRuns.periodTo })
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, ctx.orgId),
        eq(payrollRuns.legalEntityId, entity.id),
        eq(payrollRuns.kind, 'regular'),
        inArray(payrollRuns.status, ['locked', 'paid']),
      ),
    )
    .orderBy(desc(payrollRuns.periodTo))
    .limit(1);
  const days: string[] = [];
  if (period) days.push(addDays(period.to, 1));
  // A run pays the month its period ends in.
  if (run) days.push(`${addMonths(monthOf(run.to), 1)}-01`);
  const day = days.sort().at(-1);
  const end = period?.to ?? run?.to;
  if (!day || !end) return null;
  return { day, startDay: Number(addDays(end, 1).slice(8, 10)) };
}

/** The pay month whose period holds a date (a period starting on the 26th belongs to the next month). */
function payMonthOf(date: string, startDay: number): string {
  if (startDay === 1 || Number(date.slice(8, 10)) < startDay) return monthOf(date);
  return addMonths(monthOf(date), 1);
}

const longDate = (date: string) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));

const longMonth = (month: string) =>
  new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}-01T00:00:00Z`),
  );

/**
 * The host rule, checked when the storyline reaches the joining (after the offer is accepted): a
 * joiner not yet converted whose joining day falls before the entity's floor joins on the floor's
 * first working day instead (never after the story's today). The joining record moves through the
 * joining module's own postponement, by HR, on a day before the new date (right after the acceptance
 * while onboarding is still to do, else after the desk checks); everything still to do follows the
 * new day. Returns the run with the joining day it has now.
 */
async function settleJoiningDay(run: Run, applicationId: string): Promise<Run> {
  const { ctx, tally, joiner } = run;
  let joining = await joiningOf(ctx, applicationId);
  if (joining && joining.status !== 'preparing') return run;
  const floor = await joiningFloor(ctx, joiner.seat.entity);
  if (!floor || run.j >= floor.day) return run;
  let day = floor.day;
  while (!isWorkingDay(day) && addDays(day, 1) <= ctx.today) day = addDays(day, 1);
  if (day > ctx.today)
    refuse('the joining day', `no day before today is open (the first open day is ${floor.day})`);
  const moved: Run = { ...run, j: day };
  if (!joining) {
    await step('opening the joining', () =>
      at(run, -37, '10:00', () => ctx.as(HR, (s) => openJoining(s, applicationId))),
    );
    joining = await joiningOf(ctx, applicationId);
  }
  if (!joining) refuse('the joining', 'it was not opened');
  const joiningId = joining.id;
  if (joining.joiningDate !== day) {
    const kase = await caseOf(ctx, applicationId);
    const when = (work: () => Promise<unknown>) =>
      kase?.status === 'verified' ? at(moved, -6, '17:30', work) : at(run, -37, '11:30', work);
    await step('postponing the joining', () =>
      when(() =>
        ctx.as(HR, (s) =>
          postponeJoining(s, joiningId, {
            newDate: day,
            reason: joiner.noShow
              ? 'The candidate asked to start a few days later.'
              : 'The candidate joins after the current pay period closes.',
          }),
        ),
      ),
    );
  }
  if (!joiner.noShow)
    tally.note(
      `${joiner.name} joins on ${longDate(day)} (after the letters were drawn); in pay from the ${longMonth(payMonthOf(day, floor.startDay))} run`,
    );
  if (joiner.confirmationDue) {
    const months = await probationMonths(ctx, joiner.seat.grade, day);
    const end = months ? probationEndFor(day, months) : null;
    if (end && end > addDays(ctx.today, 14))
      tally.note(
        `${joiner.name}'s confirmation falls due on ${longDate(end)} (the joining day moved past the closed months)`,
      );
  }
  return moved;
}

// ---------------------------------------------------------------------------------- the storyline

interface Run {
  ctx: StoryContext;
  tally: Tally;
  joiner: Joiner;
  j: string;
  deps: DocumentDeps;
  render: () => Promise<Parameters<typeof runLetterSweep>[1]['renderer'] | null>;
}

/** The instant of a step `offset` days from J; a day after J is never later than the story's today. */
function instant(run: Run, offset: number, hhmm: string): Date {
  const day = dayOf(run.j, offset);
  return run.ctx.clock.at(offset > 0 && day > run.ctx.today ? run.ctx.today : day, hhmm);
}

/** One step on a given date (a weekend moves back to Friday), at its story instant. */
function onDay<R>(run: Run, date: string, hhmm: string, work: (now: Date) => Promise<R>) {
  let day = date;
  while (!isWorkingDay(day)) day = addDays(day, -1);
  const now = run.ctx.clock.at(day, hhmm);
  return atStoryTime(now, () => work(now));
}

/** One step at its story instant: the process clock reads it, and `now` is passed where taken. */
function at<R>(run: Run, offset: number, hhmm: string, work: (now: Date) => Promise<R>) {
  const now = instant(run, offset, hhmm);
  return atStoryTime(now, () => work(now));
}

const candidateActor = (ctx: StoryContext, userId: string, joiner: Joiner): Promise<Actor> =>
  loadActor(ctx.db, {
    orgId: ctx.orgId,
    userId,
    // Roles as of the story's today (the candidate role starts on the story day they signed up).
    on: ctx.today,
    request: { ipAddress: `10.88.${joiner.n % 250}.${(hashOf(joiner.phone) % 200) + 20}` },
  });

/** 1-3: the seat, the requisition (approved) and the published opening. */
async function openingFor(run: Run): Promise<string> {
  const { ctx, tally, joiner, j } = run;
  const member: CastMember = {
    key: joiner.key,
    ref: joiner.ref,
    name: `the ${joiner.seat.title} seat`,
    gender: joiner.gender,
    dob: joiner.dob,
    joined: dayOf(j, -70),
    seat: joiner.seat,
    bandAt: 0.5,
  };
  const seatId = await step('the seat', () =>
    at(run, -70, '09:30', () => ensureVacantSeat(ctx, tally, member)),
  );
  if (!seatId) refuse('the seat', 'it could not be made (see the line above)');

  let requisition = await requisitionOf(ctx, joiner.justification);
  if (!requisition) {
    await step('the requisition', () =>
      at(run, -70, '11:00', async () => {
        const band = await ctx.as(HR, (s) => salaryBandFor(s, joiner.seat.grade, j));
        if (!band) throw new Error(`no salary band for ${joiner.seat.grade}`);
        // The Engineering joiner's requisition is the Engineering manager's own, so their hiring
        // figures (WP-19) have a filled seat to count.
        const manager = joiner.seat.dept === 'ENG' ? await ctx.userId('manager') : null;
        const made = await ctx.as(HR, (s) =>
          createRequisition(s, {
            positionId: seatId,
            ...(manager ? { hiringManagerUserId: manager } : {}),
            reason: 'new_seat',
            budgetMinPaise: band.minPaise.toString(),
            budgetMaxPaise: band.maxPaise.toString(),
            targetJoinDate: j,
            justification: joiner.justification,
          }),
        );
        await ctx.as(HR, (s) => submitRequisition(s, made.id));
      }),
    );
    tally.add('requisitions raised');
    requisition = await requisitionOf(ctx, joiner.justification);
  }
  if (!requisition) refuse('the requisition', 'it is not there after it was raised');
  const requisitionId = requisition.id;
  const view = await ctx.as(HR, (s) => getRequisition(s, requisitionId));
  if (view.state === 'draft')
    await step('submitting the requisition', () =>
      at(run, -70, '11:10', () => ctx.as(HR, (s) => submitRequisition(s, requisitionId))),
    );
  if (view.state === 'draft' || view.state === 'submitted')
    await step('the requisition approval', () =>
      at(run, -69, '15:00', (now) =>
        ctx.approveAll(
          REQUISITION_ENTITY,
          requisitionId,
          [HR_CHECKER, 'director', 'manager', 'admin'],
          now,
        ),
      ),
    );
  const state = (await ctx.as(HR, (s) => getRequisition(s, requisitionId))).state;
  // Filled (or closed) once the person is hired: a later run finds it so.
  if (!['approved', 'filled', 'closed'].includes(state))
    refuse('the requisition', `it is ${state}`);

  let opening = await openingOf(ctx, requisitionId);
  if (!opening) {
    if (state !== 'approved') refuse('the opening', `the requisition is ${state}`);
    await step('the opening', () =>
      at(run, -66, '10:00', async () => {
        const templates = await ctx.as(HR, (s) => listJdTemplates(s));
        let versionId = templates.find((t) => t.name === joiner.jdTemplate.name)?.latest?.id;
        if (!versionId) {
          const made = await ctx.as(HR, (s) =>
            createJdTemplate(s, { ...joiner.jdTemplate, designationId: null }),
          );
          versionId = made.latest?.id;
        }
        await ctx.as(HR, (s) =>
          createOpening(s, {
            requisitionId,
            jd: versionId
              ? { source: 'template', templateVersionId: versionId }
              : { source: 'position' },
          }),
        );
      }),
    );
    opening = await openingOf(ctx, requisitionId);
  }
  if (!opening) refuse('the opening', 'it is not there after it was made');
  const openingId = opening.id;
  if (opening.status === 'draft' || opening.status === 'unpublished') {
    const place = await locationOf(ctx, joiner.seat.location);
    await step('publishing the opening', () =>
      at(run, -66, '10:30', async () => {
        await ctx.as(HR, (s) =>
          updateOpening(s, openingId, {
            publicTitle: joiner.opening.publicTitle,
            summary: joiner.opening.summary,
            locationId: place?.id ?? null,
            locationLabel: place?.name ?? joiner.seat.location,
            employmentType: 'full_time',
            experienceMinYears: joiner.opening.experienceMinYears,
            experienceMaxYears: joiner.opening.experienceMaxYears,
            keyRequirements: joiner.opening.keyRequirements,
            closesOn: addDays(j, -40),
            showPay: false,
          }),
        );
        await ctx.as(HR, (s) => publishOpening(s, openingId));
        const label = joiner.sharedLink;
        if (label)
          await ctx.as(HR, (s) =>
            createTrackingLink(s, { openingId, sourceTypeKey: 'job_board', label }),
          );
      }),
    );
    tally.add('openings published');
  } else if (opening.status !== 'published' && opening.status !== 'closed')
    refuse('the opening', `it is ${opening.status}`);
  return openingId;
}

/** The candidate's own login, made through the product's sign-up by phone code. */
async function signUp(run: Run): Promise<string> {
  const { ctx, joiner } = run;
  const phone = `+91${joiner.phone}`;
  const [existing] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.orgId, ctx.orgId),
        eq(users.phoneNumber, phone),
        eq(users.userType, 'candidate'),
      ),
    );
  if (existing) return existing.id;
  await step('the sign-up by phone code', () =>
    at(run, -55, '09:10', async () => {
      const env = getEnv();
      const sender = createDemoOtpSender();
      const auth = createAuth({
        db: ctx.db,
        orgId: ctx.orgId,
        baseURL: env.APP_URL,
        secret: env.BETTER_AUTH_SECRET,
        production: env.NODE_ENV === 'production',
        otpSender: sender,
        cipher: getFieldCipher(),
      });
      const base = env.APP_URL.replace(/\/+$/, '');
      const origin = new URL(env.APP_URL).origin;
      const ip = `10.89.${joiner.n % 250}.${(hashOf(phone) % 200) + 20}`;
      const call = async (path: string, body: unknown) => {
        const response = await auth.handler(
          new Request(`${base}/api/auth${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin, 'x-forwarded-for': ip },
            body: JSON.stringify(body),
          }),
        );
        if (!response.ok) throw new Error(`${path} answered ${response.status}`);
      };
      await call('/phone-number/send-otp', { phoneNumber: phone });
      const code = sender.take(phone);
      if (!code) throw new Error('no phone code was made');
      await call('/phone-number/verify', { phoneNumber: phone, code });
    }),
  );
  run.tally.add('candidate logins made');
  const [made] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.orgId, ctx.orgId), eq(users.phoneNumber, phone)));
  if (!made) refuse('the sign-up by phone code', 'no login was made');
  return made.id;
}

/** 4: the application with a resume, screening, the interview, both scorecards and the decision. */
async function applied(run: Run, openingId: string) {
  const { ctx, tally, joiner, deps } = run;
  let app = await applicationOf(ctx, openingId, joiner.name);
  if (!app) {
    const userId = await signUp(run);
    const candidate = await candidateActor(ctx, userId, joiner);
    const [opening] = await ctx.db
      .select({ slug: jobOpenings.slug })
      .from(jobOpenings)
      .where(eq(jobOpenings.id, openingId));
    if (!opening?.slug) refuse('the application', 'the opening has no public address');
    // A resume an earlier, unfinished run stored and no application used is used again.
    const [unused] = await ctx.db
      .select({ id: documents.id })
      .from(documents)
      .leftJoin(applications, eq(applications.resumeDocumentId, documents.id))
      .where(
        and(
          eq(documents.orgId, ctx.orgId),
          eq(documents.subjectUserId, userId),
          eq(documents.ownerEntityType, RESUME_OWNER_TYPE),
          eq(documents.status, 'active'),
          isNull(applications.id),
        ),
      );
    await step('the application', () =>
      at(run, -55, '09:30', async () => {
        const resumeId =
          unused?.id ??
          (await withScope(ctx.db, candidate, async (s) => {
            const { document } = await storeDocument(
              s,
              {
                // an invented candidate's own resume: named explicitly, because a file stored with no source is the system's.
                source: 'upload',
                typeKey: 'resume',
                ownerEntityType: RESUME_OWNER_TYPE,
                ownerEntityId: userId,
                subjectUserId: userId,
                title: 'Resume',
                fileName: 'resume.pdf',
                mediaType: 'application/pdf',
                bytes: demoPdf('resume', joiner.name),
              },
              deps,
            );
            return document.id;
          }));
        await submitApplication(ctx.db, candidate, {
          slug: opening.slug!,
          fullName: joiner.name,
          email: `${joiner.first}.candidate@example.test`,
          ...joiner.application,
          resumeDocumentId: resumeId,
          consentAccepted: true,
          consentVersion: APPLICATION_CONSENT.version,
        } as SubmitApplicationInput);
      }),
    );
    tally.add('candidates applied');
    app = await applicationOf(ctx, openingId, joiner.name);
  }
  if (!app?.candidateUserId) refuse('the application', 'it is not there after applying');
  const applicationId = app.id;

  if (app.status === 'new')
    await step('screening', () =>
      at(run, -52, '11:00', () =>
        ctx.as(HR, (s) => moveApplication(s, { applicationId, toKind: 'screening' })),
      ),
    );

  let [interview] = await ctx.db
    .select({ id: interviews.id, snapshot: interviews.scorecardSnapshot })
    .from(interviews)
    .where(eq(interviews.applicationId, applicationId));
  if (!interview && ['new', 'screening'].includes(app.status)) {
    const panel = [
      { userId: await ctx.userId('interviewer'), isLead: true },
      { userId: await ctx.userId('manager'), isLead: false },
    ];
    await step('scheduling the interview', () =>
      at(run, -50, '12:00', async () => {
        const result = await ctx.as(HR, (s) =>
          scheduleInterview(s, {
            applicationId,
            roundName: 'Technical interview',
            date: dayOf(run.j, -46),
            time: '11:00',
            durationMinutes: 45,
            mode: 'video',
            videoLink: 'https://meet.example.test/demo-interview',
            panel,
            acknowledgeConflicts: true,
          }),
        );
        if (!result.done) throw new Error('the interview clashed with another one');
      }),
    );
    tally.add('interviews held');
    [interview] = await ctx.db
      .select({ id: interviews.id, snapshot: interviews.scorecardSnapshot })
      .from(interviews)
      .where(eq(interviews.applicationId, applicationId));
  }
  if (!interview) refuse('the interview', 'none is scheduled');
  const interviewId = interview.id;
  const snapshot = interview.snapshot as {
    scaleMin: number;
    scaleMax: number;
    competencies: { key: string }[];
  } | null;
  if (!snapshot) refuse('the scorecards', 'the interview has no scorecard template');
  for (const [i, [key, note]] of (
    [
      ['interviewer', 'Clear on the basics and on safety; explained a real fault calmly.'],
      ['manager', 'Practical and careful; asked good questions about the site.'],
    ] as const
  ).entries()) {
    const userId = await ctx.userId(key);
    const [card] = await ctx.db
      .select({ status: interviewScorecards.status })
      .from(interviewScorecards)
      .where(
        and(
          eq(interviewScorecards.interviewId, interviewId),
          eq(interviewScorecards.interviewerUserId, userId),
        ),
      );
    if (card?.status === 'submitted') continue;
    const rating = Math.max(snapshot.scaleMin, snapshot.scaleMax - 1);
    await step(`the scorecard of ${key}`, () =>
      at(run, -46, i === 0 ? '14:00' : '16:00', () =>
        ctx.as(key, (s) =>
          submitScorecard(s, {
            interviewId,
            ratings: Object.fromEntries(
              snapshot.competencies.map((c) => [c.key, { rating, note }]),
            ),
            recommendation: 'hire',
            summary: `${note} Recommend hire.`,
          }),
        ),
      ),
    );
    tally.add('scorecards submitted');
  }

  const status = (await applicationOf(ctx, openingId, joiner.name))?.status;
  if (status === 'interview') {
    const [pending] = await ctx.db
      .select({ id: hiringDecisions.id })
      .from(hiringDecisions)
      .where(
        and(
          eq(hiringDecisions.applicationId, applicationId),
          eq(hiringDecisions.status, 'pending'),
        ),
      );
    let decisionId = pending?.id;
    if (!decisionId) {
      const made = await step('the hire decision', () =>
        at(run, -44, '10:00', () =>
          ctx.as(HR, (s) =>
            proposeDecision(s, {
              applicationId,
              decision: 'hire',
              rationale:
                'Both interviewers recommend hire; sound basics and a careful approach to safety.',
            }),
          ),
        ),
      );
      decisionId = made.id;
    }
    const id = decisionId;
    await step('the hire decision approval', () =>
      at(run, -44, '15:00', (now) =>
        ctx.approveAll(DECISION_ENTITY, id, [HR_CHECKER, 'director'], now),
      ),
    );
    tally.add('hire decisions approved');
  }
  return { applicationId, candidateUserId: app.candidateUserId };
}

/** 4 (end): the offer saved, approved, its letter drawn, sent and accepted by the candidate. */
async function offered(run: Run, applicationId: string, candidateUserId: string) {
  const { ctx, tally, joiner, j, deps } = run;
  let offer = await offerOf(ctx, applicationId);
  if (!offer) {
    const status = (
      await ctx.db
        .select({ status: applications.status })
        .from(applications)
        .where(eq(applications.id, applicationId))
    )[0]?.status;
    if (status !== 'offer') refuse('the offer', `the application is at ${status ?? 'nothing'}`);
    const place = await locationOf(ctx, joiner.seat.location);
    await step('the offer', () =>
      at(run, -42, '10:00', async () => {
        const band = await ctx.as(HR, (s) => salaryBandFor(s, joiner.seat.grade, j));
        if (!band) throw new Error(`no salary band for ${joiner.seat.grade}`);
        const middle = (band.minPaise + band.maxPaise) / 2n;
        await ctx.as(HR, (s) =>
          saveProposal(s, applicationId, {
            annualPay: ((middle / 100_000n) * 100_000n).toString(),
            joiningDate: j,
            locationId: place?.id ?? null,
          }),
        );
        await ctx.as(HR, (s) => submitProposal(s, applicationId));
      }),
    );
    tally.add('offers proposed');
    offer = await offerOf(ctx, applicationId);
  }
  if (!offer?.version) refuse('the offer', 'it is not there after it was saved');
  const offerId = offer.id;
  if (offer.state === 'draft')
    await step('submitting the offer', () =>
      at(run, -42, '10:30', () => ctx.as(HR, (s) => submitProposal(s, applicationId))),
    );
  offer = await offerOf(ctx, applicationId);
  if (offer?.state === 'pending_approval' && offer.version) {
    const versionId = offer.version.id;
    await step('the offer approval', () =>
      at(run, -42, '16:00', (now) =>
        ctx.approveAll('offers.offer_version', versionId, [HR_CHECKER, 'director'], now),
      ),
    );
    offer = await offerOf(ctx, applicationId);
  }
  if (offer?.state === 'approved' && offer.version?.letterState !== 'ready') {
    const renderer = await run.render();
    if (!renderer) {
      tally.add('offer letters waiting for the worker');
      throw new Waiting(WAITING_NOTE);
    }
    // The sweep runs at the real time (it stores the PDF); the letter is dated the story's day.
    await runLetterSweep(ctx.db, { renderer, now: () => instant(run, -41, '10:00') });
    offer = await offerOf(ctx, applicationId);
    if (offer?.version?.letterState !== 'ready')
      refuse('the offer letter', `it is ${offer?.version?.letterState ?? 'missing'}`);
  }
  if (offer?.state === 'approved') {
    await step('sending the offer', () =>
      at(run, -40, '11:00', () => ctx.as(HR, (s) => sendOffer(s, offerId, deps))),
    );
    tally.add('offers sent');
    offer = await offerOf(ctx, applicationId);
  }
  if (offer?.state === 'sent') {
    await step('accepting the offer', () =>
      at(run, -38, '19:30', async () => {
        const candidate = await candidateActor(ctx, candidateUserId, joiner);
        await acceptOffer(
          ctx.db,
          candidate,
          { offerId, method: 'typed', typedName: joiner.name, consentAccepted: true },
          deps,
        );
      }),
    );
    tally.add('offers accepted');
    offer = await offerOf(ctx, applicationId);
  }
  if (offer?.state !== 'accepted') refuse('the offer', `it is ${offer?.state ?? 'missing'}`);
}

// ------------------------------------------------------------------------------------- onboarding

type ItemView = { key: string; kind: 'document' | 'section'; status: string };

async function caseItems(ctx: StoryContext, candidate: Actor): Promise<ItemView[]> {
  const view = await getMyCase(ctx.db, candidate);
  if (!view) refuse('the onboarding case', 'the candidate has none');
  return view.steps.flatMap((s) => s.items);
}

const OPEN = ['not_started', 'in_progress', 'rejected'];
const FORM_KEYS = Object.values(FORM_ITEM_KEYS);

/** 5: every section and document filled in by the candidate, on the days a person would. */
async function candidateFillsIn(run: Run, candidate: Actor) {
  const { ctx, tally, joiner, deps } = run;
  const ids = identifiers(joiner);
  const sectionData = async (key: string): Promise<unknown> => {
    const read = async <T>(k: string) => (await getMySection(ctx.db, candidate, k)).data as T;
    switch (key) {
      case 'personal':
        return {
          dateOfBirth: joiner.dob,
          gender: joiner.gender,
          maritalStatus: 'single',
          nationality: 'Indian',
          personalEmail: `${joiner.first}.candidate@example.test`,
          firstJob: joiner.firstJob,
        };
      case 'address':
        return { current: joiner.address, sameAsCurrent: true };
      case 'emergency':
        return { rows: [{ ...joiner.emergency, priority: 1 }] };
      case 'family':
        return {
          rows: [
            {
              relation: 'Father',
              fullName: joiner.father.name,
              dateOfBirth: joiner.father.dob,
              isDependent: false,
              occupation: joiner.father.occupation,
            },
            {
              relation: 'Mother',
              fullName: joiner.mother.name,
              dateOfBirth: joiner.mother.dob,
              isDependent: true,
              occupation: joiner.mother.occupation,
            },
          ],
        };
      case 'education':
        return { rows: joiner.education };
      case 'experience':
        return {
          rows: joiner.experience.map((row) => ({
            ...row,
            fromDate: addDays(run.j, -1470),
            toDate: addDays(run.j, -70),
          })),
        };
      case 'references':
        return {
          rows: joiner.references.map((r) => ({ ...r, email: null })),
        };
      case 'identity':
        return { aadhaarConsent: true, aadhaar: ids.aadhaar, pan: ids.pan };
      case 'bank':
        return {
          accountHolderName: joiner.name,
          bankName: 'Demo Bank (invented)',
          branch: 'Demo branch',
          ifsc: ids.ifsc,
          accountType: 'savings',
          accountNumber: ids.bank,
        };
      case 'declarations':
        return {
          health: { hasItems: false, details: null },
          legal: { hasItems: false, details: null },
        };
      case 'consents': {
        const { consents } = await read<{ consents: { kind: string }[] }>('consents');
        return { accept: consents.map((c) => c.kind) };
      }
      case 'tax': {
        const tax = await read<{
          defaultRegime: string | null;
          regimes: string[];
          joinsMidYear: boolean;
        }>('tax');
        const regime = tax.defaultRegime ?? tax.regimes[0];
        if (!regime) throw new Error('no tax regime is in force');
        const previous = tax.joinsMidYear && !joiner.firstJob;
        return {
          regime,
          heads: {},
          hasPreviousEmployer: tax.joinsMidYear ? previous : null,
          previous: previous
            ? {
                employerName: joiner.experience[0]?.employer ?? null,
                income: '3600000',
                taxDeducted: '0',
              }
            : null,
        };
      }
      case 'insurance': {
        const mother = await motherOf(read);
        return { coverSelf: true, coveredFamilyIds: [], nomineeFamilyId: mother };
      }
      case 'pf_declaration':
        return {
          relativeName: joiner.father.name,
          relativeRelation: 'father',
          previousMember: false,
          internationalWorker: false,
        };
      case 'pf_nomination':
        return { nominees: [{ familyId: await motherOf(read), shareBp: 10_000 }], pension: [] };
      case 'gratuity_nomination':
        return { nominees: [{ familyId: await motherOf(read), shareBp: 10_000 }] };
      case 'esi_declaration':
        return { previousEmployer: joiner.experience[0]?.employer ?? null, members: [] };
      default:
        throw new Error(`no invented data for the section ${key}`);
    }
  };

  // The order a person goes through the steps, each on its own evening.
  const plan: [string[], number, string][] = [
    [['personal'], -36, '19:00'],
    [['address', 'emergency'], -34, '19:30'],
    [['family', 'education', 'experience', 'references'], -33, '20:00'],
    [['identity', 'bank'], -30, '19:00'],
    [['declarations', 'consents'], -29, '19:00'],
    [['pf_declaration', 'pf_nomination', 'gratuity_nomination', 'esi_declaration'], -24, '19:00'],
    [['tax', 'insurance'], -23, '19:00'],
  ];
  for (const [keys, offset, hhmm] of plan) {
    for (const key of keys) {
      // Read again each time: the first-job answer adds sections and documents.
      const item = (await caseItems(ctx, candidate)).find((i) => i.key === key);
      if (!item || !OPEN.includes(item.status)) continue;
      const isForm = FORM_KEYS.includes(key);
      // Statutory forms are filled in here and filed signed on paper by HR (they are not sent here).
      if (isForm && item.status === 'in_progress') continue;
      await step(`the ${key} step`, () =>
        at(run, offset, hhmm, async () => {
          if (item.status !== 'in_progress')
            await saveMySection(ctx.db, candidate, key, await sectionData(key));
          if (!isForm) await submitMyItem(ctx.db, candidate, key);
        }),
      );
      tally.add('onboarding steps filled in');
    }
  }

  // The documents, uploaded one after another on one evening.
  const docs = (await caseItems(ctx, candidate)).filter(
    (i) => i.kind === 'document' && OPEN.includes(i.status),
  );
  for (const [i, doc] of docs.entries()) {
    const time = timeOf(18, i, 3);
    await step(`the document ${doc.key}`, () =>
      at(run, -27, time, async () => {
        const detail = await getMyDocumentItem(ctx.db, candidate, doc.key);
        if (detail.files.length === 0 || doc.status === 'rejected') {
          const file = fileFor(detail.type.allowedMediaTypes, detail.item.label, joiner);
          if (!file)
            throw new Error(`no invented file fits ${detail.type.allowedMediaTypes.join(', ')}`);
          const ticket = await requestMyUpload(
            ctx.db,
            candidate,
            doc.key,
            { fileName: file.fileName, mediaType: file.mediaType, sizeBytes: file.bytes.length },
            deps,
          );
          await putToSignedUrl(ticket, file.bytes);
          await completeMyUpload(ctx.db, candidate, doc.key, ticket.intentId, deps);
        }
        await submitMyItem(ctx.db, candidate, doc.key);
      }),
    );
    tally.add('onboarding documents uploaded');
  }
}

async function motherOf(read: <T>(key: string) => Promise<T>): Promise<string> {
  const { rows } = await read<{ rows: { id: string; relation: string }[] }>('family');
  const mother = rows.find((r) => r.relation === 'Mother') ?? rows[0];
  if (!mother) throw new Error('the family list is empty');
  return mother.id;
}

/** 5 (desk): the statutory forms filed on paper by HR, then every item accepted by someone else. */
async function deskChecks(run: Run, caseId: string) {
  const { ctx, tally, joiner, deps } = run;
  const items = async () => (await ctx.as(HR_CHECKER, (s) => getCaseView(s, caseId))).items;

  // HR met the candidate with the declarations on paper: the scan is filed against each form.
  for (const [i, item] of (await items())
    .filter((it) => FORM_KEYS.includes(it.key) && OPEN.includes(it.status))
    .entries()) {
    const kind = Object.entries(FORM_ITEM_KEYS).find(([, key]) => key === item.key)![0] as FormKind;
    await step(`the paper ${kind} form`, () =>
      at(run, -16, timeOf(11, i), async () => {
        const type = await ctx.as(HR, (s) => assistedUploadType(s, caseId, item.key));
        const file = fileFor(type.allowedMediaTypes, `${type.name} (signed on paper)`, joiner);
        if (!file) throw new Error(`no invented file fits ${type.allowedMediaTypes.join(', ')}`);
        const ticket = await ctx.as(HR, (s) =>
          assistedRequestUpload(
            s,
            caseId,
            item.key,
            { fileName: file.fileName, mediaType: file.mediaType, sizeBytes: file.bytes.length },
            deps,
          ),
        );
        await putToSignedUrl(ticket, file.bytes);
        await ctx.as(HR, (s) => assistedCompleteUpload(s, caseId, item.key, ticket.intentId, deps));
        await ctx.as(HR, (s) => assistedRecordPaperForm(s, caseId, kind));
      }),
    );
    tally.add('paper forms filed');
  }

  // The desk: sections first, then the documents (originals seen at the office), the forms last.
  const waiting = (await items()).filter((it) => it.status === 'submitted');
  const order = [
    ...waiting.filter((it) => it.kind === 'section' && !FORM_KEYS.includes(it.key)),
    ...waiting.filter((it) => it.kind === 'document'),
    ...waiting.filter((it) => FORM_KEYS.includes(it.key)),
  ];
  for (const [i, item] of order.entries()) {
    const offset = item.kind === 'document' ? -11 : FORM_KEYS.includes(item.key) ? -6 : -14;
    const time = timeOf(11, i, 4);
    await step(`checking ${item.key}`, () =>
      at(run, offset, time, async () => {
        if (item.originalRequired && !item.originalSeenAt)
          await ctx.as(HR, (s) => markOriginalSeen(s, caseId, item.key));
        await ctx.as(HR_CHECKER, (s) => decideItem(s, caseId, item.key, { decision: 'accept' }));
      }),
    );
    tally.add('onboarding items accepted');
  }
  const [kase] = await ctx.db
    .select({ status: onboardingCases.status })
    .from(onboardingCases)
    .where(eq(onboardingCases.id, caseId));
  if (kase?.status !== 'verified')
    refuse('the onboarding case', `it is ${kase?.status ?? 'missing'} after the desk`);
}

// --------------------------------------------------------------------------------------- joining

/** The undertakings the person has not asked to be drawn yet are asked for (the worker draws them). */
async function askForUndertakings(run: Run, actor: Actor, offset: number, hhmm: string) {
  const { ctx } = run;
  const { policies } = await withScope(ctx.db, actor, (s) => listMyAcknowledgements(s));
  for (const policy of policies) {
    if (policy.kind !== 'undertaking' || policy.status !== 'requested' || policy.preparing)
      continue;
    await step(`asking for the undertaking ${policy.policyKey}`, () =>
      at(run, offset, hhmm, () =>
        withScope(ctx.db, actor, (s) =>
          prepareUndertaking(s, { ackId: policy.id, disclosure: null }),
        ),
      ),
    );
  }
}

/** The joiner's policies (before joining as the candidate, after joining as the employee). */
async function signPolicies(
  run: Run,
  actor: Actor,
  timing: 'before_joining' | 'after_joining',
  offset: number,
) {
  const { ctx, tally, joiner, deps } = run;
  const unsigned = async () =>
    (await withScope(ctx.db, actor, (s) => listMyAcknowledgements(s))).policies.filter(
      (p) => p.timing === timing && p.status !== 'signed',
    );
  let open = await unsigned();
  if (open.length === 0) return;
  if (open.some((p) => p.kind === 'undertaking' && p.status === 'requested')) {
    await askForUndertakings(run, actor, offset, '07:30');
    const renderer = await run.render();
    if (!renderer) {
      tally.add('undertakings waiting for the worker');
      throw new Waiting(UNDERTAKINGS_NOTE);
    }
    // The sweep runs at the real time (it stores the PDFs); the copies are dated the story's day.
    await runUndertakingSweep(ctx.db, { renderer, now: () => instant(run, offset, '08:00') });
    open = await unsigned();
    const notReady = open.find((p) => p.kind === 'undertaking' && p.status === 'requested');
    if (notReady) refuse(`the undertaking ${notReady.policyKey}`, 'it was not drawn');
  }
  for (const [i, policy] of open.entries()) {
    await step(`signing ${policy.policyKey}`, () =>
      at(run, offset, timeOf(19, i, 4), () =>
        withScope(ctx.db, actor, async (s) => {
          await openAcknowledgement(s, policy.id, deps);
          await signAcknowledgement(
            s,
            {
              ackId: policy.id,
              signature: { method: 'typed', typedName: joiner.name, consentAccepted: true },
            },
            deps,
          );
        }),
      ),
    );
    tally.add('policies signed');
  }
}

type Task = Awaited<ReturnType<typeof tasksOf>>[number];

/*
 * The joining tasks. The seeded templates (joining seed: laptop, email account, SIM card, identity
 * card, desk or protective equipment, induction, team introduction, first-week goals, buddy welcome,
 * bringing the originals) are all due between three days before the joining day and the day itself;
 * none is due after it, and the plan templates are a first-day and first-week agenda, not tasks. So
 * every task is done by its owner on its due date (the working day before, for a weekend), and the
 * new joiner keeps at most ONE open: a task that does not block the conversion whose due date is one
 * to seven days before the story's today (`OPEN_TASK_LATE`, wide enough for every weekday; the
 * reporting manager's first-week goals first, then the team introduction, then any other), so it
 * reads "a few days overdue". With the joining day about a
 * month back (or moved to the first open day of the entity) no due date is that recent, and then no
 * task stays open: one a month late would only read as neglect. A task kept open on one run that is
 * more than seven days overdue on a later run is done then, three days after it was due.
 */
function keptOpen(run: Run, tasks: readonly Task[]): string | null {
  if (!run.joiner.leaveOpen) return null;
  const rank = (t: Task) =>
    t.key === 'first_week_plan' ? 0 : t.key === 'team_introduction' ? 1 : 2;
  const fits = tasks
    .filter(
      (t) =>
        t.status === 'open' &&
        !t.blocksConversion &&
        t.ownerKind !== 'joiner' &&
        taskMayStayOpen(t.dueDate, run.ctx.today),
    )
    .sort((a, b) => rank(a) - rank(b));
  return fits[0]?.id ?? null;
}

/** Before the conversion: every open task but the one kept open, by its owner, on its due date. */
async function tasksBeforeJoining(run: Run, joiningId: string, candidate: Actor) {
  const tasks = await tasksOf(run.ctx, joiningId);
  const keep = keptOpen(run, tasks);
  let early = 0;
  let onTheDay = 0;
  for (const task of tasks) {
    if (task.status !== 'open' || task.id === keep) continue;
    const day = task.dueDate < run.j ? task.dueDate : run.j;
    // On the joining day itself, before the joining report (09:30).
    const hhmm = day === run.j ? timeOf(9, onTheDay++, 4) : timeOf(11, early++);
    await closeTask(run, task, candidate, day, hhmm);
  }
}

/** After joining: a task left open that is now more than seven days overdue is done (late). */
async function overdueTasks(run: Run, joiningId: string, candidate: Actor) {
  const limit = addDays(run.ctx.today, -OPEN_TASK_LATE.to);
  const late = (await tasksOf(run.ctx, joiningId)).filter(
    (t) => t.status === 'open' && t.dueDate < limit,
  );
  for (const [i, task] of late.entries())
    await closeTask(run, task, candidate, addDays(task.dueDate, 3), timeOf(16, i, 10));
}

/** A joining task closed by its owner: the role's login, the assignee, the joiner, else HR. */
async function closeTask(run: Run, task: Task, actor: Actor, date: string, hhmm: string) {
  const { ctx, tally } = run;
  const roleLogin: Record<string, string> = {
    it_support: 'itsupport',
    office_admin: 'officeadmin',
  };
  const note = 'Done (demo story).';
  await step(`the task ${task.key}`, () =>
    onDay(run, date, hhmm, async () => {
      if (task.ownerKind === 'joiner') {
        await withScope(ctx.db, actor, (s) => completeMyTask(s, task.id));
        return;
      }
      const login = task.ownerRoleKey ? roleLogin[task.ownerRoleKey] : undefined;
      if (task.ownerKind === 'role' && login && (await ctx.hasUser(login))) {
        await ctx.as(login, (s) => completeTask(s, task.id, { note }));
        return;
      }
      if (task.assigneeUserId) {
        const [assignee] = await ctx.db
          .select({ userType: users.userType, status: users.status })
          .from(users)
          .where(eq(users.id, task.assigneeUserId));
        if (assignee?.userType === 'staff' && assignee.status === 'active') {
          await ctx.asUser(task.assigneeUserId, (s) => completeTask(s, task.id, { note }));
          return;
        }
      }
      await ctx.as(HR, (s) => completeTask(s, task.id, { note }));
    }),
  );
  tally.add('joining tasks done');
}

/** 6: the joining day: report, conversion, pay; the tasks before it and after. */
async function joined(run: Run, applicationId: string, candidate: Actor) {
  const { ctx, tally, joiner, deps } = run;
  let joining = await joiningOf(ctx, applicationId);
  if (!joining) {
    await step('opening the joining', () =>
      at(run, -37, '10:00', () => ctx.as(HR, (s) => openJoining(s, applicationId))),
    );
    joining = await joiningOf(ctx, applicationId);
  }
  if (!joining) refuse('the joining', 'it was not opened');
  const joiningId = joining.id;

  if (joining.status === 'preparing') {
    await signPolicies(run, candidate, 'before_joining', -5);

    // Every task by its owner on its due date; the new joiner may keep one open (see `keptOpen`).
    await tasksBeforeJoining(run, joiningId, candidate);

    const [report] = await ctx.db
      .select({ signState: joiningReports.signState, confirmedAt: joiningReports.confirmedAt })
      .from(joiningReports)
      .where(eq(joiningReports.joiningId, joiningId));
    if (!report) {
      const place =
        (joining.facts as { locationName?: string | null }).locationName ?? 'Site office';
      await step('recording the joining report', () =>
        at(run, 0, '09:30', () =>
          ctx.as(HR, (s) =>
            recordJoiningReport(
              s,
              joiningId,
              { reportedDate: run.j, reportedTime: '09:30', place },
              deps,
            ),
          ),
        ),
      );
    }
    if (report?.signState !== 'signed')
      await step('signing the joining report', () =>
        at(run, 0, '09:45', () =>
          withScope(ctx.db, candidate, (s) =>
            signJoiningReport(
              s,
              { signature: { method: 'typed', typedName: joiner.name, consentAccepted: true } },
              deps,
            ),
          ),
        ),
      );
    if (!report?.confirmedAt)
      await step('confirming the joining report', () =>
        at(run, 0, '10:00', () => ctx.as(HR_CHECKER, (s) => confirmJoiningReport(s, joiningId))),
      );

    const [pending] = await ctx.db
      .select({ id: joiningConversions.id })
      .from(joiningConversions)
      .where(
        and(eq(joiningConversions.joiningId, joiningId), eq(joiningConversions.status, 'pending')),
      );
    let conversionId = pending?.id;
    if (!conversionId) {
      const made = await step('preparing the conversion', () =>
        at(run, 0, '11:00', () =>
          ctx.as(HR, (s) =>
            prepareConversion(s, joiningId, {
              workEmail: `${joiner.first}.${joiner.surname}@${DEMO_DOMAIN}`,
              employmentType: 'permanent',
              contribution: {
                mode: 'propose',
                pfMember: true,
                pfRestrictToCeiling: true,
                pfEpsMember: true,
              },
            }),
          ),
        ),
      );
      conversionId = made.conversionId;
    }
    const id = conversionId;
    await step('approving the conversion', () =>
      at(run, 0, '12:00', (now) =>
        ctx.approveAll(CONVERSION_APPROVAL, id, [HR_CHECKER, 'admin'], now),
      ),
    );
    joining = await joiningOf(ctx, applicationId);
    if (joining?.status !== 'joined' || !joining.employmentId)
      refuse('the conversion', `the joining is ${joining?.status ?? 'missing'} after its approval`);
    tally.add('joiners converted');
  }
  if (joining.status !== 'joined' || !joining.employmentId)
    refuse('the joining', `it is ${joining.status}`);
  const employmentId = joining.employmentId;

  // Pay and the contribution settings the conversion proposed, approved by a person who did neither.
  const pay = await ctx.db
    .select({ id: payAssignments.id })
    .from(payAssignments)
    .where(
      and(eq(payAssignments.employmentId, employmentId), eq(payAssignments.status, 'pending')),
    );
  for (const row of pay) {
    await step('approving the pay', () =>
      at(run, 0, '15:00', (now) =>
        ctx.approveAll(PAY_ASSIGNMENT, row.id, ['payroll', 'director', HR, HR_CHECKER], now),
      ),
    );
    tally.add('pay approved');
  }
  const settings = await ctx.db
    .select({ id: contributionSettings.id })
    .from(contributionSettings)
    .where(
      and(
        eq(contributionSettings.employmentId, employmentId),
        eq(contributionSettings.status, 'pending'),
      ),
    );
  for (const row of settings)
    await step('approving the contribution settings', () =>
      at(run, 0, '15:10', (now) =>
        ctx.approveAll(CONTRIBUTION_SETTING, row.id, ['payroll', 'director', HR, HR_CHECKER], now),
      ),
    );

  // The UAN arrives from the provident fund office after joining (a first-time member has none):
  // HR records it, a second HR person approves; the PF return needs one for every member.
  const [uan] = await ctx.db
    .select({ id: personIdentifiers.id })
    .from(personIdentifiers)
    .where(
      and(eq(personIdentifiers.personId, joining.personId), eq(personIdentifiers.kind, 'uan')),
    );
  if (!uan) {
    const value = `100000004${String(JOINERS.indexOf(joiner) + 1).padStart(3, '0')}`;
    await step('recording the UAN', () =>
      at(run, 1, '11:00', async (now) => {
        const proposal = await ctx.as(HR, (s) =>
          proposeIdentifier(s, joining.personId, { kind: 'uan', value, effectiveFrom: run.j }),
        );
        await ctx.approve(proposal.approvalRequestId, HR_CHECKER, now);
      }),
    );
    tally.add('UANs recorded');
  }

  // The employee's own login (made by the conversion) signs the policies asked after joining.
  const [person] = await ctx.db
    .select({ userId: people.userId })
    .from(people)
    .where(eq(people.id, joining.personId));
  if (person?.userId) {
    const employee = await loadActor(ctx.db, {
      orgId: ctx.orgId,
      userId: person.userId,
      on: ctx.today,
    });
    await signPolicies(run, employee, 'after_joining', 2);
  }

  await overdueTasks(run, joiningId, candidate);
}

async function storyline(first: Run) {
  const { ctx, joiner } = first;
  const openingId = await openingFor(first);
  const { applicationId, candidateUserId } = await applied(first, openingId);
  // Recorded on an earlier release: nothing more happens to them.
  if (joiner.noShow && (await offerOf(ctx, applicationId))?.state === 'did_not_join') return;
  await offered(first, applicationId, candidateUserId);
  // What is done keeps its day; what is still to do follows the joining day the host rule allows.
  const run = await settleJoiningDay(first, applicationId);
  // Nobody to convert or pay: HR records that the day passed.
  if (joiner.noShow) return didNotTurnUp(run, applicationId);
  const candidate = await candidateActor(ctx, candidateUserId, joiner);

  let kase = await caseOf(ctx, applicationId);
  if (!kase) {
    await step('opening the onboarding case', () =>
      at(run, -38, '20:00', () => ctx.as(HR, (s) => startCase(s, applicationId))),
    );
    kase = await caseOf(ctx, applicationId);
  }
  if (!kase) refuse('the onboarding case', 'it was not opened');
  const caseId = kase.id;

  const joining = await joiningOf(ctx, applicationId);
  if (kase.status !== 'verified') {
    if (!joining)
      await step('opening the joining', () =>
        at(run, -37, '10:00', () => ctx.as(HR, (s) => openJoining(s, applicationId))),
      );
    await askForUndertakings(run, candidate, -37, '20:00');
    await candidateFillsIn(run, candidate);
    await deskChecks(run, caseId);
  }
  await joined(run, applicationId, candidate);
}

async function didNotTurnUp(run: Run, applicationId: string) {
  const { ctx, tally } = run;
  let joining = await joiningOf(ctx, applicationId);
  if (!joining) {
    if (!(await caseOf(ctx, applicationId)))
      await step('opening the onboarding case', () =>
        at(run, -38, '20:00', () => ctx.as(HR, (s) => startCase(s, applicationId))),
      );
    await step('opening the joining', () =>
      at(run, -37, '10:00', () => ctx.as(HR, (s) => openJoining(s, applicationId))),
    );
    joining = await joiningOf(ctx, applicationId);
  }
  if (!joining) refuse('the joining', 'it was not opened');
  if (joining.status !== 'preparing') return;
  const joiningId = joining.id;
  await step('recording that they did not join', () =>
    at(run, 0, '11:00', () =>
      ctx.as(HR, (s) =>
        markDidNotJoin(s, joiningId, {
          reason: 'Did not report this morning and has not answered calls.',
        }),
      ),
    ),
  );
  tally.add('joiners who did not join');
}

export const joinersChapter: Chapter = {
  key: 'joiners',
  // 18755 counted with the joiner who accepts and does not turn up.
  statementBudget: 20_640,
  dependsOn: ['people'],
  order: ['joiners converted', 'candidates applied', 'offers accepted'],
  async run(ctx, tally) {
    let renderer: Awaited<ReturnType<Run['render']>> = null;
    let closeRenderer: (() => Promise<void>) | null = null;
    const render: Run['render'] = async () => {
      if (process.env['DEMO_STORY_RENDER'] !== 'true') return null;
      if (!renderer) {
        const made = createChromiumPdfRenderer();
        renderer = made;
        closeRenderer = () => made.close();
      }
      return renderer;
    };
    const deps: DocumentDeps = { store: realTimeStore() };
    try {
      for (const joiner of JOINERS) {
        try {
          const j = await anchorOf(ctx, joiner);
          if (!j) {
            tally.skip(
              `${joiner.name}: no joining day fits (the grade ${joiner.seat.grade} has no probation months in force)`,
            );
            continue;
          }
          await storyline({ ctx, tally, joiner, j, deps, render });
          if (joiner.key === 'j1') await closeFilled(ctx, tally, joiner);
        } catch (error) {
          if (error instanceof Waiting) tally.note(error.message);
          else if (error instanceof Refused)
            tally.skip(
              `${joiner.name}: ${error.what} was refused (${error.message.slice(0, 200)})`,
            );
          else
            tally.skip(
              `${joiner.name}: ${((error as Error).message ?? String(error)).slice(0, 200)}`,
            );
        }
      }
    } finally {
      if (closeRenderer) await (closeRenderer as () => Promise<void>)();
    }
  },
};

/** The names of the story's joiners (for the chapters that act only on the story's own people). */
export const JOINER_NAMES: readonly string[] = JOINERS.map((j) => j.name);
