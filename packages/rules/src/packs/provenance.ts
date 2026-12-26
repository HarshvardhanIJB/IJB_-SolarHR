/**
 * Provenance of seeded statutory values (WP-31).
 *
 * The engine's `RuleVersion` carries one `source` string (max 1000 chars) and one `verified` flag.
 * A consultant signs off value by value, so each seeded field also gets a provenance record here:
 * which sources were consulted, how confident we are, and what the reviewer must confirm. The
 * version's `source` string is built from these records; the full records travel beside the
 * versions (`STATUTORY_PROVENANCE`) and feed `docs/compliance/SIGNOFF.md`.
 *
 * NOTHING HERE IS VERIFIED. First research was done in the WP-31 session (accessed dates below);
 * primary.ts adds what was later read in government sources. The company's CA / labour consultant
 * must still confirm every value before payroll for a state is locked.
 */

import type { FieldValue } from '../model';
import { stableStringify } from '../serialize';

/** How well a value is supported, lowest first. */
export type Confidence = 'assumed' | 'secondary_only' | 'primary_confirmed';

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  primary_confirmed: 'primary confirmed',
  secondary_only: 'secondary only',
  assumed: 'assumed from catalogue',
};

export interface SourceRef {
  readonly id: string;
  readonly title: string;
  /** Omitted when there is no reachable document (catalogue, policy assumption). */
  readonly url?: string;
  /** YYYY-MM-DD the document or page was read. */
  readonly accessed?: string;
  /** Kind of document: primary = gazette / Act / government site; secondary = commentary. */
  /** `official_summary`: a department's own page or release, not the Act, Rules or notification. */
  readonly kind: 'primary' | 'official_summary' | 'secondary' | 'catalogue';
  /*
   * The citation of a primary document (see primary.ts). These sit beside the version, never in
   * it: a stored pack version cannot gain a field.
   */
  /** Issuing body. */
  readonly issuer?: string;
  /** Act, notification, rule-set or circular number. */
  readonly number?: string;
  /** YYYY-MM-DD of the document itself; for a web page, the date it says it was last reviewed. */
  readonly date?: string;
  /** Section, rule, paragraph or entry that states the value. */
  readonly section?: string;
  /**
   * The value the cited text states, in canonical form (`stableStringify`). It may differ from the
   * seeded one; when a draft's value changes, only a citation stating the new value stays.
   */
  readonly states?: string;
  /** What the cited text said of the shipped value, where it differs from it. */
  readonly says?: string;
  /** The place (`IN`, `IN-KA`) and the days of the versions the citation was read for. */
  readonly applies?: CitedFor;
}

export interface CitedFor {
  readonly place: string;
  readonly from: string;
  readonly to?: string;
}

/** The place a scope is in: the state where it names one, else the country. */
export const placeName = (scope: { country: string; state?: string | undefined }): string =>
  scope.state ? `${scope.country}-${scope.state}` : scope.country;

/** Whether a citation was read for this place and for every day of these dates. */
export function citationFits(
  applies: CitedFor | undefined,
  version: {
    scope: { country: string; state?: string | undefined };
    effectiveFrom: string;
    effectiveTo?: string | undefined;
  },
): boolean {
  if (!applies || applies.place !== placeName(version.scope)) return false;
  if (version.effectiveFrom < applies.from) return false;
  return (
    applies.to === undefined ||
    (version.effectiveTo !== undefined && version.effectiveTo <= applies.to)
  );
}

/** `states` for a text that gives the months of deduction but not the whole calendar. */
export const deductionMonths = (months: readonly number[]): string =>
  `deduction_months:${[...months].sort((a, b) => a - b).join(',')}`;

/** Whether a citation that records `states` states this value. */
export function statesValue(states: string | undefined, value: FieldValue): boolean {
  if (states === undefined) return false;
  if (states === stableStringify(value)) return true;
  if (value.kind !== 'calendar') return false;
  const deduction = value.entries.find((e) => e.id === 'deduction');
  return !!deduction?.months && states === deductionMonths(deduction.months);
}

export interface FieldProvenance {
  readonly sources: readonly SourceRef[];
  readonly confidence: Confidence;
  /** What the reviewer must confirm for this value. */
  readonly review: string;
  /** Disagreements between sources, gaps, assumptions. */
  readonly note?: string;
}

/** Provenance per version id, then per field name. */
export type ProvenanceIndex = Readonly<Record<string, Readonly<Record<string, FieldProvenance>>>>;

export const ACCESSED = '2026-11-19';

const ref = (
  id: string,
  title: string,
  kind: SourceRef['kind'],
  url?: string,
  accessed: string | undefined = ACCESSED,
): SourceRef => ({ id, title, kind, ...(url ? { url, accessed } : {}) });

/**
 * Every source consulted. Titles describe the document; URLs are the exact pages read. Where a
 * primary document was located but could not be read (403, certificate error, scanned PDF), the
 * value is graded by what was actually read, and the note says so.
 */
export const SOURCES = {
  catalogue: ref(
    'catalogue',
    'docs/COMPLIANCE.md rule catalogue (unverified seed hints, Nov 2026)',
    'catalogue',
  ),
  policy: ref(
    'policy',
    'Company policy default proposed by WP-31 (no statute sets this value)',
    'catalogue',
  ),
  modelKnowledge: ref(
    'model_knowledge',
    'General knowledge of the Act text; no source reached in the WP-31 session',
    'catalogue',
  ),

  // ---- Labour Codes: commencement, wages, social security
  codesCommencement: ref(
    'codes_commencement',
    'LiveLaw: Centre brings four Labour Codes into operation w.e.f. 21 Nov 2025 (S.O. 5319(E)–5322(E))',
    'secondary',
    'https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772',
  ),
  ffTwoDays: ref(
    'ff_two_days',
    'LiveLaw: Two working days — Code on Wages s.17(2) and final settlement',
    'secondary',
    'https://www.livelaw.in/articles/two-working-days-code-wages-employee-final-settlement-552780',
  ),
  gratuityCeiling: ref(
    'gratuity_ceiling',
    'HelloBanker: MoLE letter of 3 Aug 2026 — gratuity ceiling remains ₹20 lakh under the SS Code',
    'secondary',
    'https://hellobanker.in/?p=87268',
  ),
  bonusNotifications: ref(
    'bonus_notifications',
    'SCC Online: Centre notifies bonus eligibility (₹21,000) and calculation (₹7,000 or minimum wage) under Code on Wages s.26, 25 Aug 2026, retrospective from 21 Nov 2025',
    'secondary',
    'https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/',
  ),

  // ---- PF
  pfGazette25000: ref(
    'pf_so_5109',
    'Gazette of India S.O. 5109(E), 17 Sep 2026: wage ceiling ₹25,000 for Chapter III of the SS Code (copy of the Gazette page hosted by Fox Mandal)',
    'secondary',
    'https://foxmandal.in/wp-content/uploads/2026/09/epfo-gazette.pdf',
  ),
  pfCeiling15000Code: ref(
    'pf_so_2702',
    'SCC Online: S.O. 2702(E) of 29 May 2026 notifies ₹15,000 wage ceiling under SS Code s.2(89)',
    'secondary',
    'https://www.scconline.com/blog/post/2026/06/01/15000-wage-ceiling-epf-coverage-membership-contributions/',
  ),
  pfFaq: ref(
    'pf_faq_kpmg',
    'KPMG Tax Flash (26 Sep 2026) summarising EPFO FAQs on the ₹25,000 wage ceiling (12% / 8.33% EPS / 3.67% EPF; Sept 2026 apportioned)',
    'secondary',
    'https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf',
  ),
  pfFoxMandal: ref(
    'pf_foxmandal',
    'Fox Mandal: EPFO wage ceiling raised — S.O. 5109(E) supersedes S.O. 2702(E)',
    'secondary',
    'https://foxmandal.in/news/epfo-wage-ceiling-raised-what-employers-need-to-do-now/',
  ),

  // ---- ESI
  esiStatus: ref(
    'esi_status',
    'Lakshmikumaran & Sridharan (via Legal500): Status of ESI compliance under the SS Code — r.19 SS (Central) Rules 2026, ₹21,000 ceiling per MoLE FAQ 16 Mar 2026, ESI rules saved to 20 Nov 2026',
    'secondary',
    'https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review',
  ),
  esiRule19: ref(
    'esi_rule_19',
    'TaxClue: Rule 19 SS (Central) Rules 2026 — ESI 3.25% employer, 0.75% employee, each rounded to the next higher rupee; employer-share relief for disabled employees up to 3 years',
    'secondary',
    'https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/',
  ),

  // ---- Income tax
  itPortalAy2627: ref(
    'it_portal_ay2627',
    'Income Tax Department e-filing portal: Salaried individuals for AY 2026-27 (slabs, 87A rebate, surcharge, cess)',
    'primary',
    'https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1',
  ),
  itAct2025Pdf: ref(
    'it_act_2025_pdf',
    'Income-tax Act, 2025 as amended by Finance Act 2026 (incometaxindia.gov.in PDF; returned 403 — only a search excerpt was read)',
    'primary',
    'https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf',
  ),
  itTaxaj2627: ref(
    'it_taxaj_2627',
    'TAXAJ: Income tax slab rates tax year 2026-27 under the Income-tax Act 2025 (Aug 2026)',
    'secondary',
    'https://www.taxaj.com/learn/new-incometax-slab-rates/',
  ),
  itForms2025: ref(
    'it_forms_2025',
    'Zoho Payroll Academy: New Income Tax Act — s.392 salary TDS, Form 130 (Rule 215), Form 138 (Rule 219), quarterly due dates',
    'secondary',
    'https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html',
  ),
  // ---- Income tax on salary (WP-35)
  itBill2025Passed: ref(
    'it_bill_2025_passed',
    'The Income-tax Bill, 2025 (Bill No. 104-C of 2025) as passed by Lok Sabha, 11 Aug 2025 (PRS copy; the Bill text, not the enacted Act as amended by the Finance Act 2026) — ss.17, 19, 22, 109, 123, 124, 126, 153, 156, 157, 202, 392, Schedule III',
    'secondary',
    'https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf',
  ),
  itSectionMap: ref(
    'it_section_map',
    'TaxGuru: Income-tax Act 2025 vs 1961 section mapping cheat sheet (secondary concordance)',
    'secondary',
    'https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html',
  ),
  itRules2026Kpmg: ref(
    'it_rules_2026_kpmg',
    'KPMG GMS Flash Alert 2026-081: Income-tax Rules 2026 notified 20 Mar 2026 — HRA 50% cities, children education / hostel allowance, motor car perquisite (old and new values)',
    'secondary',
    'https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html',
  ),
  itCircular2023: ref(
    'it_circular_04_2023',
    'Taxmann: CBDT Circular No. 04/2023 (5 Apr 2023) — employer seeks each employee’s intended regime for TDS each year; without intimation, TDS under the default (new) regime',
    'secondary',
    'https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt',
  ),

  // ---- Professional tax
  ptMaharashtra: ref(
    'pt_mh',
    'greytHR support: revised professional tax rates in Maharashtra (men ₹7,500 / ₹10,000 bands; women exempt to ₹25,000; Feb ₹300)',
    'secondary',
    'https://greythr.freshdesk.com/support/solutions/articles/1060000050524-what-are-the-revised-rates-of-professional-tax-in-maharashtra-',
  ),
  ptKarnataka: ref(
    'pt_ka',
    'Lexplosion: Karnataka notifies revised PT under the KTPTCE (Amendment) Act 2025 — ₹200/month, ₹300 in February, ≥ ₹25,000, w.e.f. 1 Apr 2025',
    'secondary',
    'https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/',
  ),
  ptGujarat: ref(
    'pt_gj',
    'ClearTax: Professional tax Gujarat (nil up to ₹12,000; ₹200 above)',
    'secondary',
    'https://cleartax.in/s/professional-tax-gujarat',
  ),
  ptChennai: ref(
    'pt_tn',
    'DT Next: Chennai Corporation resolution to raise half-yearly professional tax by 35% for ₹21,001–₹60,000 (2024)',
    'secondary',
    'https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436',
  ),

  // ---- LWF
  lwfMaharashtra: ref(
    'lwf_mh',
    'CalcGuru: Labour Welfare Fund Maharashtra — s.6BB as substituted by Maharashtra Act 25 of 2024 (₹25 / ₹75 per half-year)',
    'secondary',
    'https://calcguru.in/?p=8383',
  ),
  lwfStates: ref(
    'lwf_states',
    'CalcGuru: Labour Welfare Fund India 2026 — every state rate',
    'secondary',
    'https://calcguru.in/?p=8381',
  ),

  // ---- Minimum wage
  mwDelhi2023: ref(
    'mw_dl_2023',
    'Govt of NCT of Delhi, Office of the Labour Commissioner, Order F.No.(142)/02/MW/VIII/Part file/429-443 dated 20 Apr 2023 (DA w.e.f. 1 Apr 2023)',
    'primary',
    'https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf',
  ),

  // ---- Holidays
  nfhKarnataka: ref(
    'nfh_ka',
    'greytHR wiki: Karnataka Industrial Establishments (National and Festival Holidays) Act 1963 — 10 holidays (amended s.3); s.5(2) twice wages or wages plus substituted holiday',
    'secondary',
    'https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/',
  ),
} as const satisfies Record<string, SourceRef>;

export type SourceKey = keyof typeof SOURCES;

/** Shorthand for a field's provenance. */
export function prov(
  confidence: Confidence,
  sources: readonly SourceKey[],
  review: string,
  note?: string,
): FieldProvenance {
  return {
    confidence,
    sources: sources.map((k) => SOURCES[k]),
    review,
    ...(note !== undefined ? { note } : {}),
  };
}

const ORDER: Record<Confidence, number> = { assumed: 0, secondary_only: 1, primary_confirmed: 2 };

/** The weakest confidence among fields (a version is only as good as its weakest value). */
export function lowestConfidence(list: readonly FieldProvenance[]): Confidence {
  return list.reduce<Confidence>(
    (low, p) => (ORDER[p.confidence] < ORDER[low] ? p.confidence : low),
    'primary_confirmed',
  );
}
