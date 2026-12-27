/**
 * Sign-off list for the consultant, rendered from the seeded data (pure; the test
 * `signoff.test.ts` writes it to docs/compliance/SIGNOFF.md and fails when it drifts).
 */
import type { RuleBook } from '../book';
import { RulesError } from '../errors';
import type { FieldValue, PackDefinition, RuleVersion, Scope } from '../model';
import { rational } from '../rational';
import { formatRupees } from '../values';
import { isRegimeSelectorKey } from '../validate';
import {
  CONFIDENCE_LABEL,
  type Confidence,
  type FieldProvenance,
  type SourceRef,
} from './provenance';
import { SEEDED_STATES, STATE_NAMES, type Seeded } from './seed';

export const OPEN_QUESTIONS: readonly string[] = [
  'Who is a “worker” under OSH Code s.2(1)(zzl): the pack holds ₹18,000 a month for supervisors. Has a central notification changed it, and which of the company’s roles are managerial or administrative in fact? The check list compares the wages definition’s `code_wages` with it: confirm that is the “wages” of s.2(1)(zzj).',
  'Delhi labour welfare fund: open the Delhi Labour Welfare Board page cited for it and check the contribution provisions; the page’s title lists other subjects first.',
  'Which states and local bodies do the company’s offices and sites fall under? Only MH, GJ, RJ, KA, TN and DL are seeded; Tamil Nadu professional tax is seeded with Greater Chennai Corporation rates.',
  'For office staff, does each state’s Shops and Establishments Act or the OSH Code (with state rules) govern working hours, overtime and leave, and from when? All six states are seeded as old Act (state S&E values are assumed, not checked).',
  'Code wage definition (from 21 Nov 2025): employer PF contributions and statutory bonus are among exclusions (a)–(i) in the half test (Code on Wages s.2(y), SS Code s.2(88)), and ESI is tested on wages so defined, not on gross pay. Confirm the rounding of the add-back and the treatment of pay in kind.',
  'PF: for 1 Apr 2025 – 20 Nov 2025, were universally paid allowances PF wages (Vivekananda Vidyamandir, 2019)? Which employees above ₹25,000 contribute on full wages rather than the ceiling? Who became an EPS member on 17 Sep 2026?',
  'ESI: from 21 Nov 2026 is a covered employee still covered to the end of the contribution period? The proviso to r.50 was superseded by S.O. 6339(E) and no replacement was seen. Before 8 May 2026 the pack gives no employer waiver for employees with disability, while r.51A gave one for up to three years.',
  'Bonus under the Code: has the appropriate (state) government for each office notified the ₹21,000 / ₹7,000 ceilings? Which minimum wage applies in the calculation ceiling?',
  'Gratuity for fixed-term staff under the Code: s.53(2) says pro rata, Central Rules r.33 rounds a part year over six months up. Which applies? A deceased employee is also paid pro rata, which the formula does not do.',
  'Working hours and leave: the Shops and Establishments Acts differ from the seeded values in several states (listed below). Which State’s Act governs each office, and are the texts read the current ones?',
  'Income tax 2026-27: confirm the Income-tax Act 2025 rates, the rebate section (156 or 202), the standard-deduction provision, Form 130 / Form 138 and the TDS due dates in the Income-tax Rules 2026.',
  'Minimum wages: provide the current orders (zone × skill, with VDA) for every state with staff; none could be read, so minimum_wage blocks payroll everywhere.',
  'LWF: confirm Delhi applies to salaried staff at all, Tamil Nadu amounts and due date, Karnataka’s change date from ₹20/₹40 to ₹50/₹100, and which managerial/supervisory staff each state excludes.',
  'PF in September 2026: EPFO requires 1–16 and 17–30 September computed separately. Is the monthly ceiling (₹15,000 / ₹25,000) applied to each part as is, or pro rata by days like the wages? The data gives both segments; the method is WP-32’s and needs your answer.',
  'Rounding: confirm nearest-rupee PF, next-rupee ESI, nearest-rupee gratuity and bonus, paisa rounding of the Code add-back, and rounding down of the deduction cap.',
  'Final settlement (WP-37): gratuity counts completed months only, so 6 months and some days is not "more than six months". Should days count? Is the 4 years 240 days reading of continuous service to be applied?',
  'Wage categories (WP-37): gratuity and other payments on leaving are put in the new `terminal_benefits` category (Code s.2(y)(j)/(k): counted in no wage base and no remuneration total, outside the 50% proviso) — confirm. Leave encashment on separation and notice pay are not covered by that: the demo policy counts both as wages (`other_allowances`) until you rule; confirm their category. Professional tax is levied by the engine on the month’s gross, which includes these payments: confirm whether they count for PT.',
  'Final settlement (WP-37): does the deduction cap (50% of wages) apply to recovering a notice shortfall from final dues? Today the payroll engine caps it and the rest is shown as recoverable from the person.',
  'Final settlement (WP-37): leave encashment exemption — the settlement uses the last full month’s basic + DA as the ten-month average salary and the days encashed (30 per completed year) as the leave earned; confirm or supply the leave taken over the whole service.',
  'Final settlement (WP-37): the deadline (2 working days of leaving under the Code) counts working days by the holiday calendar and the weekly off of the person’s location; confirm which calendar applies and whether state rules extend it.',
  'Statutory bonus (WP-37): days worked are taken as the paid days of each month (leave with wages counted); confirm, and confirm that a month above the eligibility wage earns no statutory bonus even if other months qualify.',
  'Salary TDS regime (WP-35): may an employee change the regime intimated for TDS during the year, and up to which month? Seeded `regime_change_until_month` = 0 (no change) for both years; Circular 04/2023 (1961 Act) as read does not say, and no 2025-Act instruction was located.',
  'Salary TDS under the 2025 Act (WP-35): name the Income-tax Rules 2026 forms replacing Form 12BB (claims, s.392(5)(b)) and Form 12B (previous employer, s.392(4)(a)(i)) — seeded blank; confirm the rule prescribing HRA limits and the 50 % city list (secondary sources: rule 279; Ahmedabad, Bengaluru, Hyderabad and Pune added from 1 Apr 2026) and the children education / hostel amounts (₹3,000 / ₹9,000).',
  'Salary for HRA and the employer-NPS limit (WP-35): seeded as basic + DA wage categories. Does the company’s DA form part of retirement benefits, and is any turnover-based commission paid (both change “salary”)?',
  'Motor car perquisite for FY 2025-26 (WP-35): KPMG gives ₹1,800 / ₹2,400 (+ ₹900 driver) as the pre-2026 values; some secondary sources state ₹5,000 / ₹7,000 earlier. Which applied up to 31 Mar 2026?',
  'TDS rounding per pay period (WP-35): seeded nearest rupee; the 2025 Bill’s rounding section (s.516) speaks of any amount payable rounded to ₹10. Confirm the rule for each TDS deduction under both Acts.',
  'Payments after leaving (WP-39, pack `after_exit_payments`): an amount paid through payroll after the person left (a statutory bonus or ex-gratia today; arrears, incentives or refunds later). Demo: PF, ESI, professional tax and LWF are NOT worked out on it (`pf_applies`, `esi_applies`, `professional_tax_applies`, `lwf_applies` = false). Decide each; if PF or ESI apply, say for which wage month or contribution period, and whether the Code’s 50 % add-back is tested on the payment alone (a statutory bonus paid on its own would then be half PF wages).',
  'Tax on a payment after leaving (WP-39): the payroll works out the tax for the tax year of payment as if the person left in that month (no months left to spread over), on what this employer (the paying legal entity) paid and deducted that year, decided for the build because each employer deducts on what it paid (another entity’s pay of the year is not counted here, while regular monthly runs still count every entity’s, which is also to confirm), in the last regime on record (else the default regime). With no PAN on record the demo rule deducts the higher of that tax and 20 % of the taxable payment (s.206AA; the 2025-Act reference is blank), but nothing when the year’s income stays below the taxable limit. Confirm, and confirm the quarterly statement and the annual certificate report such a payment under the same section as salary.',
  'Dues of an employee who has died (WP-39): the build never pays them through payroll after exit (to the person’s own account under their PAN); a statutory bonus or other amount due goes to the nominee or legal heirs outside payroll. Confirm, and say how its tax is deducted and reported when it is paid to a nominee or heirs.',
  'Deduction sections under the 2025 Act (WP-35): sources disagree whether pension-fund (80CCC) and own NPS (80CCD(1)) contributions sit in s.123 (Schedule XV) or s.124; donations are taken at the qualifying amount declared (fund-wise limits and the 10 % cap not modelled) — acceptable for TDS?',
];

export const ENGINE_GAPS: readonly {
  readonly gap: string;
  readonly example: string;
  readonly workaround: string;
}[] = [
  {
    gap: 'Provenance is per version, not per value',
    example:
      'pf.IN.2026-09-17 mixes a primary-confirmed ceiling with assumed rounding rules; RuleVersion has one `source` (≤1000 chars) and one `verified` flag.',
    workaround:
      'Per-field provenance kept beside the data (STATUTORY_PROVENANCE); WP-06 must store it and support per-field sign-off before a version is marked verified.',
  },
  {
    gap: 'Formula and components fields cannot read other formula/components fields',
    example: 'pf.contribution needs wages_definition.bases.pf_wage.',
    workaround:
      'WP-32 evaluates wages_definition.bases first and passes pf_wage, esi_wage, bonus_wage, gratuity_wage as variables.',
  },
  {
    gap: 'No “lower bound of the matched slab row” function',
    example: 'Surcharge marginal relief needs the threshold of the band the income falls in.',
    workaround:
      'income_tax.*_surcharge_floor duplicates the bands as a money slab table; a test keeps it aligned with *_surcharge_rates.',
  },
  {
    gap: 'Due dates are not moved for holidays or weekends; no “N working days after an event”',
    example:
      'TDS deposit due 7 Jun 2026 (a Sunday); full and final settlement within 2 working days of exit.',
    workaround:
      'Calendar gives the statutory date; wage_payment.final_settlement_working_days is a count that WP-32 applies with the holiday calendar.',
  },
  {
    gap: 'Lookups are exact-key only (no ranges, no wildcards)',
    example:
      'Minimum-wage zone depends on district or city population; experience bands cannot be expressed.',
    workaround: 'HR maps each office to a zone key; minimum_wage looks up zone × skill.',
  },
  {
    gap: 'Scope has no locality level below state',
    example:
      'Tamil Nadu professional tax is levied per local body (Chennai rates seeded at state scope).',
    workaround: 'Seed per-office differences with entity scope (one entity per office) if needed.',
  },
  {
    gap: 'No list field kind; no number-to-text conversion in formulas',
    example: 'Deduction months for half-yearly LWF / PT.',
    workaround:
      'Encoded as a calendar entry `deduction` whose `months` are the deduction months; WP-32 calls dueDate(…, "deduction", month).',
  },
  {
    gap: 'Components cannot iterate over a variable-length list (months, rent stretches, deduction heads)',
    example:
      'HRA exemption is tested for each stretch of months with the same rent and city; the number of stretches varies per employee.',
    workaround:
      'WP-35: the calculator evaluates income_tax.hra_exemption once per stretch and sums; deduction heads are the claim_<head> variables of income_tax.deductions (a new head is a pack-definition change).',
  },
  {
    gap: 'Mid-month rule change needs wage apportioning',
    example:
      'PF ceiling ₹15,000 → ₹25,000 on 17 Sep 2026; EPFO requires 1–16 and 17–30 September computed separately in one ECR.',
    workaround:
      'resolvePeriod gives the two segments; WP-32 apportions wages by days and evaluates pf.contribution per segment (see boundaries.test.ts).',
  },
];

export type BlockerStatus = 'no_rule' | 'unverified' | 'verified';

/** Status of each pack for each state on a date: no_rule blocks payroll; unverified blocks locking. */
export function payrollBlockers(
  book: RuleBook,
  packs: readonly PackDefinition[],
  date: string,
  states: readonly string[] = SEEDED_STATES,
): Record<string, Record<string, BlockerStatus>> {
  const out: Record<string, Record<string, BlockerStatus>> = {};
  for (const pack of packs) {
    const row: Record<string, BlockerStatus> = {};
    for (const state of states) {
      try {
        const r = book.resolve(pack.key, { date, scope: { country: 'IN', state } });
        const all = r.versionIds.map((id) => book.version(id));
        row[state] = all.every((v) => v.verified) ? 'verified' : 'unverified';
      } catch (error) {
        if (error instanceof RulesError && (error.code === 'NO_RULE' || error.code === 'NO_REGIME'))
          row[state] = 'no_rule';
        else throw error;
      }
    }
    out[pack.key] = row;
  }
  return out;
}

const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ');
const rupees = (paise: string) => formatRupees(rational(BigInt(paise))).replace(/\.00$/, '');
const MONTHS = [
  '',
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** Short human-readable form of a seeded value. */
export function formatSeeded(value: FieldValue): string {
  switch (value.kind) {
    case 'money':
      return rupees(value.paise);
    case 'rate':
      return `${value.percent}%`;
    case 'count':
    case 'date':
      return value.value;
    case 'text':
      return value.value === '' ? '(empty)' : `“${value.value}”`;
    case 'boolean':
      return value.value ? 'yes' : 'no';
    case 'slabs': {
      const show = (v: string) => (value.result === 'money' ? rupees(v) : `${v}%`);
      const bound = (u: string | null) =>
        u === null ? 'above' : `≤ ${value.basis === 'money' ? rupees(u) : u}`;
      return value.rows
        .map((r) => {
          const overrides = r.monthOverrides
            ?.map((o) => `${MONTHS[o.month]} ${show(o.value)}`)
            .join(', ');
          return `${bound(r.upTo)}: ${show(r.value)}${overrides ? ` (${overrides})` : ''}`;
        })
        .join('; ')
        .concat(value.mode === 'progressive' ? ' [progressive]' : '');
    }
    case 'lookup':
      return value.rows
        .map(
          (r) => `${r.keys.join(' / ')}: ${value.result === 'money' ? rupees(r.value) : r.value}`,
        )
        .join('; ')
        .concat(value.default !== undefined ? `; default ${value.default}` : '');
    case 'calendar':
      if (value.entries.length === 0) return '(no dates)';
      return value.entries
        .map((e) => {
          const months = e.months ? ` [${e.months.map((m) => MONTHS[m]).join(', ')}]` : '';
          const over = e.overrides
            ?.map((o) => `${MONTHS[o.month]}: day ${o.day} +${o.monthOffset}m`)
            .join(', ');
          return `${e.id}${months}: day ${e.day} +${e.monthOffset}m${over ? ` (${over})` : ''}`;
        })
        .join('; ');
    case 'formula':
      return 'formula (see below)';
    case 'components':
      return `components: ${value.components.map((c) => c.name).join(', ')} (see below)`;
  }
}

const dates = (from: string, to?: string) => `${from} → ${to ?? ''}`.trimEnd();
const scopeText = (s: Scope) => [s.country, s.state, s.entity, s.grade].filter(Boolean).join('/');
const sourceLinks = (p: FieldProvenance) =>
  p.sources
    .map(
      (s) =>
        `${s.url ? `[${s.id}](${s.url})` : s.id}${s.section ? ` ${s.section}` : ''}${s.kind === 'official_summary' ? ' (official summary)' : ''}`,
    )
    .join(', ');

/** Confirmed, but on nothing closer to the law than a department's own page or release. */
const onSummaryOnly = (p: FieldProvenance) =>
  p.confidence === 'primary_confirmed' && p.sources.every((s) => s.kind === 'official_summary');

export interface SignoffInput {
  readonly packs: readonly PackDefinition[];
  readonly seeds: readonly Seeded[];
  readonly book: RuleBook;
  readonly asOf: string;
}

/** The whole sign-off document as Markdown. */
export function renderSignoff({ packs, seeds, book, asOf }: SignoffInput): string {
  const out: string[] = [];
  const push = (...lines: string[]) => out.push(...lines);

  const fieldRows = seeds.flatMap((s) =>
    Object.entries(s.provenance).map(([field, p]) => ({ s, field, p })),
  );
  const counts: Record<Confidence, number> = {
    primary_confirmed: 0,
    secondary_only: 0,
    assumed: 0,
  };
  fieldRows.forEach((r) => counts[r.p.confidence]++);

  push(
    '# Statutory rule packs — sign-off list',
    '',
    `Generated from \`packages/rules/src/packs\` by \`signoff.test.ts\` (do not edit by hand: change the data, then run \`pnpm exec vitest run packages/rules -u\`). Research as of ${asOf}.`,
    '',
    '**Nothing below is verified.** Every version is seeded with `verified: false`. Work pack by pack: confirm or correct each value against the source, then mark the version verified in the rules screen (maker-checker). Payroll for a state cannot be locked while any pack it uses is unverified.',
    '',
    `Totals: ${packs.length} packs, ${seeds.length} versions (incl. regime selectors), ${fieldRows.length} seeded values — ${counts.primary_confirmed} primary confirmed, ${counts.secondary_only} secondary only, ${counts.assumed} assumed from catalogue / general knowledge.`,
    '',
    'Confidence: **primary confirmed** = read in a gazette, Act or government page; **secondary only** = law-firm, news or payroll-vendor summary; **assumed** = catalogue hint, policy proposal or general knowledge with no source read.',
    '',
    '## Open questions for the consultant',
    '',
    ...OPEN_QUESTIONS.map((q, i) => `${i + 1}. ${q}`),
    '',
    `## Payroll blockers by state (as of ${asOf})`,
    '',
    '`no data` = no version resolves, payroll cannot run for that state; `unverified` = runs but cannot be locked.',
    '',
    `| Pack | ${SEEDED_STATES.map((s) => `${STATE_NAMES[s]} (${s})`).join(' | ')} |`,
    `|---|${SEEDED_STATES.map(() => '---').join('|')}|`,
  );
  const blockers = payrollBlockers(book, packs, asOf);
  for (const pack of packs) {
    const row = blockers[pack.key] ?? {};
    push(
      `| ${pack.key} | ${SEEDED_STATES.map((s) => (row[s] === 'no_rule' ? '**no data**' : (row[s] ?? ''))).join(' | ')} |`,
    );
  }
  push(
    '',
    'Any other state: every state-scoped pack (professional_tax, lwf, minimum_wage, working_hours, leave_statutory) has no data and blocks payroll until seeded.',
  );

  push(
    '',
    '## Engine gaps',
    '',
    '| Gap | Example | Workaround in the seeded data |',
    '|---|---|---|',
  );
  for (const g of ENGINE_GAPS)
    push(`| ${cell(g.gap)} | ${cell(g.example)} | ${cell(g.workaround)} |`);

  push(
    '',
    '## Adding a state or a new version (data only)',
    '',
    '1. State packs: add a `seed({ scope: inState(<code>), … })` entry to `professional-tax.ts`, `lwf.ts`, `minimum-wage.ts` and the `STATE_HOURS` / `STATE_LEAVE` tables in `working-time.ts`, each field with a `prov(…)` record.',
    '2. Regime selectors: add the state code to `SEEDED_STATES` in `seed.ts` (selectors for every regime-aware pack are generated per state).',
    '3. New effective-dated value: close the current version with `effectiveTo` = the day before, add a new version from the change date. Never edit an approved version’s values.',
    '4. Run `pnpm exec vitest run packages/rules -u` to regenerate this list, then `pnpm check`.',
  );

  const placeAndDates = (v: RuleVersion) =>
    `${scopeText(v.scope)}${v.regime ? ` ${v.regime}` : ''} ${dates(v.effectiveFrom, v.effectiveTo)}`;
  /** A section of its own with its count in rows, rows with the same words on one line. */
  const section = (
    title: string,
    intro: string,
    said: (p: FieldProvenance) => string | undefined,
  ) => {
    const groups = new Map<string, { name: string; text: string; places: string[] }>();
    let count = 0;
    for (const r of fieldRows) {
      const text = said(r.p);
      if (text === undefined) continue;
      count += 1;
      const name = `${r.s.version.packKey}.${r.field}`;
      const entry = groups.get(`${name}|${text}`) ?? { name, text, places: [] };
      entry.places.push(placeAndDates(r.s.version));
      groups.set(`${name}|${text}`, entry);
    }
    push('', `## ${title} — ${count} rows`, '', intro, '');
    for (const g of groups.values()) push(`- \`${g.name}\` (${g.places.join('; ')}) — ${g.text}`);
  };
  const after = (p: FieldProvenance, start: string) =>
    p.note?.startsWith(start) ? p.note.slice(start.length).trim() : undefined;
  section(
    'Where the primary text differs from the seeded value',
    'No value was changed. A change is a new effective-dated version, which changes pay: the CA decides.',
    (p) => after(p, 'DIFFERS:'),
  );
  section(
    'Central sphere only',
    'Read in a central notification or the Central Rules, which do not usually govern a private establishment. Find the State’s text.',
    (p) => after(p, 'Central sphere only:'),
  );
  section(
    'To confirm (a government text is cited)',
    'A government text is cited but leaves the point open. Not confirmed.',
    (p) => after(p, 'To confirm:'),
  );
  section(
    'Confirmed on an official summary only',
    'A department’s own page or press release states the figure; the Act, Rules or notification was not read for it.',
    (p) =>
      onSummaryOnly(p) ? p.sources.map((x) => `${x.title}, ${x.section}`).join('; ') : undefined,
  );

  const lowRows = fieldRows.filter((r) => r.p.confidence === 'assumed');
  push('', `## Low-confidence values (assumed) — ${lowRows.length}`, '');
  const lowGroups = new Map<string, string[]>();
  for (const r of lowRows) {
    const key = `${r.s.version.packKey}.${r.field}`;
    const list = lowGroups.get(key) ?? [];
    list.push(
      `${scopeText(r.s.version.scope)}${r.s.version.regime ? ` ${r.s.version.regime}` : ''} ${dates(r.s.version.effectiveFrom, r.s.version.effectiveTo)}`,
    );
    lowGroups.set(key, list);
  }
  for (const [key, list] of lowGroups) push(`- \`${key}\` — ${list.join('; ')}`);

  push('', '## Values to confirm, by pack');
  const selectorSeeds = seeds.filter((s) => isRegimeSelectorKey(s.version.packKey));
  for (const pack of packs) {
    const packSeeds = seeds.filter((s) => s.version.packKey === pack.key);
    push(
      '',
      `### \`${pack.key}\` — ${pack.label}${pack.regimeAware ? ' (regime-aware)' : ''}`,
      '',
      '| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |',
      '|---|---|---|---|---|---|---|---|',
    );
    const formulas = new Map<string, string[]>();
    for (const s of packSeeds) {
      const v = s.version;
      for (const spec of pack.fields) {
        const value = v.values[spec.name];
        const p = s.provenance[spec.name];
        if (!value || !p) continue;
        const confirm = p.note ? `${p.review} _Note: ${p.note}_` : p.review;
        push(
          `| ${spec.name} | ${scopeText(v.scope)} | ${v.regime ?? ''} | ${dates(v.effectiveFrom, v.effectiveTo)} | ${cell(formatSeeded(value))} | ${sourceLinks(p)} | ${onSummaryOnly(p) ? 'official summary only' : CONFIDENCE_LABEL[p.confidence]} | ${cell(confirm)} |`,
        );
        const text =
          value.kind === 'formula'
            ? value.source
            : value.kind === 'components'
              ? value.components
                  .map(
                    (c) =>
                      `${c.name} = ${c.formula}${c.eligibility ? `   [only when ${c.eligibility}]` : ''}`,
                  )
                  .join('\n')
              : undefined;
        if (text !== undefined) {
          const where = `${spec.name}: ${scopeText(v.scope)}${v.regime ? ` ${v.regime}` : ''} ${dates(v.effectiveFrom, v.effectiveTo)}`;
          const list = formulas.get(text) ?? [];
          list.push(where);
          formulas.set(text, list);
        }
      }
    }
    for (const [text, where] of formulas)
      push('', `Formula — ${where.join('; ')}:`, '', '```', text, '```');
    const selectors = selectorSeeds.filter((s) => s.version.packKey === `${pack.key}:regime`);
    if (selectors.length > 0) {
      push(
        '',
        `Regime selector \`${pack.key}:regime\`:`,
        '',
        '| Scope | Effective | Regime | Confidence | Reviewer must confirm |',
        '|---|---|---|---|---|',
      );
      for (const s of selectors) {
        const p = s.provenance['regime'] as FieldProvenance;
        const value = s.version.values['regime'];
        push(
          `| ${scopeText(s.version.scope)} | ${dates(s.version.effectiveFrom, s.version.effectiveTo)} | ${value?.kind === 'text' ? value.value : ''} | ${CONFIDENCE_LABEL[p.confidence]} | ${cell(p.review)} |`,
        );
      }
    }
  }

  const sources = new Map<string, SourceRef>();
  fieldRows.forEach((r) => r.p.sources.forEach((s) => sources.set(s.id, s)));
  push(
    '',
    '## Sources',
    '',
    '| Id | Document | Issued by | Number | Dated | Kind | Accessed |',
    '|---|---|---|---|---|---|---|',
  );
  for (const s of [...sources.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    push(
      `| ${s.id} | ${cell(s.url ? `[${s.title}](${s.url})` : s.title)} | ${cell(s.issuer ?? '')} | ${cell(s.number ?? '')} | ${s.date ?? ''} | ${s.kind.replace('_', ' ')} | ${s.accessed ?? ''} |`,
    );
  }
  push('');
  return out.join('\n');
}
