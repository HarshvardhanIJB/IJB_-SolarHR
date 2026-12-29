/**
 * What government sources say about the seeded values, read on the date each citation gives.
 *
 * `seed()` lays these over the provenance written beside each value. No value is ever changed here:
 *
 * - confirmed: the primary text was read and states the value → `primary_confirmed`;
 * - differs: the primary text says something else → the value stays, the confidence stays, and the
 *   note starts with "DIFFERS:". A changed value is a new effective-dated version, which the
 *   company's CA decides;
 * - unsettled: the text was read but does not settle the value.
 *
 * `primary_confirmed` is not `verified`: only the CA's sign-off verifies a version. State texts are
 * India Code or department copies and may lag later amendments.
 */
import type { FieldValue } from '../model';
import { stableStringify } from '../serialize';
import { deductionMonths, type CitedFor, type FieldProvenance, type SourceRef } from './provenance';

const READ = '2026-12-25';

type Doc = Required<Omit<SourceRef, 'section' | 'states' | 'says' | 'applies'>>;

const doc = (
  id: string,
  issuer: string,
  title: string,
  number: string,
  date: string,
  url: string,
  accessed: string = READ,
): Doc => ({ id, issuer, title, number, date, url, accessed, kind: 'primary' });

/**
 * The only hosts a confirming citation may sit on, and whose each one is. A copy on a private
 * site is not the primary text, however faithful.
 */
export const OFFICIAL_HOSTS: Readonly<Record<string, string>> = {
  'egazette.gov.in': 'Gazette of India',
  'indiacode.gov.in': 'India Code, Legislative Department, Government of India',
  'labour.maharashtra.gov.in': 'Labour Department, Government of Maharashtra',
  // The Government of India's file store for government websites. The files cited sit in the
  // folders of Maharashtra's Law and Judiciary Department and of the Union Law Ministry.
  'cdnbbsr.s3waas.gov.in': 'Government websites’ file store (S3WaaS), Government of India',
  'dgfasli.gov.in':
    'Directorate General Factory Advice Service and Labour Institutes, Government of India',
  'labour.delhi.gov.in': 'Labour Department, Government of NCT of Delhi',
  'dlwb.delhi.gov.in': 'Delhi Labour Welfare Board',
  'pdunass.epfo.gov.in': 'EPFO’s national training academy',
  'pmvbry-cdn.epfindia.gov.in': 'Employees’ Provident Fund Organisation',
  'www.epfo.gov.in': 'Employees’ Provident Fund Organisation',
  'esic.gov.in': 'Employees’ State Insurance Corporation',
  'wm.incometaxindia.gov.in': 'Income Tax Department',
  'www.incometax.gov.in': 'Income Tax Department, e-filing portal',
  'www.mahagst.gov.in': 'Goods and Services Tax Department, Maharashtra',
  'dpal.karnataka.gov.in': 'Department of Parliamentary Affairs and Legislation, Karnataka',
  'commercialtax.gujarat.gov.in': 'Commercial Tax Department, Gujarat',
  'col.gujarat.gov.in': 'Commissionerate of Labour, Gujarat',
  'glwb.gujarat.gov.in': 'Gujarat Labour Welfare Board',
  'klwb.karnataka.gov.in': 'Karnataka Labour Welfare Board',
  'chennaicorporation.gov.in': 'Greater Chennai Corporation',
  'portal.mcgm.gov.in': 'Municipal Corporation of Greater Mumbai',
};

/** The host of an https address (this package has no URL parser). */
export const hostOf = (url: string): string => url.split('/')[2] ?? '';

/** A department's own page or release: confirms, but is labelled for what it is. */
const summary = (...args: Parameters<typeof doc>): Doc => ({
  ...doc(...args),
  kind: 'official_summary',
});

/** A document and the section, rule or paragraph of it that states the value. */
const at = (d: Doc, section: string): SourceRef => ({ ...d, section });

// ------------------------------------------------------------------ documents

/** The OSH Code as the factory advice directorate publishes it (read for `worker_protection`). */
const OSH_CODE_DGFASLI = doc(
  'osh_code_dgfasli',
  'Parliament of India',
  'Occupational Safety, Health and Working Conditions Code, 2020 (DGFASLI copy)',
  '37 of 2020',
  '2020-09-28',
  'https://dgfasli.gov.in/public/Admin/Cms/AllPdf/650059fbb8f1a9.98699174.pdf',
  '2026-12-27',
);

const MOLE = 'Ministry of Labour and Employment';
const PARLIAMENT = 'Parliament of India';
const CBDT = 'Central Board of Direct Taxes';

const MHCODES = 'https://labour.maharashtra.gov.in/sites/default/files';
const PDUNASS =
  'https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes';
const EGAZETTE = 'https://egazette.gov.in/WriteReadData/2026';
const INDIACODE = 'https://indiacode.gov.in/server/api/core/bitstreams';
const MHLABOUR = 'https://labour.maharashtra.gov.in/sites/default/files/2025-11';

const SS_CODE = doc(
  'ss_code',
  PARLIAMENT,
  'Code on Social Security, 2020 (India Code, as on 21 Nov 2025)',
  '36 of 2020',
  '2020-09-28',
  `${INDIACODE}/0d5654a4-6119-4ef2-98d5-2a2fecd979dc/content`,
  '2026-12-26',
);
const SS_RULES = doc(
  'ss_central_rules',
  MOLE,
  'Social Security (Central) Rules, 2026 (gazette, Maharashtra Labour Department copy)',
  'G.S.R. 344(E)',
  '2026-05-08',
  `${MHCODES}/2026-05/social-security-central-rules-2026.pdf`,
  '2026-12-26',
);
const EPF_2026 = doc(
  'epf_scheme_2026',
  MOLE,
  "Employees' Provident Funds Scheme, 2026",
  'G.S.R. 525(E)',
  '2026-06-29',
  `${PDUNASS}/schemes-2026/epf-scheme-2026.pdf`,
);
const EPS_2026 = doc(
  'eps_scheme_2026',
  MOLE,
  "Employees' Pension Scheme, 2026",
  'G.S.R. 527(E)',
  '2026-06-29',
  `${PDUNASS}/schemes-2026/eps-scheme-2026.pdf`,
);
const EDLI_2026 = doc(
  'edli_scheme_2026',
  MOLE,
  "Employees' Deposit-Linked Insurance Scheme, 2026",
  'G.S.R. 526(E)',
  '2026-06-29',
  `${PDUNASS}/schemes-2026/edli-scheme-2026.pdf`,
);
const SO_5109 = doc(
  'so_5109',
  MOLE,
  'Wage ceiling for Chapter III (copy sent with EPFO circular of 25 Sep 2026)',
  'S.O. 5109(E)',
  '2026-09-17',
  'https://pmvbry-cdn.epfindia.gov.in/wp-content/uploads/2026/09/Wage-Ceiling-Circular-28.09.2026.pdf',
);
const SO_2702 = doc(
  'so_2702',
  MOLE,
  'Wage ceiling for Chapter III',
  'S.O. 2702(E)',
  '2026-05-29',
  `${EGAZETTE}/273002.pdf`,
);
const EPF_1952 = doc(
  'epf_scheme_1952',
  "Employees' Provident Fund Organisation",
  "Employees' Provident Funds Scheme, 1952 (EPFO's consolidated page)",
  'Scheme under Act 19 of 1952',
  '2026-12-24',
  'https://www.epfo.gov.in/employees-provident-funds-scheme/',
);
const EPF_ACT = doc(
  'epf_act_1952',
  "Employees' Provident Fund Organisation",
  "Employees' Provident Funds Act, 1952 (EPFO's consolidated page)",
  '19 of 1952',
  '2026-12-24',
  'https://www.epfo.gov.in/epf-mp-act-1952/',
);
const ESI_RULES = doc(
  'esi_rules_1950',
  MOLE,
  "Employees' State Insurance (Central) Rules, 1950, as on 26 Apr 2024",
  'S.R.O. 212',
  '2024-04-26',
  'https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf',
);
const ESI_REGS_1950 = doc(
  'esi_regulations_1950',
  "Employees' State Insurance Corporation",
  "Employees' State Insurance (General) Regulations, 1950",
  'RS/5/48',
  '1950-10-17',
  'https://esic.gov.in/Tender/ESIReg1950.pdf',
);
const ESI_REGS_2026 = doc(
  'esi_regulations_2026',
  "Employees' State Insurance Corporation",
  "Employees' State Insurance (General) Regulations, 2026",
  'N-12011/1/2026-P&D',
  '2026-11-20',
  `${EGAZETTE}/278125.pdf`,
);
const ESIC_PAGE = summary(
  'esic_contribution_page',
  "Employees' State Insurance Corporation",
  'ESIC: Contribution',
  'Contribution page',
  '2025-04-04',
  'https://esic.gov.in/contribution',
);
const SO_6339 = doc(
  'so_6339',
  MOLE,
  'Wage ceiling for Chapter IV (ESI), in force 21 Nov 2026',
  'S.O. 6339(E)',
  '2026-11-20',
  `${EGAZETTE}/278112.pdf`,
);
const SO_6338 = doc(
  'so_6338',
  MOLE,
  'Exempted employee for Chapter IV (ESI), in force 21 Nov 2026',
  'S.O. 6338(E)',
  '2026-11-20',
  `${EGAZETTE}/278111.pdf`,
);

const WAGES_CODE = doc(
  'code_on_wages',
  PARLIAMENT,
  'Code on Wages, 2019',
  '29 of 2019',
  '2019-08-08',
  `${PDUNASS}/code-on-wages-2019.pdf`,
);
const OSH_CODE = doc(
  'osh_code',
  PARLIAMENT,
  'Occupational Safety, Health and Working Conditions Code, 2020 (Maharashtra Labour Department copy)',
  '37 of 2020',
  '2020-09-28',
  `${MHCODES}/2026-04/the-occupational-safety-health-and-working-conditions-code-2020.pdf`,
  '2026-12-26',
);
const OSH_RULES = doc(
  'osh_central_rules',
  MOLE,
  'OSH and Working Conditions (Central) Rules, 2026 (gazette, Maharashtra Labour Department copy)',
  'G.S.R. 345(E)',
  '2026-05-08',
  `${MHCODES}/2026-05/occupational-safety-health-and-working-conditions-central-rules-2026.pdf`,
  '2026-12-26',
);
const IR_CODE = doc(
  'ir_code',
  PARLIAMENT,
  'Industrial Relations Code, 2020 (Maharashtra Labour Department copy)',
  '35 of 2020',
  '2020-09-28',
  `${MHCODES}/2026-04/the-industrial-relations-code-2020-no-35-of-2020.pdf`,
  '2026-12-26',
);
const SO_4711 = doc(
  'so_4711',
  MOLE,
  'Bonus eligibility wage, deemed in force 21 Nov 2025',
  'S.O. 4711(E)',
  '2026-08-25',
  `${EGAZETTE}/275747.pdf`,
);
const SO_4710 = doc(
  'so_4710',
  MOLE,
  'Bonus calculation wage, deemed in force 21 Nov 2025',
  'S.O. 4710(E)',
  '2026-08-25',
  `${EGAZETTE}/275741.pdf`,
);
const GRATUITY_ACT = doc(
  'gratuity_act_1972',
  PARLIAMENT,
  'Payment of Gratuity Act, 1972 (India Code)',
  '39 of 1972',
  '1972-08-21',
  'https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5',
);
const BONUS_ACT = doc(
  'bonus_act_1965',
  PARLIAMENT,
  'Payment of Bonus Act, 1965 (Maharashtra Labour Department copy)',
  '21 of 1965',
  '1965-09-25',
  `${MHLABOUR}/the_payment_of_bonus_act_1965_0.pdf`,
);
const WAGES_ACT = doc(
  'wages_act_1936',
  PARLIAMENT,
  'Payment of Wages Act, 1936 (Maharashtra Labour Department copy)',
  '4 of 1936',
  '1936-04-23',
  `${MHLABOUR}/the_payment_of_wages_act-1936-english.pdf`,
);
const ART_276 = doc(
  'constitution_60th_amendment',
  PARLIAMENT,
  'Constitution (Sixtieth Amendment) Act, 1988',
  'Sixtieth Amendment',
  '1988-12-20',
  'https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf',
);

// ---- income tax

const IT_HOST = 'https://wm.incometaxindia.gov.in/w/';

/** A section page of the Income-tax Act, 2025 as amended by the Finance Act, 2026. */
const act2025 = (slug: string, page: string, section: string): SourceRef =>
  at(
    doc(
      `it_act_2025_${slug}`,
      PARLIAMENT,
      'Income-tax Act, 2025, as amended by the Finance Act, 2026',
      '30 of 2025',
      '2025-08-21',
      `${IT_HOST}${page}`,
    ),
    section,
  );
/** A section page of the Income-tax Act, 1961 (salary of tax year 2025-26). */
const act1961 = (slug: string, page: string, section: string): SourceRef =>
  at(
    doc(
      `it_act_1961_${slug}`,
      PARLIAMENT,
      'Income-tax Act, 1961',
      '43 of 1961',
      '1961-09-13',
      `${IT_HOST}${page}`,
    ),
    section,
  );
const RULES_2026 = doc(
  'it_rules_2026',
  CBDT,
  'Income-tax Rules, 2026',
  'G.S.R. 198(E)',
  '2026-03-20',
  'https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf',
);
const rule = (section: string): SourceRef => at(RULES_2026, section);
const RATES_2026 = summary(
  'it_dept_rates_2026',
  'Income Tax Department',
  'Tax rates, tax year 2026-27',
  'Tax rates page',
  '2026-10-26',
  `${IT_HOST}%E2%80%8Btax-rates-2`,
);
const rates = (section: string): SourceRef => at(RATES_2026, section);
const PORTAL = summary(
  'it_portal_salaried_ay2627',
  'Income Tax Department',
  'Salaried individuals for AY 2026-27',
  'e-filing portal help page',
  '2026-07-09',
  'https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1',
);

const S202 = act2025('s202', 'section-202-76', 's.202');
const S19 = act2025('s19', 'section-19-199', 's.19(1) Table');
const S156 = act2025('s156', 'section-156-84', 's.156');
const S516 = act2025('s516', 'section-516-1', 's.516');
const S3 = act2025('s3', 'section-3-258', 's.3(1)');
const SCH3 = act2025('sch3', 'schedule-iii-6', 'Schedule III, Table Sl. No. 11 and 13');

// ---- states

const MH_PT = summary(
  'mh_pt_schedule',
  'Maharashtra Goods and Services Tax Department',
  'Rate schedules under the Professions Tax Act, 1975',
  'Schedule I',
  '2023-04-01',
  'https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf',
);
const KA_PT_2023 = doc(
  'ka_pt_act_14_2023',
  'Karnataka State Legislature',
  'Karnataka Tax on Professions (Amendment) Act, 2023',
  'Karnataka Act 14 of 2023',
  '2023-03-14',
  'https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf',
);
const KA_PT_2025 = doc(
  'ka_pt_act_33_2025',
  'Karnataka State Legislature',
  'Karnataka Tax on Professions (Amendment) Act, 2025',
  'Karnataka Act 33 of 2025',
  '2025-04-15',
  'https://dpal.karnataka.gov.in/uploads/media_to_upload1751017993.pdf',
);
const GJ_PT = summary(
  'gj_pt_rates',
  'Commercial Tax Department, Gujarat',
  'Rate of profession tax (State Government designated authority)',
  'Rate sheet',
  '2022-04-01',
  'https://commercialtax.gujarat.gov.in/vatwebsite/download/schedule/Rate_of_Profession_Tax.pdf',
);
const TN_PT = summary(
  'gcc_pt_release',
  'Greater Chennai Corporation',
  'Deduction and remittance of profession tax by employers',
  'R.D. PT C.No/3555/2026',
  '2026-08-04',
  'https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf',
);
const MH_LWF = doc(
  'mh_lwf_act',
  'Maharashtra State Legislature',
  'Maharashtra Labour Welfare Fund Act, 1953, with Mah. 25 of 2024 (Law and Judiciary Department file)',
  'Bombay Act XL of 1953',
  '2024-03-18',
  'https://cdnbbsr.s3waas.gov.in/s36a4cbdaedcbda0fa8ddc7ea32073c475/uploads/2025/02/202502061067892559.pdf',
  '2026-12-26',
);
const KA_LWF = doc(
  'ka_lwf_amendment',
  'Karnataka Labour Welfare Board',
  'Contribution note for 2026, enclosing the Labour Welfare Fund (Amendment) Act, 2024',
  'Karnataka Act 05 of 2025',
  '2025-01-10',
  'https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf',
);
const GJ_LWF = doc(
  'gj_lwf_gazette',
  'Labour and Employment Department, Gujarat',
  'Gujarat Government Gazette: labour welfare fund contributions',
  'Extra No. 634',
  '2016-11-15',
  'https://glwb.gujarat.gov.in/images/glwb/pdf/lwf.pdf',
);
const DL_LWF = doc(
  'dl_lwf_act',
  'Delhi Labour Welfare Board',
  'Bombay Labour Welfare Fund Act, 1953, as extended to Delhi',
  'Bombay Act XL of 1953',
  '2026-12-21',
  'https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid',
);
const MH_SHOPS = doc(
  'mh_shops_act',
  'Maharashtra State Legislature',
  'Maharashtra Shops and Establishments Act, 2017, text as on 31 Dec 2025',
  'Mah. LXI of 2017',
  '2025-12-31',
  `${INDIACODE}/bf72e948-a3d1-4c8e-803a-61541ea161dc/content`,
);
const MH_ORDINANCE = doc(
  'mh_shops_ordinance_2025',
  'Governor of Maharashtra',
  'Maharashtra Shops and Establishments (Amendment) Ordinance, 2025',
  'Ordinance VIII of 2025',
  '2025-10-01',
  'https://portal.mcgm.gov.in/irj/go/km/docs/documents/Services/Shops%20&%20Establishments/SHOP%20ACT/Maharashtra%20Shops%20Amendment%20Ordinance%202025%2001.10.2025.pdf',
);
const GJ_SHOPS = doc(
  'gj_shops_act',
  'Gujarat State Legislature',
  'Gujarat Shops and Establishments Act, 2019',
  'Gujarat Act 4 of 2019',
  '2019-03-07',
  'https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf',
);
const GJ_SHOPS_2026 = doc(
  'gj_shops_act_2026',
  'Gujarat State Legislature',
  'Gujarat Shops and Establishments (Amendment) Act, 2026, in force 16 Dec 2025',
  'Gujarat Act 1 of 2026',
  '2026-02-27',
  'https://col.gujarat.gov.in/Portal/Document/3_3276_1_actrules25092026.pdf',
);
const KA_SHOPS = doc(
  'ka_shops_act',
  'Karnataka State Legislature',
  'Karnataka Shops and Commercial Establishments Act, 1961 (India Code, amended to 2021)',
  'Karnataka Act 8 of 1962',
  '2021-02-19',
  `${INDIACODE}/81bcd49c-81d1-483f-9cb3-5476653fc368/content`,
);
const TN_SHOPS = doc(
  'tn_shops_act',
  'Tamil Nadu Legislature',
  'Tamil Nadu Shops and Establishments Act, 1947 (India Code)',
  'Act XXXVI of 1947',
  '1948-02-02',
  `${INDIACODE}/ef2b6faa-0ad1-4136-a305-69d55fae0598/content`,
);
const DL_SHOPS = doc(
  'dl_shops_act',
  'Delhi Legislature',
  'Delhi Shops and Establishments Act, 1954 (India Code)',
  'Delhi Act 7 of 1954',
  '1954-06-19',
  `${INDIACODE}/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content`,
);
const RJ_SHOPS = doc(
  'rj_shops_act',
  'Rajasthan Legislature',
  'Rajasthan Shops and Commercial Establishments Act, 1958 (India Code)',
  'Act 31 of 1958',
  '1958-07-24',
  `${INDIACODE}/dfca6482-b787-4e70-9708-063b911bdbc4/content`,
);
const KA_HOLIDAYS = doc(
  'ka_holidays_act',
  'Karnataka State Legislature',
  'Karnataka Industrial Establishments (National and Festival Holidays) Act, 1963',
  'Karnataka Act 24 of 1963',
  '1997-09-30',
  `${INDIACODE}/bf38288d-0969-4752-81e3-977ec73d0e16/content`,
);
const DELHI_MW = doc(
  'mw_dl_2023_order',
  'Office of the Labour Commissioner, Delhi',
  'Order on dearness allowance from 1 Apr 2023',
  'F.No.(142)/02/MW/VIII/Part file/429-443',
  '2023-04-20',
  'https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf',
  '2026-12-26',
);

// ------------------------------------------------------------------ findings

export interface Finding {
  readonly status: 'confirmed' | 'differs' | 'unsettled';
  /** Version ids the finding is about. */
  readonly ids: readonly string[];
  readonly fields: readonly string[];
  readonly cites: readonly SourceRef[];
  readonly note?: string;
  /** The value the text states where it is not the seeded one, by field (`states` strings). */
  readonly law?: Readonly<Record<string, string>>;
}

const finding = (
  status: Finding['status'],
  ids: string | readonly string[],
  fields: string,
  cites: readonly SourceRef[],
  note?: string,
  law?: Finding['law'],
): Finding => ({
  status,
  ids: typeof ids === 'string' ? [ids] : ids,
  fields: fields.split(' '),
  cites,
  ...(note !== undefined ? { note } : {}),
  ...(law !== undefined ? { law } : {}),
});
const ok = (
  ids: string | readonly string[],
  fields: string,
  cites: readonly SourceRef[],
  note?: string,
) => finding('confirmed', ids, fields, cites, note);
const differs = (
  ids: string | readonly string[],
  fields: string,
  cites: readonly SourceRef[],
  note: string,
  law?: Finding['law'],
) => finding('differs', ids, fields, cites, note, law);
const unsettled = (
  ids: string | readonly string[],
  fields: string,
  cites: readonly SourceRef[],
  note: string,
  law?: Finding['law'],
) => finding('unsettled', ids, fields, cites, note, law);
const count = (value: string) => stableStringify({ kind: 'count', value });
const text = (value: string) => stableStringify({ kind: 'text', value });
const bool = (value: boolean) => stableStringify({ kind: 'boolean', value });

// ---- pf

const PF1 = 'pf.IN.2025-04-01';
const PF2 = 'pf.IN.2026-05-29';
const PF3 = 'pf.IN.2026-09-17';

const PF_FINDINGS: Finding[] = [
  ok(PF3, 'employee_rate employer_rate', [at(EPF_2026, 'para 18(2)')]),
  ok(PF3, 'eps_rate', [at(EPS_2026, 'para 4(1)')]),
  ok(
    PF3,
    'wage_ceiling',
    [at(SO_5109, 'the notification')],
    'In force from the date of publication, 17 Sep 2026. The notification does not say how September is split.',
  ),
  ok(PF3, 'edli_wage_ceiling', [at(EDLI_2026, 'para 5(1)'), at(SO_5109, 'the notification')]),
  ok([PF2, PF3], 'eps_age_limit', [at(SS_CODE, 's.2(82), proviso for Chapter III')]),
  ok(PF2, 'wage_ceiling', [at(SO_2702, 'the notification')]),
  ok(PF2, 'edli_wage_ceiling', [
    at(SO_2702, 'the notification'),
    at(SS_CODE, 's.16(1)(c), Chapter III'),
  ]),
  ok(PF1, 'wage_ceiling', [at(EPF_1952, 'paras 2(f) and 26-B')]),
  unsettled(
    [PF1, PF2],
    'employee_rate employer_rate',
    [at(EPF_ACT, 's.6'), at(EPF_1952, 'para 29')],
    'The Act and the 1952 Scheme say 10 %, or 12 % for notified establishments; the 12 % notification was not read. The 2026 Scheme says 12 % from 29 Jun 2026.',
  ),
  unsettled(
    PF3,
    'contribution',
    [at(EPF_2026, 'para 18(3) and (5)'), at(EPS_2026, 'para 4(3)'), at(EDLI_2026, 'para 5(3)')],
    'Ceiling, rounding to the nearest rupee and the pension split are stated. No text rounds a per-person admin share to paise (admin_share).',
  ),
  unsettled(
    PF3,
    'admin_rate admin_minimum admin_charges',
    [at(EPF_2026, 'para 29(1)')],
    'The Scheme leaves the administration charge to a separate notification, which was not found.',
  ),
  unsettled(
    PF3,
    'edli_rate',
    [at(EDLI_2026, 'para 5(2)')],
    'The Scheme leaves the insurance rate to a separate notification, which was not found.',
  ),
];

// ---- esi

const ESI1 = 'esi.IN.2025-04-01';
const ESI2 = 'esi.IN.2026-05-08';
const CARRY_OVER =
  'Coverage to the end of the contribution period was the proviso to ESI Rules r.50, which S.O. 6339(E) supersedes from 21 Nov 2026; no replacement was seen in the Code, the Central Rules or regulations 5 and 16-25 of 2026.';

const ESI_FINDINGS: Finding[] = [
  ok(ESI1, 'employee_rate employer_rate', [at(ESIC_PAGE, 'rates from 1 Jul 2019')]),
  ok(ESI2, 'employee_rate employer_rate', [at(SS_RULES, 'r.19(1)')]),
  ok(ESI1, 'wage_ceiling disability_wage_ceiling', [at(ESI_RULES, 'r.50 and provisos')]),
  ok(
    ESI2,
    'wage_ceiling disability_wage_ceiling',
    [at(ESI_RULES, 'r.50, until 20 Nov 2026'), at(SO_6339, 'para 1 and proviso')],
    'Tested on wages as s.2(88) of the Code defines them (s.2(26) first proviso, s.2(89)), not on gross pay.',
  ),
  ok(ESI1, 'employee_exempt_daily_wage', [at(ESI_RULES, 'r.52'), at(ESIC_PAGE, 'exemption')]),
  ok(ESI2, 'employee_exempt_daily_wage', [
    at(ESI_RULES, 'r.52, until 20 Nov 2026'),
    at(SO_6338, 'para 1'),
  ]),
  differs(
    ESI1,
    'disability_employer_waiver disability_employer_waiver_months',
    [at(ESI_RULES, 'r.51A')],
    'r.51A: the employer share is not payable for up to 3 years for an employee with disability (reimbursed by the Central Government).',
    { disability_employer_waiver: bool(true), disability_employer_waiver_months: count('36') },
  ),
  ok(ESI2, 'disability_employer_waiver disability_employer_waiver_months', [
    at(SS_RULES, 'r.19(2)'),
  ]),
  ok(ESI1, 'period_one_start_month period_two_start_month contribution_period', [
    at(ESI_REGS_1950, 'reg. 4'),
  ]),
  ok(ESI2, 'period_one_start_month period_two_start_month contribution_period', [
    at(ESI_REGS_1950, 'reg. 4, until 20 Nov 2026'),
    at(ESI_REGS_2026, 'reg. 5'),
  ]),
  unsettled(
    ESI1,
    'contribution',
    [at(ESI_RULES, 'rr.50, 51A and 52')],
    'Coverage carry-over and the exemption are stated; the rounding in r.51 is unclear in the consolidated copy.',
  ),
  unsettled(ESI2, 'contribution', [at(SS_RULES, 'r.19')], CARRY_OVER),
];

// ---- income tax

const IT1 = 'income_tax.IN.2025-04-01';
const IT2 = 'income_tax.IN.2026-04-01';

const sec115bac = act1961('s115bac', 'section-115bac-6', 's.115BAC(1A), (2) and (6)');
const sec80cce = act1961('s80cce', 'section-80cce-20', 's.80CCE');
const sec80ccd = act1961('s80ccd', 'section-80ccd-21', 's.80CCD(1), (1B) and (2)');
const sec80d = act1961('s80d', 'section-80d-60', 's.80D(2)');
const sec80tta = act1961('s80tta', 'section-80tta-13', 's.80TTA(1)');
const sec80ttb = act1961('s80ttb', 'section-80ttb-7', 's.80TTB(1)');
const sec16 = act1961('s16', 'section-16-64', 's.16(ia) and (iii)');
const sec24 = act1961('s24', 'section-24-64', 's.24(b)');
const sec71 = act1961('s71', 'section-71-64', 's.71(3A)');
const NPS_CAP =
  "no 10 %-of-salary limit on the employee's own NPS contribution (s.80CCD(1) of 1961; Schedule XV para 1(y) of 2025).";

const IT_2025_26: Finding[] = [
  ok(
    IT1,
    'law tax_year new_regime_section rebate_section new_slabs old_slabs_below_60 old_slabs_60_to_79 old_slabs_80_plus new_rebate_income_limit new_rebate_max old_rebate_income_limit old_rebate_max new_surcharge_rates new_surcharge_floor old_surcharge_rates old_surcharge_floor cess_rate',
    [at(PORTAL, 'AY 2026-27: slabs, rebate u/s 87A, surcharge and cess')],
  ),
  unsettled(
    IT1,
    'new_rebate_marginal_relief',
    [at(PORTAL, 'AY 2026-27: rebate u/s 87A')],
    'The portal states the rebate and its limit, not the marginal relief on it; the copy of s.87A opened still shows the earlier figures.',
  ),
  ok(IT1, 'new_standard_deduction old_standard_deduction standard_deduction_section', [sec16]),
  ok(IT1, 'professional_tax_section professional_tax_new_regime', [sec16, sec115bac]),
  ok(IT1, 'salary_tds_section', [act1961('s192', 'section-192-65', 's.192(1)')]),
  ok(IT1, 'default_regime', [sec115bac]),
  ok(IT1, 'income_rounding_step', [act1961('s288a', 'section-288a-59', 's.288A')]),
  ok(IT1, 'tax_rounding_step', [act1961('s288b', 'section-288b-59', 's.288B')]),
  ok(IT1, 'arrears_relief_section', [act1961('s89', 'section-89-64', 's.89')]),
  ok(IT1, 'house_property_section', [sec24, sec71]),
  ok(IT1, 'self_occupied_interest_limit', [sec24]),
  ok(IT1, 'self_occupied_interest_new_regime hra_exempt_new_regime', [sec115bac]),
  ok(IT1, 'house_property_loss_setoff_limit', [sec71]),
  ok(IT1, 'combined_investment_limit', [sec80cce]),
  ok(IT1, 'nps_additional_limit nps_employer_share_old nps_employer_share_new', [sec80ccd]),
  ok(IT1, 'health_insurance_limit health_insurance_senior_limit', [sec80d]),
  ok(IT1, 'deposit_interest_limit', [sec80tta]),
  ok(IT1, 'deposit_interest_senior_limit', [sec80ttb]),
  ok(IT1, 'new_regime_deduction_heads', [sec115bac]),
  ok(IT1, 'deduction_sections', [
    sec80cce,
    sec80ccd,
    sec80d,
    act1961('s80e', 'section-80e-59', 's.80E(1)'),
    act1961('s80g', 'section-80g-58', 's.80G(1)'),
    sec80tta,
    sec80ttb,
  ]),
  differs(IT1, 'deductions', [sec80ccd], `the formula has ${NPS_CAP}`),
  unsettled(
    IT1,
    'tds_period_rounding',
    [act1961('s288b', 'section-288b-59', 's.288B')],
    's.288B rounds any amount payable to ₹10; the seeded rounding of one period’s TDS is ₹1.',
  ),
];

const ALL_SLABS =
  'old_slabs_below_60 old_slabs_60_to_79 old_slabs_80_plus new_surcharge_rates new_surcharge_floor old_surcharge_rates old_surcharge_floor cess_rate';

const IT_2026_27: Finding[] = [
  ok(IT2, 'law', [act2025('s1', 'section-1-269', 's.1(3)')]),
  ok(IT2, 'tax_year tax_year_start tax_year_end', [S3]),
  ok(IT2, 'new_regime_section default_regime regime_reference', [S202]),
  ok(IT2, 'new_slabs', [S202, rates('s.202 slabs')]),
  ok(IT2, ALL_SLABS, [rates('slabs, surcharge, marginal relief and cess')]),
  ok(IT2, 'new_standard_deduction old_standard_deduction standard_deduction_section', [S19]),
  ok(IT2, 'professional_tax_section', [S19]),
  ok(IT2, 'professional_tax_new_regime hra_exempt_new_regime', [S202]),
  ok(
    IT2,
    'rebate_section new_rebate_income_limit new_rebate_max new_rebate_marginal_relief old_rebate_income_limit old_rebate_max',
    [S156],
  ),
  ok(IT2, 'income_rounding_step tax_rounding_step', [S516]),
  ok(IT2, 'salary_tds_section', [act2025('s392', 'section-392-5', 's.392(1)')]),
  ok(IT2, 'hra_section allowance_exemption_section', [SCH3]),
  ok(IT2, 'perquisite_section', [act2025('s17', 'section-17-218', 's.17(1)')]),
  ok(IT2, 'house_property_section', [
    act2025('s22', 'section-22-211', 's.22(2)'),
    act2025('s109', 'section-109-98', 's.109(1)(b)'),
  ]),
  ok(IT2, 'arrears_relief_section', [act2025('s157', 'section-157-85', 's.157(1)')]),
  ok(IT2, 'deduction_sections', [
    act2025('s123', 'section-123-92', 's.123'),
    act2025('s124', 'section-124-94', 's.124'),
    act2025('schxv', 'schedule-xv-3', 'Schedule XV para 1(x) and (y)'),
    act2025('s126', 'section-126-92', 's.126'),
    act2025('s129', 'section-129-90', 's.129'),
    act2025('s133', 'section-133-90', 's.133'),
    act2025('s153', 'section-153-86', 's.153'),
  ]),
  ok(IT2, 'hra_rent_excess_share hra_metro_share hra_other_share hra_city_class', [rule('r.279')]),
  ok(IT2, 'hra_exemption', [rule('r.279(1)'), SCH3]),
  ok(IT2, 'children_education_monthly hostel_monthly allowance_children_max', [
    rule('r.280(2), Table'),
  ]),
  ok(IT2, 'allowance_exemptions', [rule('r.280(2), Table'), SCH3]),
  unsettled(
    IT2,
    'allowance_exemptions_new_regime',
    [S202, rule('r.280(3)')],
    'r.280(3), read literally, limits the allowances of those who opted OUT under s.202(4), which would deny old-regime staff the child allowances. To confirm.',
  ),
  ok(IT2, 'car_perquisite_values driver_perquisite_value', [rule('r.15(3), Table II')]),
  ok(
    IT2,
    'motor_car_perquisite',
    [rule('r.15(3), Table II')],
    'Covers only a car used partly for private purposes; the other cases of Table II are not modelled.',
  ),
  ok(IT2, 'self_occupied_interest_limit', [act2025('s22', 'section-22-211', 's.22(2)(a)')]),
  ok(IT2, 'self_occupied_interest_new_regime house_property_loss_setoff_new_regime', [S202]),
  ok(IT2, 'house_property_loss_setoff_limit', [act2025('s109', 'section-109-98', 's.109(1)(b)')]),
  ok(IT2, 'combined_investment_limit', [act2025('s123', 'section-123-92', 's.123')]),
  ok(IT2, 'nps_additional_limit nps_employer_share_old nps_employer_share_new', [
    act2025('s124', 'section-124-94', 's.124(1)-(3)'),
  ]),
  ok(IT2, 'health_insurance_limit health_insurance_senior_limit', [
    act2025('s126', 'section-126-92', 's.126(2) and (8)'),
  ]),
  ok(IT2, 'deposit_interest_limit deposit_interest_senior_limit', [
    act2025('s153', 'section-153-86', 's.153(2)'),
  ]),
  ok(IT2, 'new_regime_deduction_heads', [S202]),
  differs(
    IT2,
    'deductions',
    [act2025('schxv', 'schedule-xv-3', 'Schedule XV para 1(y)')],
    `the formula has ${NPS_CAP}`,
  ),
  unsettled(
    IT2,
    'tds_period_rounding',
    [S516],
    's.516 rounds any amount payable to ₹10; the seeded rounding of one period’s TDS is ₹1.',
  ),
];

// ---- forms, separation, after exit, calendars

const TDS2 = 'tds_calendar.IN.2026-04-01';
const SEP1 = 'separation_tax.IN.2025-04-01';
const SEP2 = 'separation_tax.IN.2026-04-01';
const AFTER1 = 'after_exit_payments.IN.2025-04-01';
const AFTER2 = 'after_exit_payments.IN.2026-04-01';
const sec10 = act1961('s10', 'section-10-65', 's.10(10)(iii) and s.10(10AA)(ii)');
const sec397 = act2025('s397', 'section-397-6', 's.397(2)(b)(i)');
const sec206aa = act1961('s206aa', 'section-206aa-17', 's.206AA(1)');

const OTHER_TAX: Finding[] = [
  ok(TDS2, 'law', [act2025('s1', 'section-1-269', 's.1(3)')]),
  ok(TDS2, 'annual_certificate_form', [rule('r.215(1), Table')]),
  ok(TDS2, 'quarterly_statement_form', [rule('r.219(1), Table')]),
  ok(TDS2, 'due', [rule('rr.215, 218(2) and 219(4)')]),
  differs(TDS2, 'declaration_form', [rule('r.205(1)')], 'the Rules name Form No. 124.', {
    declaration_form: text('Form 124'),
  }),
  differs(TDS2, 'previous_employer_form', [rule('r.204(1)')], 'the Rules name Form No. 122.', {
    previous_employer_form: text('Form 122'),
  }),
  ok(
    SEP1,
    'gratuity_section leave_encashment_section leave_encashment_salary_months leave_days_per_year',
    [sec10],
  ),
  differs(SEP2, 'gratuity_section', [S19], 'the exemption is s.19(1) Table Sl. No. 5 and 6.', {
    gratuity_section: text('19(1) Table Sl. No. 5 and 6'),
  }),
  differs(SEP2, 'leave_encashment_section', [S19], 'the exemption is s.19(1) Table Sl. No. 14.', {
    leave_encashment_section: text('19(1) Table Sl. No. 14'),
  }),
  ok(SEP2, 'leave_encashment_salary_months leave_days_per_year', [
    act2025('s19', 'section-19-199', 's.19(1) Table Sl. No. 14'),
  ]),
  ok(AFTER1, 'missing_pan_section missing_pan_rate', [sec206aa]),
  ok(AFTER2, 'missing_pan_rate', [sec397]),
  differs(AFTER2, 'missing_pan_section', [sec397], 'it is s.397(2).', {
    missing_pan_section: text('397(2)'),
  }),
  ok(
    'statutory_calendar.IN.2025-04-01',
    'due',
    [at(EPF_2026, 'para 28(3)'), at(ESI_REGS_2026, 'reg. 19'), at(WAGES_CODE, 's.39(1), bonus')],
    'Within 15 days of the month end for PF and ESI, 8 months for bonus; the 1952 Scheme, the Bonus Act (s.19) and ESIC’s page give the same before these.',
  ),
];

// ---- wages definition, gratuity, bonus, wage payment

const GR1 = 'gratuity.IN.old_act.2025-04-01';
const GR2 = 'gratuity.IN.new_code.2025-11-21';
const BO1 = 'bonus.IN.old_act.2025-04-01';
const BO2 = 'bonus.IN.new_code.2025-11-21';
const WP1 = 'wage_payment.IN.old_act.2025-04-01';
const WP2 = 'wage_payment.IN.new_code.2025-11-21';
const WD2 = 'wages_definition.IN.new_code.2025-11-21';
const CENTRAL_SPHERE =
  'Central sphere only: a central notification. For a private establishment the appropriate government is usually the State.';

const PAY_FINDINGS: Finding[] = [
  ok(WD2, 'exclusion_cap_share pf_includes_other_allowances', [
    at(WAGES_CODE, 's.2(y), proviso'),
    at(SS_CODE, 's.2(88), proviso'),
  ]),
  unsettled(
    WD2,
    'bases',
    [at(WAGES_CODE, 's.2(y)'), at(SS_CODE, 's.2(88)')],
    'The exclusions and the half test are stated; rounding the add-back to paise and pay in kind are not.',
  ),
  ok(GR1, 'days_wages_per_year days_divisor part_year_months', [at(GRATUITY_ACT, 's.4(2)')]),
  ok(GR1, 'minimum_service_years fixed_term_minimum_service_years', [at(GRATUITY_ACT, 's.4(1)')]),
  ok(GR1, 'payment_within_days', [at(GRATUITY_ACT, 's.7(3)')]),
  ok(GR2, 'days_wages_per_year days_divisor part_year_months', [
    at(SS_CODE, 's.53(2) and Explanation 3'),
  ]),
  ok(GR2, 'minimum_service_years', [at(SS_CODE, 's.53(1)')]),
  unsettled(
    GR2,
    'fixed_term_minimum_service_years',
    [at(IR_CODE, 's.2(o)(c)'), at(SS_RULES, 'r.33(1)(a), second proviso')],
    'To confirm: the IR Code states one year for a “worker” and the Central Rules for the central sphere; the Code on Social Security states no number.',
  ),
  unsettled(
    GR2,
    'fixed_term_pro_rata',
    [at(SS_CODE, 's.53(2), last proviso'), at(SS_RULES, 'r.33(1)(a), second proviso')],
    'To confirm: the Act says pro rata; Central Rules r.33(1)(a) rounds a part year over six months up.',
  ),
  ok(GR2, 'payment_within_days', [at(SS_CODE, 's.56(3)')]),
  differs(
    GR2,
    'amount',
    [at(SS_CODE, 's.53(2), last proviso')],
    'the formula rounds the years of a deceased employee; the Code pays a deceased employee pro rata.',
  ),
  ok(BO1, 'eligibility_wage_ceiling', [at(BONUS_ACT, 's.2(13)')]),
  ok(BO1, 'calculation_ceiling', [at(BONUS_ACT, 's.12')]),
  ok(BO1, 'minimum_rate minimum_amount', [at(BONUS_ACT, 's.10')]),
  ok(BO1, 'maximum_rate', [at(BONUS_ACT, 's.11')]),
  ok(BO1, 'minimum_days_worked', [at(BONUS_ACT, 's.8')]),
  ok(BO1, 'payment_within_months', [at(BONUS_ACT, 's.19')]),
  unsettled(BO2, 'eligibility_wage_ceiling', [at(SO_4711, 'paras 1 and 2')], CENTRAL_SPHERE),
  unsettled(BO2, 'calculation_ceiling', [at(SO_4710, 'paras 1 and 2')], CENTRAL_SPHERE),
  ok(BO2, 'minimum_rate minimum_amount minimum_days_worked', [at(WAGES_CODE, 's.26(1)')]),
  ok(BO2, 'maximum_rate', [at(WAGES_CODE, 's.26(3)')]),
  ok(BO2, 'payment_within_months', [at(WAGES_CODE, 's.39(1)')]),
  ok(WP1, 'pay_by_day large_establishment_threshold large_establishment_pay_by_day', [
    at(WAGES_ACT, 's.5(1)'),
  ]),
  ok(WP1, 'final_settlement_working_days final_settlement_on_resignation', [
    at(WAGES_ACT, 's.5(2)'),
  ]),
  ok(WP1, 'deduction_cap_share deduction_cap_share_with_cooperative', [at(WAGES_ACT, 's.7(3)')]),
  ok(WP1, 'coverage_wage_ceiling', [at(WAGES_ACT, 's.1(6)')]),
  ok(WP2, 'pay_by_day large_establishment_threshold large_establishment_pay_by_day', [
    at(WAGES_CODE, 's.17(1)(iv)'),
  ]),
  ok(WP2, 'final_settlement_working_days final_settlement_on_resignation', [
    at(WAGES_CODE, 's.17(2)'),
  ]),
  ok(WP2, 'deduction_cap_share deduction_cap_share_with_cooperative', [at(WAGES_CODE, 's.18(3)')]),
  ok(WP2, 'coverage_wage_ceiling', [at(WAGES_CODE, 's.17(1), all employees')]),
];

// ---- working hours and leave

const HOURS = (state: string) => `working_hours.IN-${state}.old_act.2025-04-01`;
const LEAVE = (state: string) => `leave_statutory.IN-${state}.old_act.2025-04-01`;
const HOURS_CODE = 'working_hours.IN.new_code.2025-11-21';
const LEAVE_CODE = 'leave_statutory.IN.new_code.2025-11-21';
const WORKER_PROTECTION = 'worker_protection.IN.2025-11-21';
const STATUTORY_OVERTIME = 'statutory_overtime.IN.2025-11-21';
const CENTRAL_RULE =
  'Central sphere only: from the Central Rules; a State makes its own rules for a private establishment.';
const MH_UNRESOLVED =
  'Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established.';
const FROM_DEC_2025 = 'from 16 Dec 2025 (Gujarat Act 1 of 2026)';

const HOURS_FINDINGS: Finding[] = [
  ok(HOURS_CODE, 'daily_hours', [at(OSH_CODE, 's.25(1)(a)')]),
  ok(HOURS_CODE, 'overtime_multiplier', [at(OSH_CODE, 's.27')]),
  ok(
    WORKER_PROTECTION,
    'supervisory_wage_threshold',
    [at(OSH_CODE_DGFASLI, 's.2(1)(zzl)(iv)')],
    'The Act allows the central government to notify another amount; to confirm whether it has.',
  ),
  ok(
    WORKER_PROTECTION,
    'rest_day_following_months',
    [at(OSH_CODE_DGFASLI, 's.26(3)')],
    'The Central Rules, 2026 (r.68, read in summary only) add a limit of two a week and a notice; to confirm.',
  ),
  ok(STATUTORY_OVERTIME, 'daily_hours', [at(OSH_CODE, 's.25(1)(a)')]),
  ok(STATUTORY_OVERTIME, 'weekly_max_days', [at(OSH_CODE, 's.26(1)')]),
  ok(STATUTORY_OVERTIME, 'week_first_weekday', [at(OSH_CODE, 's.2(1)(zzk)')]),
  ok(STATUTORY_OVERTIME, 'overtime_multiple', [at(OSH_CODE, 's.27')]),
  unsettled(STATUTORY_OVERTIME, 'weekly_hours', [at(OSH_RULES, 'r.69(1)(b)')], CENTRAL_RULE),
  unsettled(STATUTORY_OVERTIME, 'wage_day_divisor', [at(OSH_RULES, 'r.69(3)')], CENTRAL_RULE),
  unsettled(
    STATUTORY_OVERTIME,
    'overtime_quarter_limit_hours',
    [at(OSH_RULES, 'r.69(4), proviso')],
    `${CENTRAL_RULE} The proviso sits under the sub-rule for dock, mine and construction work.`,
  ),
  unsettled(
    STATUTORY_OVERTIME,
    'rounding_half_from_minutes rounding_hour_above_minutes',
    [at(OSH_RULES, 'r.69(2)')],
    CENTRAL_RULE,
  ),
  unsettled(
    STATUTORY_OVERTIME,
    'compensatory_holidays_per_week',
    [at(OSH_RULES, 'r.68(1)')],
    CENTRAL_RULE,
  ),
  unsettled(HOURS_CODE, 'weekly_hours', [at(OSH_RULES, 'r.69(1)(b)')], CENTRAL_RULE),
  unsettled(HOURS_CODE, 'overtime_day_divisor', [at(OSH_RULES, 'r.69(3)')], CENTRAL_RULE),
  unsettled(
    HOURS_CODE,
    'overtime_limit_hours overtime_limit_period',
    [at(OSH_RULES, 'r.69, proviso')],
    `${CENTRAL_RULE} They allow at most 144 overtime hours a quarter.`,
    { overtime_limit_hours: count('144'), overtime_limit_period: text('quarter') },
  ),

  ok(HOURS('MH'), 'weekly_hours', [at(MH_SHOPS, 's.12')]),
  ok(HOURS('MH'), 'overtime_multiplier overtime_limit_period', [at(MH_SHOPS, 's.15')]),
  differs(
    HOURS('MH'),
    'daily_hours spread_over_hours overtime_limit_hours',
    [at(MH_SHOPS, 'ss.12, 14 and 15'), at(MH_ORDINANCE, 'cls. 5 to 7')],
    MH_UNRESOLVED,
    {
      daily_hours: count('10'),
      spread_over_hours: count('12'),
      overtime_limit_hours: count('144'),
    },
  ),

  ok(HOURS('GJ'), 'weekly_hours', [at(GJ_SHOPS, 's.12')]),
  ok(HOURS('GJ'), 'overtime_multiplier overtime_limit_period', [at(GJ_SHOPS, 's.15')]),
  differs(
    HOURS('GJ'),
    'daily_hours',
    [at(GJ_SHOPS_2026, 'cl. 4 (s.12)')],
    `10 hours a day ${FROM_DEC_2025}.`,
    { daily_hours: count('10') },
  ),
  differs(
    HOURS('GJ'),
    'spread_over_hours',
    [at(GJ_SHOPS, 's.14')],
    'the spread-over is 10.5 hours.',
    { spread_over_hours: count('10.5') },
  ),
  differs(
    HOURS('GJ'),
    'overtime_limit_hours',
    [at(GJ_SHOPS_2026, 'cl. 6 (s.15)')],
    `144 overtime hours a quarter ${FROM_DEC_2025}.`,
    { overtime_limit_hours: count('144') },
  ),

  ok(HOURS('KA'), 'daily_hours weekly_hours', [at(KA_SHOPS, 's.7(1)')]),
  ok(HOURS('KA'), 'overtime_multiplier', [at(KA_SHOPS, 's.8(1)')]),
  ok(HOURS('KA'), 'spread_over_hours', [at(KA_SHOPS, 's.10')]),
  differs(
    HOURS('KA'),
    'overtime_limit_hours overtime_limit_period',
    [at(KA_SHOPS, 's.7(1), second proviso')],
    'at most 50 overtime hours in three months.',
    { overtime_limit_hours: count('50'), overtime_limit_period: text('quarter') },
  ),

  ok(HOURS('TN'), 'daily_hours weekly_hours', [at(TN_SHOPS, 'ss.9 and 14')]),
  ok(HOURS('TN'), 'overtime_multiplier', [at(TN_SHOPS, 's.31')]),
  differs(
    HOURS('TN'),
    'spread_over_hours',
    [at(TN_SHOPS, 'ss.10 and 15')],
    'the spread-over is 12 hours.',
    { spread_over_hours: count('12') },
  ),
  unsettled(
    HOURS('TN'),
    'overtime_limit_hours overtime_limit_period',
    [at(TN_SHOPS, 'ss.9(1) and 14(1), provisos')],
    'No limit for a quarter or year: 10 hours a day and 54 a week including overtime.',
  ),

  ok(HOURS('DL'), 'daily_hours weekly_hours', [at(DL_SHOPS, 's.8')]),
  ok(HOURS('DL'), 'overtime_multiplier', [at(DL_SHOPS, 's.8, second proviso')]),
  ok(HOURS('DL'), 'spread_over_hours', [at(DL_SHOPS, 's.11, commercial establishments')]),
  differs(
    HOURS('DL'),
    'overtime_limit_hours overtime_limit_period',
    [at(DL_SHOPS, 's.8, first proviso')],
    'at most 150 overtime hours a year.',
    { overtime_limit_hours: count('150'), overtime_limit_period: text('year') },
  ),

  ok(HOURS('RJ'), 'daily_hours weekly_hours', [at(RJ_SHOPS, 's.7(1)')]),
  ok(HOURS('RJ'), 'spread_over_hours', [at(RJ_SHOPS, 's.10')]),
  differs(
    HOURS('RJ'),
    'overtime_multiplier',
    [at(RJ_SHOPS, 's.8(1)')],
    'overtime is paid at one and a half times the ordinary rate, not twice.',
    { overtime_multiplier: count('1.5') },
  ),
  differs(
    HOURS('RJ'),
    'overtime_limit_hours overtime_limit_period',
    [at(RJ_SHOPS, 's.7(1), second proviso')],
    'at most 50 overtime hours in a quarter.',
    { overtime_limit_hours: count('50'), overtime_limit_period: text('quarter') },
  ),

  ok(LEAVE_CODE, 'eligibility_days_worked work_days_per_leave_day fixed_annual_days', [
    at(OSH_CODE, 's.32(1)(i)-(ii)'),
  ]),
  ok(LEAVE_CODE, 'carry_forward_cap', [at(OSH_CODE, 's.32(1)(vii)(a)')]),
  unsettled(
    LEAVE_CODE,
    'casual_leave_days sick_leave_days',
    [at(OSH_CODE, 's.32')],
    'The Code gives no casual or sick leave.',
  ),
  differs(
    LEAVE_CODE,
    'annual_earned_leave',
    [at(OSH_CODE, 's.32(1)(v)')],
    'someone who joins after 1 January qualifies after working a quarter of the rest of the year; the formula needs the full number of days.',
  ),

  ok(LEAVE('MH'), 'eligibility_days_worked work_days_per_leave_day fixed_annual_days', [
    at(MH_SHOPS, 's.18(3)'),
  ]),
  ok(LEAVE('MH'), 'carry_forward_cap', [at(MH_SHOPS, 's.18(5)')]),
  ok(LEAVE('MH'), 'casual_leave_days', [at(MH_SHOPS, 's.18(2)')]),
  unsettled(LEAVE('MH'), 'sick_leave_days', [at(MH_SHOPS, 's.18')], 'The Act gives no sick leave.'),

  ok(LEAVE('GJ'), 'eligibility_days_worked work_days_per_leave_day fixed_annual_days', [
    at(GJ_SHOPS, 's.18(4)'),
  ]),
  ok(LEAVE('GJ'), 'carry_forward_cap', [at(GJ_SHOPS, 's.18(5)')]),
  ok(LEAVE('GJ'), 'casual_leave_days', [at(GJ_SHOPS, 's.18(2)')]),
  differs(
    LEAVE('GJ'),
    'sick_leave_days',
    [at(GJ_SHOPS, 's.18(3)')],
    '7 days of leave on medical grounds a year.',
    { sick_leave_days: count('7') },
  ),

  ok(LEAVE('KA'), 'work_days_per_leave_day fixed_annual_days', [at(KA_SHOPS, 's.15(1)')]),
  ok(LEAVE('KA'), 'sick_leave_days', [at(KA_SHOPS, 's.15(3)')]),
  differs(
    LEAVE('KA'),
    'eligibility_days_worked',
    [at(KA_SHOPS, 's.15(1)')],
    'no number of days has to be worked before leave is earned.',
    { eligibility_days_worked: count('0') },
  ),
  differs(
    LEAVE('KA'),
    'carry_forward_cap',
    [at(KA_SHOPS, 's.15(7), proviso')],
    '45 days may be carried forward.',
    { carry_forward_cap: count('45') },
  ),

  ok(
    LEAVE('TN'),
    'eligibility_days_worked work_days_per_leave_day fixed_annual_days casual_leave_days',
    [at(TN_SHOPS, 's.25(1)-(2)')],
  ),
  differs(
    LEAVE('TN'),
    'sick_leave_days',
    [at(TN_SHOPS, 's.25(2)(a)')],
    '12 days of sick leave a year, beside 12 days of casual leave.',
    { sick_leave_days: count('12') },
  ),
  differs(
    LEAVE('TN'),
    'carry_forward_cap',
    [at(TN_SHOPS, 's.25(1), proviso')],
    'leave accumulates up to 45 days.',
    { carry_forward_cap: count('45') },
  ),

  ok(
    LEAVE('DL'),
    'eligibility_days_worked work_days_per_leave_day fixed_annual_days casual_leave_days sick_leave_days',
    [at(DL_SHOPS, 's.22(1)')],
    'One entitlement of 12 days covers sickness and casual leave.',
  ),
  ok(LEAVE('DL'), 'carry_forward_cap', [at(DL_SHOPS, 's.22(1A)(i)')]),

  ok(LEAVE('RJ'), 'eligibility_days_worked fixed_annual_days', [at(RJ_SHOPS, 's.14(1)')]),
  ok(LEAVE('RJ'), 'carry_forward_cap', [at(RJ_SHOPS, 's.14(5), proviso')]),
  differs(
    LEAVE('RJ'),
    'work_days_per_leave_day',
    [at(RJ_SHOPS, 's.14(1)(i)')],
    'an adult earns one day for every 12 days worked, not 20.',
    { work_days_per_leave_day: count('12') },
  ),
];

// ---- holidays, professional tax, labour welfare fund, minimum wage

const PT_ID = (state: string, from = '2025-04-01') => `professional_tax.IN-${state}.${from}`;
const LWF = (state: string) => `lwf.IN-${state}.2025-04-01`;
const PT_FIELDS = 'levied basis_period slabs_general slabs_women';
const LWF_FIELDS = 'applies frequency employee_amount employer_amount';

const STATE_FINDINGS: Finding[] = [
  ok('holiday_work.IN-KA.2025-04-01', 'min_paid_holidays', [at(KA_HOLIDAYS, 's.3(1) and proviso')]),
  ok('holiday_work.IN-KA.2025-04-01', 'holiday_wage_multiplier substitute_holiday_allowed', [
    at(KA_HOLIDAYS, 's.5(2)'),
  ]),
  ok(
    [
      PT_ID('MH'),
      PT_ID('KA', '2024-04-01'),
      PT_ID('KA'),
      PT_ID('GJ'),
      PT_ID('TN'),
      PT_ID('RJ'),
      PT_ID('DL'),
    ],
    'annual_cap',
    [at(ART_276, 's.2, Article 276(2)')],
  ),
  ok(PT_ID('MH'), PT_FIELDS, [at(MH_PT, 'Schedule I entry 1, from 1 Apr 2023')]),
  unsettled(
    PT_ID('MH'),
    'exemptions',
    [at(MH_PT, 'PT Act s.27A read in the Act copy')],
    's.27A also exempts people aged 65 or more and parents of a child with disability; HR must set the flag.',
  ),
  ok(PT_ID('KA', '2024-04-01'), PT_FIELDS, [at(KA_PT_2023, 'Schedule, serial 1')]),
  ok(PT_ID('KA'), PT_FIELDS, [
    at(KA_PT_2023, 'Schedule, serial 1 (threshold)'),
    at(KA_PT_2025, 's.2 (amounts)'),
  ]),
  ok(PT_ID('GJ'), PT_FIELDS, [at(GJ_PT, 'Sr. No. 1')]),
  ok(PT_ID('TN'), PT_FIELDS, [at(TN_PT, 'slab table from II/2024-2025')]),
  differs(
    PT_ID('TN'),
    'due',
    [at(TN_PT, 'Rule 277(2) and (3) as quoted')],
    'deducted from the August and January pay (remitted by 30 September for August), not September and March.',
    { due: deductionMonths([8, 1]) },
  ),
  ok(LWF('MH'), `${LWF_FIELDS} due`, [at(MH_LWF, 's.6BB(2)-(4)')]),
  ok(LWF('MH'), 'coverage', [at(MH_LWF, 's.2(2)')]),
  ok(LWF('GJ'), LWF_FIELDS, [at(GJ_LWF, 'the notification')]),
  ok(LWF('KA'), LWF_FIELDS, [at(KA_LWF, 's.2, amending s.7A(2)')]),
  unsettled(
    LWF('KA'),
    'coverage',
    [at(KA_LWF, 'principal Act 1965, s.2(2)')],
    'The Act’s “employee” is skilled or unskilled, manual or clerical work; managerial and supervisory staff may be outside it.',
  ),
  ok(
    LWF('DL'),
    `${LWF_FIELDS} due`,
    [at(DL_LWF, 'the contributions provision on the page')],
    'The board’s page lists other subjects in its title before contributions: a person should open it and check.',
  ),
  unsettled(
    LWF('TN'),
    'employee_amount employer_amount frequency',
    [],
    'A Tamil Nadu Government policy note (2025-26) gives ₹20 and ₹40 a year; the order itself was not read.',
  ),
  ok('minimum_wage.IN-DL.2023-04-01', 'monthly_rate zones', [
    at(DELHI_MW, 'table of rates from 1 Apr 2023'),
  ]),
];

export const PRIMARY_FINDINGS: readonly Finding[] = [
  ...PF_FINDINGS,
  ...ESI_FINDINGS,
  ...IT_2025_26,
  ...IT_2026_27,
  ...OTHER_TAX,
  ...PAY_FINDINGS,
  ...HOURS_FINDINGS,
  ...STATE_FINDINGS,
];

const BY_FIELD = new Map<string, Finding>(
  PRIMARY_FINDINGS.flatMap((f) =>
    f.ids.flatMap((id) => f.fields.map((field) => [`${id}|${field}`, f] as const)),
  ),
);

/** The seeded value in a few words, for a "differs" note. */
function short(value: FieldValue): string {
  switch (value.kind) {
    case 'count':
    case 'date':
      return value.value;
    case 'rate':
      return `${value.percent} %`;
    case 'money':
      return `₹${Number(BigInt(value.paise) / 100n)}`;
    case 'text':
      return value.value === '' ? 'blank' : `“${value.value}”`;
    case 'boolean':
      return value.value ? 'yes' : 'no';
    case 'calendar':
      return value.entries
        .map((e) => `${e.id} in months ${(e.months ?? []).join(', ') || 'all'}`)
        .join('; ');
    default:
      return 'a formula';
  }
}

/** Texts that took effect before the day they are dated. */
const IN_FORCE: Readonly<Record<string, string>> = { gj_shops_act_2026: '2025-12-16' };

/** The note of a row that is not confirmed: it opens with what kind of open row it is. */
function openNote(f: Finding, value: FieldValue): string | undefined {
  if (f.status === 'differs') return `DIFFERS: seeded ${short(value)}; ${f.note}`;
  if (!f.note || /^(Central sphere only|To confirm):/.test(f.note)) return f.note;
  return `To confirm: ${f.note}`;
}

/** What a confirmed row's reviewer is told: what was read, where and when. */
const readText = (cites: readonly SourceRef[]): string => {
  const summaryOnly = cites.every((c) => c.kind === 'official_summary');
  const read = cites
    .map((c) => `${c.number}, ${c.section} (${hostOf(c.url!)}, ${c.accessed})`)
    .join('; ');
  const what = summaryOnly ? ' (official summary, not the Act or Rules)' : '';
  return `Read in ${read}${what}. Confirm the value against it.`.slice(0, 1000);
};

/**
 * A field's provenance with what the government sources say laid over it. Each citation records
 * the value its text states, so a later change knows which citations still support the figure.
 */
export function withPrimary(
  versionId: string,
  field: string,
  value: FieldValue,
  seeded: FieldProvenance,
  applies: CitedFor,
): FieldProvenance {
  const f = BY_FIELD.get(`${versionId}|${field}`);
  if (!f) return seeded;
  if (f.status === 'confirmed') {
    const states = stableStringify(value);
    return {
      confidence: 'primary_confirmed',
      sources: f.cites.map((c) => ({ ...c, states, applies })),
      review: readText(f.cites),
      ...(f.note !== undefined ? { note: f.note } : {}),
    };
  }
  // Where two texts are cited, the last is the later one, which says what differs.
  const law = f.law?.[field];
  const cites = f.cites.map((c, i): SourceRef => {
    if (i !== f.cites.length - 1) return { ...c, applies };
    // It applies from when it took effect, where that is after the version's first day.
    const since = IN_FORCE[c.id] ?? c.date ?? applies.from;
    return {
      ...c,
      applies: since > applies.from ? { ...applies, from: since } : applies,
      ...(law ? { states: law } : {}),
      ...(f.status === 'differs' && f.note ? { says: f.note } : {}),
    };
  });
  const note = openNote(f, value);
  return {
    // A row an earlier reading marked confirmed does not stay so once the text leaves it open.
    confidence: seeded.confidence === 'primary_confirmed' ? 'secondary_only' : seeded.confidence,
    sources: [...cites, ...seeded.sources],
    review: seeded.review,
    ...(note !== undefined ? { note } : {}),
  };
}
