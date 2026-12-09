/**
 * `wages_definition` — wage base per statutory purpose (regime-aware).
 *
 * Inputs: the month's pay split into the categories the law names. WP-32 maps every salary
 * component to exactly one category variable below and sums them. The `bases` components then
 * give the same output names under both regimes, so downstream packs never branch on regime:
 *   basic_da, excluded_total, total_remuneration, add_back, code_wages, pf_wage, esi_wage,
 *   esi_coverage_wage, bonus_wage, gratuity_wage, ordinary_rate_wage, basic_da_share.
 * new_code: Code on Wages s.2(y) / SS Code s.2(88) — exclusions (a)–(i) above
 * `exclusion_cap_share` of all remuneration are added back to wages.
 * old_act: separate definitions in the EPF Act s.2(b), ESI Act s.2(22), Payment of Bonus Act
 * s.2(21) and Payment of Gratuity Act s.2(s).
 */
import type { PackDefinition } from '../model';
import { prov } from './provenance';
import { BASELINE, CODES_IN_FORCE, IN, bool, components, rate, seed, type Seeded } from './seed';

const money = 'money' as const;

export const WAGE_CATEGORY_VARIABLES = [
  'basic',
  'da',
  'retaining_allowance',
  'hra',
  'conveyance',
  'overtime',
  'commission',
  'statutory_bonus',
  'employer_contributions',
  'special_expenses',
  'other_excluded',
  'other_allowances',
  'terminal_benefits',
] as const;

/**
 * Payments on leaving that the Code keeps outside wages and outside the 50 % proviso: s.2(y)(j)
 * gratuity and (k) retirement benefits / ex-gratia on termination (WP-37). No `bases` formula reads
 * it, so an amount here counts in no wage base and in no remuneration total. For settlement,
 * bonus-run and gratuity lines only: a salary structure may not use it (compensation refuses it).
 */
export const TERMINAL_BENEFITS_CATEGORY = 'terminal_benefits' as const;

export const wagesDefinitionPack: PackDefinition = {
  key: 'wages_definition',
  label: 'Wage definition and wage bases',
  description:
    'Wage base for PF, ESI, bonus, gratuity and overtime. Variables are the month’s pay by legal category: basic, da, retaining_allowance; Code exclusions (a)–(i): statutory_bonus (a), other_excluded (b, g: house accommodation, award amounts), employer_contributions (c), conveyance (d), special_expenses (e), hra (f), overtime (h), commission (i); other_allowances = every other allowance (e.g. special allowance); terminal_benefits = (j) gratuity and (k) retirement benefits or ex-gratia on termination, counted in no base and no total (settlement lines only, never a salary component).',
  regimeAware: true,
  fields: [
    {
      name: 'exclusion_cap_share',
      kind: 'rate',
      label: 'Exclusions above this share of all remuneration are added back',
    },
    {
      name: 'pf_includes_other_allowances',
      kind: 'boolean',
      label: 'PF wage includes universally paid other allowances',
    },
    {
      name: 'bases',
      kind: 'components',
      label: 'Wage bases per purpose',
      variables: WAGE_CATEGORY_VARIABLES.map((name) => ({ name, type: money })),
    },
  ],
};

/**
 * The definition shipped before WP-37 added `terminal_benefits` (same fields, one variable fewer,
 * the earlier description). The rules seed upgrades a stored definition that is still exactly this
 * one; anything an administrator changed is left alone.
 */
export const wagesDefinitionPackBeforeWp37: PackDefinition = {
  ...wagesDefinitionPack,
  description:
    'Wage base for PF, ESI, bonus, gratuity and overtime. Variables are the month’s pay by legal category: basic, da, retaining_allowance; Code exclusions (a)–(i): statutory_bonus (a), other_excluded (b, g: house accommodation, award amounts), employer_contributions (c), conveyance (d), special_expenses (e), hra (f), overtime (h), commission (i); other_allowances = every other allowance (e.g. special allowance).',
  fields: wagesDefinitionPack.fields.map((f) =>
    f.kind === 'components'
      ? { ...f, variables: f.variables.filter((v) => v.name !== TERMINAL_BENEFITS_CATEGORY) }
      : f,
  ),
};

const COMMON_HEAD = [
  {
    name: 'basic_da',
    label: 'Basic + DA + retaining allowance',
    formula: 'basic + da + retaining_allowance',
  },
  {
    name: 'excluded_total',
    label: 'Code exclusions (a)–(i)',
    formula:
      'statutory_bonus + other_excluded + employer_contributions + conveyance + special_expenses + hra + overtime + commission',
  },
  {
    name: 'total_remuneration',
    label: 'All remuneration',
    formula: 'basic_da + other_allowances + excluded_total',
  },
];

const NEW_CODE_BASES = components([
  ...COMMON_HEAD,
  {
    name: 'add_back',
    label: 'Exclusions above the cap, added back',
    formula:
      'round_paise(max(excluded_total - total_remuneration * wages_definition.exclusion_cap_share, ₹0))',
  },
  {
    name: 'code_wages',
    label: 'Wages (Code definition)',
    formula: 'basic_da + other_allowances + add_back',
  },
  { name: 'pf_wage', label: 'PF wage', formula: 'code_wages' },
  { name: 'esi_wage', label: 'ESI contribution wage', formula: 'code_wages' },
  { name: 'esi_coverage_wage', label: 'ESI coverage-test wage', formula: 'code_wages' },
  { name: 'bonus_wage', label: 'Bonus wage', formula: 'code_wages' },
  { name: 'gratuity_wage', label: 'Gratuity wage', formula: 'code_wages' },
  {
    name: 'ordinary_rate_wage',
    label: 'Ordinary rate wage (overtime base)',
    formula: 'code_wages',
  },
  {
    name: 'basic_da_share',
    label: 'Basic + DA share of all remuneration',
    result: 'number',
    formula: 'if(total_remuneration > ₹0, basic_da / total_remuneration, 0)',
  },
]);

const OLD_ACT_BASES = components([
  ...COMMON_HEAD,
  { name: 'add_back', label: 'Not applicable before the Codes', formula: '₹0' },
  { name: 'code_wages', label: 'Not applicable before the Codes', formula: '₹0' },
  {
    name: 'pf_wage',
    label: 'PF wage (EPF Act s.2(b))',
    formula: 'basic_da + if(wages_definition.pf_includes_other_allowances, other_allowances, ₹0)',
  },
  {
    name: 'esi_wage',
    label: 'ESI contribution wage (ESI Act s.2(22))',
    formula: 'basic_da + other_allowances + hra + conveyance + overtime + commission',
  },
  {
    name: 'esi_coverage_wage',
    label: 'ESI coverage-test wage (overtime excluded)',
    formula: 'basic_da + other_allowances + hra + conveyance + commission',
  },
  { name: 'bonus_wage', label: 'Bonus salary (PB Act s.2(21))', formula: 'basic_da' },
  { name: 'gratuity_wage', label: 'Gratuity wage (PG Act s.2(s))', formula: 'basic_da' },
  {
    name: 'ordinary_rate_wage',
    label: 'Ordinary rate wage (overtime base)',
    formula: 'basic_da + other_allowances + hra + conveyance',
  },
  {
    name: 'basic_da_share',
    label: 'Basic + DA share of all remuneration',
    result: 'number',
    formula: 'if(total_remuneration > ₹0, basic_da / total_remuneration, 0)',
  },
]);

export const wagesDefinitionVersions: Seeded[] = [
  seed({
    packKey: 'wages_definition',
    scope: IN,
    regime: 'old_act',
    effectiveFrom: BASELINE,
    changeNote:
      'Separate wage definitions of the pre-Code Acts (EPF, ESI, Bonus, Gratuity). Used where the regime selector says old_act.',
    fields: {
      exclusion_cap_share: [
        rate('0'),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Confirm that no 50% add-back applied under the pre-Code Acts (value unused by the old_act formulas).',
        ),
      ],
      pf_includes_other_allowances: [
        bool(false),
        prov(
          'assumed',
          ['modelKnowledge'],
          'Decide whether universally paid allowances (e.g. special allowance) are PF wages for periods before 21 Nov 2025.',
          'Supreme Court, RPFC v. Vivekananda Vidyamandir (2019) held universally paid allowances are basic wages; many employers did not follow. Seeded false; arrears exposure is a consultant decision.',
        ),
      ],
      bases: [
        OLD_ACT_BASES,
        prov(
          'assumed',
          ['modelKnowledge', 'catalogue'],
          'Confirm each category mapping: ESI wage includes HRA, conveyance, overtime and commission and excludes annual bonus, employer contributions and special-expense reimbursement; ESI coverage test excludes overtime; ordinary rate wage includes HRA and conveyance.',
          'Written from the Act definitions as generally understood; Act texts were not re-read in the WP-31 session.',
        ),
      ],
    },
  }),
  seed({
    packKey: 'wages_definition',
    scope: IN,
    regime: 'new_code',
    effectiveFrom: CODES_IN_FORCE,
    changeNote:
      'Uniform Code definition of wages from 21 Nov 2025 with 50% add-back of excluded payments.',
    fields: {
      exclusion_cap_share: [
        rate('50'),
        prov(
          'secondary_only',
          ['codesCommencement', 'esiStatus', 'catalogue'],
          'Confirm 50% under Code on Wages s.2(y) proviso and that no other percentage has been notified.',
        ),
      ],
      pf_includes_other_allowances: [
        bool(true),
        prov(
          'assumed',
          ['catalogue'],
          'Confirm: under the Code every allowance not in exclusions (a)–(k) is wages, so this flag is informational (true) and unused by the new_code formulas.',
        ),
      ],
      bases: [
        NEW_CODE_BASES,
        prov(
          'assumed',
          ['codesCommencement', 'esiStatus', 'catalogue'],
          'Confirm (1) employer PF/pension contributions and statutory bonus count among exclusions (a)–(i) in the 50% test; (2) ESI contributions and the ESI coverage test both use Code wages (MoLE FAQ 16 Mar 2026 per L&S); (3) overtime base is Code wages; (4) add-back is rounded to the paisa.',
          'Remuneration in kind (second proviso, up to 15% deemed wages) and gratuity/retrenchment (j, k) are not modelled. L&S note the legal basis for ESI on Code wages is unsettled while s.29 is not operational.',
        ),
      ],
    },
  }),
];
