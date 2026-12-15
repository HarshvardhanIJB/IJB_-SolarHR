# Statutory rule packs — sign-off list

Generated from `packages/rules/src/packs` by `signoff.test.ts` (do not edit by hand: change the data, then run `pnpm exec vitest run packages/rules -u`). Research as of 2026-11-19.

**Nothing below is verified.** Every version is seeded with `verified: false`. Work pack by pack: confirm or correct each value against the source, then mark the version verified in the rules screen (maker-checker). Payroll for a state cannot be locked while any pack it uses is unverified.

Totals: 17 packs, 122 versions (incl. regime selectors), 586 seeded values — 21 primary confirmed, 217 secondary only, 348 assumed from catalogue / general knowledge.

Confidence: **primary confirmed** = read in a gazette, Act or government page; **secondary only** = law-firm, news or payroll-vendor summary; **assumed** = catalogue hint, policy proposal or general knowledge with no source read.

## Open questions for the consultant

1. Which states and local bodies do the company’s offices and sites fall under? Only MH, GJ, RJ, KA, TN and DL are seeded; Tamil Nadu professional tax is seeded with Greater Chennai Corporation rates.
2. For office staff, does each state’s Shops and Establishments Act or the OSH Code (with state rules) govern working hours, overtime and leave, and from when? All six states are seeded as old Act (state S&E values are assumed, not checked).
3. Code wage definition (from 21 Nov 2025): do employer PF contributions and statutory bonus count among the exclusions in the 50% test? Does ESI (contribution and coverage test) use Code wages?
4. PF: for 1 Apr 2025 – 20 Nov 2025, were universally paid allowances PF wages (Vivekananda Vidyamandir, 2019)? Which employees above ₹25,000 contribute on full wages rather than the ceiling? Who became an EPS member on 17 Sep 2026?
5. ESI: does the ₹21,000 ceiling, the ₹25,000 disability ceiling and the ₹176/day employee exemption continue under the SS (Central) Rules 2026 after the ESI rules’ saving period ends on 20 Nov 2026? Rule 19 or rule 22 for the rates?
6. Bonus under the Code: has the appropriate (state) government for each office notified the ₹21,000 / ₹7,000 ceilings? Which minimum wage applies in the calculation ceiling?
7. Gratuity for fixed-term staff under the Code: exact pro-rata service, or the more-than-six-months round-up (r.33)?
8. Income tax 2026-27: confirm the Income-tax Act 2025 rates, the rebate section (156 or 202), the standard-deduction provision, Form 130 / Form 138 and the TDS due dates in the Income-tax Rules 2026.
9. Minimum wages: provide the current orders (zone × skill, with VDA) for every state with staff; none could be read, so minimum_wage blocks payroll everywhere.
10. LWF: confirm Delhi applies to salaried staff at all, Tamil Nadu amounts and due date, Karnataka’s change date from ₹20/₹40 to ₹50/₹100, and which managerial/supervisory staff each state excludes.
11. PF in September 2026: EPFO requires 1–16 and 17–30 September computed separately. Is the monthly ceiling (₹15,000 / ₹25,000) applied to each part as is, or pro rata by days like the wages? The data gives both segments; the method is WP-32’s and needs your answer.
12. Rounding: confirm nearest-rupee PF, next-rupee ESI, nearest-rupee gratuity and bonus, paisa rounding of the Code add-back, and rounding down of the deduction cap.
13. Final settlement (WP-37): gratuity counts completed months only, so 6 months and some days is not "more than six months". Should days count? Is the 4 years 240 days reading of continuous service to be applied?
14. Wage categories (WP-37): gratuity and other payments on leaving are put in the new `terminal_benefits` category (Code s.2(y)(j)/(k): counted in no wage base and no remuneration total, outside the 50% proviso) — confirm. Leave encashment on separation and notice pay are not covered by that: the demo policy counts both as wages (`other_allowances`) until you rule; confirm their category. Professional tax is levied by the engine on the month’s gross, which includes these payments: confirm whether they count for PT.
15. Final settlement (WP-37): does the deduction cap (50% of wages) apply to recovering a notice shortfall from final dues? Today the payroll engine caps it and the rest is shown as recoverable from the person.
16. Final settlement (WP-37): leave encashment exemption — the settlement uses the last full month’s basic + DA as the ten-month average salary and the days encashed (30 per completed year) as the leave earned; confirm or supply the leave taken over the whole service.
17. Final settlement (WP-37): the deadline (2 working days of leaving under the Code) counts working days by the holiday calendar and the weekly off of the person’s location; confirm which calendar applies and whether state rules extend it.
18. Statutory bonus (WP-37): days worked are taken as the paid days of each month (leave with wages counted); confirm, and confirm that a month above the eligibility wage earns no statutory bonus even if other months qualify.
19. Salary TDS regime (WP-35): may an employee change the regime intimated for TDS during the year, and up to which month? Seeded `regime_change_until_month` = 0 (no change) for both years; Circular 04/2023 (1961 Act) as read does not say, and no 2025-Act instruction was located.
20. Salary TDS under the 2025 Act (WP-35): name the Income-tax Rules 2026 forms replacing Form 12BB (claims, s.392(5)(b)) and Form 12B (previous employer, s.392(4)(a)(i)) — seeded blank; confirm the rule prescribing HRA limits and the 50 % city list (secondary sources: rule 279; Ahmedabad, Bengaluru, Hyderabad and Pune added from 1 Apr 2026) and the children education / hostel amounts (₹3,000 / ₹9,000).
21. Salary for HRA and the employer-NPS limit (WP-35): seeded as basic + DA wage categories. Does the company’s DA form part of retirement benefits, and is any turnover-based commission paid (both change “salary”)?
22. Motor car perquisite for FY 2025-26 (WP-35): KPMG gives ₹1,800 / ₹2,400 (+ ₹900 driver) as the pre-2026 values; some secondary sources state ₹5,000 / ₹7,000 earlier. Which applied up to 31 Mar 2026?
23. TDS rounding per pay period (WP-35): seeded nearest rupee; the 2025 Bill’s rounding section (s.516) speaks of any amount payable rounded to ₹10. Confirm the rule for each TDS deduction under both Acts.
24. Payments after leaving (WP-39, pack `after_exit_payments`): an amount paid through payroll after the person left (a statutory bonus or ex-gratia today; arrears, incentives or refunds later). Demo: PF, ESI, professional tax and LWF are NOT worked out on it (`pf_applies`, `esi_applies`, `professional_tax_applies`, `lwf_applies` = false). Decide each; if PF or ESI apply, say for which wage month or contribution period, and whether the Code’s 50 % add-back is tested on the payment alone (a statutory bonus paid on its own would then be half PF wages).
25. Tax on a payment after leaving (WP-39): the payroll works out the tax for the tax year of payment as if the person left in that month (no months left to spread over), on what this employer (the paying legal entity) paid and deducted that year, decided for the build because each employer deducts on what it paid (another entity’s pay of the year is not counted here, while regular monthly runs still count every entity’s, which is also to confirm), in the last regime on record (else the default regime). With no PAN on record the demo rule deducts the higher of that tax and 20 % of the taxable payment (s.206AA; the 2025-Act reference is blank), but nothing when the year’s income stays below the taxable limit. Confirm, and confirm the quarterly statement and the annual certificate report such a payment under the same section as salary.
26. Dues of an employee who has died (WP-39): the build never pays them through payroll after exit (to the person’s own account under their PAN); a statutory bonus or other amount due goes to the nominee or legal heirs outside payroll. Confirm, and say how its tax is deducted and reported when it is paid to a nominee or heirs.
27. Deduction sections under the 2025 Act (WP-35): sources disagree whether pension-fund (80CCC) and own NPS (80CCD(1)) contributions sit in s.123 (Schedule XV) or s.124; donations are taken at the qualifying amount declared (fund-wise limits and the 10 % cap not modelled) — acceptable for TDS?

## Payroll blockers by state (as of 2026-11-19)

`no data` = no version resolves, payroll cannot run for that state; `unverified` = runs but cannot be locked.

| Pack | Maharashtra (MH) | Gujarat (GJ) | Rajasthan (RJ) | Karnataka (KA) | Tamil Nadu (TN) | Delhi (DL) |
|---|---|---|---|---|---|---|
| wages_definition | unverified | unverified | unverified | unverified | unverified | unverified |
| pf | unverified | unverified | unverified | unverified | unverified | unverified |
| esi | unverified | unverified | unverified | unverified | unverified | unverified |
| professional_tax | unverified | unverified | unverified | unverified | unverified | unverified |
| lwf | unverified | unverified | unverified | unverified | unverified | unverified |
| minimum_wage | **no data** | **no data** | **no data** | **no data** | **no data** | **no data** |
| working_hours | unverified | unverified | unverified | unverified | unverified | unverified |
| leave_statutory | unverified | unverified | unverified | unverified | unverified | unverified |
| holiday_work | unverified | unverified | unverified | unverified | unverified | unverified |
| bonus | unverified | unverified | unverified | unverified | unverified | unverified |
| gratuity | unverified | unverified | unverified | unverified | unverified | unverified |
| income_tax | unverified | unverified | unverified | unverified | unverified | unverified |
| tds_calendar | unverified | unverified | unverified | unverified | unverified | unverified |
| statutory_calendar | unverified | unverified | unverified | unverified | unverified | unverified |
| wage_payment | unverified | unverified | unverified | unverified | unverified | unverified |
| separation_tax | unverified | unverified | unverified | unverified | unverified | unverified |
| after_exit_payments | unverified | unverified | unverified | unverified | unverified | unverified |

Any other state: every state-scoped pack (professional_tax, lwf, minimum_wage, working_hours, leave_statutory) has no data and blocks payroll until seeded.

## Engine gaps

| Gap | Example | Workaround in the seeded data |
|---|---|---|
| Provenance is per version, not per value | pf.IN.2026-09-17 mixes a primary-confirmed ceiling with assumed rounding rules; RuleVersion has one `source` (≤1000 chars) and one `verified` flag. | Per-field provenance kept beside the data (STATUTORY_PROVENANCE); WP-06 must store it and support per-field sign-off before a version is marked verified. |
| Formula and components fields cannot read other formula/components fields | pf.contribution needs wages_definition.bases.pf_wage. | WP-32 evaluates wages_definition.bases first and passes pf_wage, esi_wage, bonus_wage, gratuity_wage as variables. |
| No “lower bound of the matched slab row” function | Surcharge marginal relief needs the threshold of the band the income falls in. | income_tax.*_surcharge_floor duplicates the bands as a money slab table; a test keeps it aligned with *_surcharge_rates. |
| Due dates are not moved for holidays or weekends; no “N working days after an event” | TDS deposit due 7 Jun 2026 (a Sunday); full and final settlement within 2 working days of exit. | Calendar gives the statutory date; wage_payment.final_settlement_working_days is a count that WP-32 applies with the holiday calendar. |
| Lookups are exact-key only (no ranges, no wildcards) | Minimum-wage zone depends on district or city population; experience bands cannot be expressed. | HR maps each office to a zone key; minimum_wage looks up zone × skill. |
| Scope has no locality level below state | Tamil Nadu professional tax is levied per local body (Chennai rates seeded at state scope). | Seed per-office differences with entity scope (one entity per office) if needed. |
| No list field kind; no number-to-text conversion in formulas | Deduction months for half-yearly LWF / PT. | Encoded as a calendar entry `deduction` whose `months` are the deduction months; WP-32 calls dueDate(…, "deduction", month). |
| Components cannot iterate over a variable-length list (months, rent stretches, deduction heads) | HRA exemption is tested for each stretch of months with the same rent and city; the number of stretches varies per employee. | WP-35: the calculator evaluates income_tax.hra_exemption once per stretch and sums; deduction heads are the claim_<head> variables of income_tax.deductions (a new head is a pack-definition change). |
| Mid-month rule change needs wage apportioning | PF ceiling ₹15,000 → ₹25,000 on 17 Sep 2026; EPFO requires 1–16 and 17–30 September computed separately in one ECR. | resolvePeriod gives the two segments; WP-32 apportions wages by days and evaluates pf.contribution per segment (see boundaries.test.ts). |

## Adding a state or a new version (data only)

1. State packs: add a `seed({ scope: inState(<code>), … })` entry to `professional-tax.ts`, `lwf.ts`, `minimum-wage.ts` and the `STATE_HOURS` / `STATE_LEAVE` tables in `working-time.ts`, each field with a `prov(…)` record.
2. Regime selectors: add the state code to `SEEDED_STATES` in `seed.ts` (selectors for every regime-aware pack are generated per state).
3. New effective-dated value: close the current version with `effectiveTo` = the day before, add a new version from the change date. Never edit an approved version’s values.
4. Run `pnpm exec vitest run packages/rules -u` to regenerate this list, then `pnpm check`.

## Low-confidence values (assumed) — 348

- `wages_definition.exclusion_cap_share` — IN old_act 2025-04-01 →
- `wages_definition.pf_includes_other_allowances` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wages_definition.bases` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `pf.admin_minimum` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `pf.eps_age_limit` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `pf.contribution` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `pf.admin_charges` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `esi.period_one_start_month` — IN 2025-04-01 → 2026-05-07; IN 2026-05-08 →
- `esi.period_two_start_month` — IN 2025-04-01 → 2026-05-07; IN 2026-05-08 →
- `esi.contribution_period` — IN 2025-04-01 → 2026-05-07; IN 2026-05-08 →
- `esi.contribution` — IN 2025-04-01 → 2026-05-07; IN 2026-05-08 →
- `esi.employee_exempt_daily_wage` — IN 2025-04-01 → 2026-05-07; IN 2026-05-08 →
- `esi.disability_employer_waiver` — IN 2025-04-01 → 2026-05-07
- `esi.disability_employer_waiver_months` — IN 2025-04-01 → 2026-05-07
- `esi.disability_wage_ceiling` — IN 2026-05-08 →
- `professional_tax.amount` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/GJ 2025-04-01 →; IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.annual_cap` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/GJ 2025-04-01 →; IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.exemptions` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.due` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/GJ 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.slabs_general` — IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.slabs_women` — IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.levied` — IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.basis_period` — IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.coverage` — IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.contribution` — IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →; IN/RJ 2025-04-01 →
- `lwf.employee_amount` — IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.employer_amount` — IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.due` — IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.applies` — IN/DL 2025-04-01 →
- `lwf.frequency` — IN/DL 2025-04-01 →
- `minimum_wage.meets_minimum` — IN/DL 2023-04-01 → 2023-09-30
- `working_hours.daily_hours` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.weekly_hours` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.spread_over_hours` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_multiplier` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_limit_hours` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_limit_period` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_day_divisor` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_pay` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.eligibility_days_worked` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.work_days_per_leave_day` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.fixed_annual_days` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.carry_forward_cap` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.casual_leave_days` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.sick_leave_days` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.annual_earned_leave` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `holiday_work.min_paid_holidays` — IN 2025-04-01 →
- `holiday_work.holiday_wage_multiplier` — IN 2025-04-01 →
- `holiday_work.substitute_holiday_allowed` — IN 2025-04-01 →
- `holiday_work.comp_off_validity_days` — IN 2025-04-01 →; IN/KA 2025-04-01 →
- `holiday_work.extra_pay` — IN 2025-04-01 →; IN/KA 2025-04-01 →
- `bonus.eligibility_wage_ceiling` — IN old_act 2025-04-01 →
- `bonus.calculation_ceiling` — IN old_act 2025-04-01 →
- `bonus.minimum_rate` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.maximum_rate` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.minimum_amount` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.minimum_days_worked` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.payment_within_months` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.monthly_bonus_wage` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.annual_bonus` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.days_wages_per_year` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.days_divisor` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.minimum_service_years` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.part_year_months` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.payment_within_days` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.amount` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.fixed_term_minimum_service_years` — IN old_act 2025-04-01 →
- `gratuity.fixed_term_pro_rata` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `income_tax.income_rounding_step` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.tax_rounding_step` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.computation` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.regime_change_until_month` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.professional_tax_section` — IN 2025-04-01 → 2026-03-31
- `income_tax.allowance_exemption_section` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.hra_rent_excess_share` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.hra_metro_share` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.hra_other_share` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.hra_exempt_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.allowance_children_max` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.allowance_exemptions_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.professional_tax_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.self_occupied_interest_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.self_occupied_interest_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.house_property_loss_setoff_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.house_property_loss_setoff_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.combined_investment_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.nps_additional_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.nps_employer_share_old` — IN 2025-04-01 → 2026-03-31
- `income_tax.nps_employer_share_new` — IN 2025-04-01 → 2026-03-31
- `income_tax.health_insurance_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.health_insurance_senior_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.deposit_interest_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.deposit_interest_senior_limit` — IN 2025-04-01 → 2026-03-31
- `income_tax.new_regime_deduction_heads` — IN 2025-04-01 → 2026-03-31
- `income_tax.salary_categories` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.hra_exemption` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.allowance_exemptions` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.motor_car_perquisite` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.salary_income` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.house_property` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.deductions` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.tds_period_rounding` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.rebate_section` — IN 2026-04-01 → 2027-03-31
- `tds_calendar.law` — IN 2025-04-01 → 2026-03-31
- `tds_calendar.declaration_form` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `tds_calendar.previous_employer_form` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `tds_calendar.due` — IN 2025-04-01 → 2026-03-31
- `wage_payment.pay_by_day` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wage_payment.large_establishment_threshold` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wage_payment.large_establishment_pay_by_day` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wage_payment.final_settlement_working_days` — IN old_act 2025-04-01 →
- `wage_payment.final_settlement_on_resignation` — IN old_act 2025-04-01 →
- `wage_payment.deduction_cap_share` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wage_payment.deduction_cap_share_with_cooperative` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wage_payment.coverage_wage_ceiling` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `wage_payment.max_deductions` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `separation_tax.gratuity_section` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_encashment_section` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.gratuity_exempt_limit` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_encashment_exempt_limit` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_encashment_salary_months` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_days_per_year` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.heirs_payments_exempt` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.gratuity_exemption` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_encashment_exemption` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.missing_pan_section` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.pf_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.esi_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.professional_tax_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.lwf_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.missing_pan_rate` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.missing_pan_tds` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `working_hours:regime.regime` — IN 2025-04-01 →; IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/RJ 2025-04-01 →; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `leave_statutory:regime.regime` — IN 2025-04-01 →; IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/RJ 2025-04-01 →; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →

## Values to confirm, by pack

### `wages_definition` — Wage definition and wage bases (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| exclusion_cap_share | IN | old_act | 2025-04-01 → | 0% | model_knowledge | assumed from catalogue | Confirm that no 50% add-back applied under the pre-Code Acts (value unused by the old_act formulas). |
| pf_includes_other_allowances | IN | old_act | 2025-04-01 → | no | model_knowledge | assumed from catalogue | Decide whether universally paid allowances (e.g. special allowance) are PF wages for periods before 21 Nov 2025. _Note: Supreme Court, RPFC v. Vivekananda Vidyamandir (2019) held universally paid allowances are basic wages; many employers did not follow. Seeded false; arrears exposure is a consultant decision._ |
| bases | IN | old_act | 2025-04-01 → | components: basic_da, excluded_total, total_remuneration, add_back, code_wages, pf_wage, esi_wage, esi_coverage_wage, bonus_wage, gratuity_wage, ordinary_rate_wage, basic_da_share (see below) | model_knowledge, catalogue | assumed from catalogue | Confirm each category mapping: ESI wage includes HRA, conveyance, overtime and commission and excludes annual bonus, employer contributions and special-expense reimbursement; ESI coverage test excludes overtime; ordinary rate wage includes HRA and conveyance. _Note: Written from the Act definitions as generally understood; Act texts were not re-read in the WP-31 session._ |
| exclusion_cap_share | IN | new_code | 2025-11-21 → | 50% | [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772), [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | secondary only | Confirm 50% under Code on Wages s.2(y) proviso and that no other percentage has been notified. |
| pf_includes_other_allowances | IN | new_code | 2025-11-21 → | yes | catalogue | assumed from catalogue | Confirm: under the Code every allowance not in exclusions (a)–(k) is wages, so this flag is informational (true) and unused by the new_code formulas. |
| bases | IN | new_code | 2025-11-21 → | components: basic_da, excluded_total, total_remuneration, add_back, code_wages, pf_wage, esi_wage, esi_coverage_wage, bonus_wage, gratuity_wage, ordinary_rate_wage, basic_da_share (see below) | [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772), [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | assumed from catalogue | Confirm (1) employer PF/pension contributions and statutory bonus count among exclusions (a)–(i) in the 50% test; (2) ESI contributions and the ESI coverage test both use Code wages (MoLE FAQ 16 Mar 2026 per L&S); (3) overtime base is Code wages; (4) add-back is rounded to the paisa. _Note: Remuneration in kind (second proviso, up to 15% deemed wages) and gratuity/retrenchment (j, k) are not modelled. L&S note the legal basis for ESI on Code wages is unsettled while s.29 is not operational._ |

Formula — bases: IN old_act 2025-04-01 →:

```
basic_da = basic + da + retaining_allowance
excluded_total = statutory_bonus + other_excluded + employer_contributions + conveyance + special_expenses + hra + overtime + commission
total_remuneration = basic_da + other_allowances + excluded_total
add_back = ₹0
code_wages = ₹0
pf_wage = basic_da + if(wages_definition.pf_includes_other_allowances, other_allowances, ₹0)
esi_wage = basic_da + other_allowances + hra + conveyance + overtime + commission
esi_coverage_wage = basic_da + other_allowances + hra + conveyance + commission
bonus_wage = basic_da
gratuity_wage = basic_da
ordinary_rate_wage = basic_da + other_allowances + hra + conveyance
basic_da_share = if(total_remuneration > ₹0, basic_da / total_remuneration, 0)
```

Formula — bases: IN new_code 2025-11-21 →:

```
basic_da = basic + da + retaining_allowance
excluded_total = statutory_bonus + other_excluded + employer_contributions + conveyance + special_expenses + hra + overtime + commission
total_remuneration = basic_da + other_allowances + excluded_total
add_back = round_paise(max(excluded_total - total_remuneration * wages_definition.exclusion_cap_share, ₹0))
code_wages = basic_da + other_allowances + add_back
pf_wage = code_wages
esi_wage = code_wages
esi_coverage_wage = code_wages
bonus_wage = code_wages
gratuity_wage = code_wages
ordinary_rate_wage = code_wages
basic_da_share = if(total_remuneration > ₹0, basic_da / total_remuneration, 0)
```

Regime selector `wages_definition:regime`:

| Scope | Effective | Regime | Confidence | Reviewer must confirm |
|---|---|---|---|---|
| IN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |

### `pf` — Provident fund (EPF, EPS, EDLI)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| employee_rate | IN |  | 2025-04-01 → 2026-05-28 | 12% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employee rate 12% (not the 10% rate for notified establishments). _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| employer_rate | IN |  | 2025-04-01 → 2026-05-28 | 12% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employer rate 12%. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| eps_rate | IN |  | 2025-04-01 → 2026-05-28 | 8.33% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| wage_ceiling | IN |  | 2025-04-01 → 2026-05-28 | ₹15,000 | [pf_so_2702](https://www.scconline.com/blog/post/2026/06/01/15000-wage-ceiling-epf-coverage-membership-contributions/), catalogue | secondary only | Confirm ₹15,000 ceiling for 1 Apr 2025 – 28 May 2026 (EPF Scheme para 2(f), in force since 1 Sep 2014) and how it applied between 21 Nov 2025 and 29 May 2026 under the SS Code. |
| edli_rate | IN |  | 2025-04-01 → 2026-05-28 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI 0.5% of wages up to the ceiling. |
| edli_wage_ceiling | IN |  | 2025-04-01 → 2026-05-28 | ₹15,000 | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI wage ceiling equals the PF ceiling (₹15,000). |
| admin_rate | IN |  | 2025-04-01 → 2026-05-28 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EPF admin charges 0.5% of EPF wages. |
| admin_minimum | IN |  | 2025-04-01 → 2026-05-28 | ₹500 | catalogue | assumed from catalogue | Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled). |
| eps_age_limit | IN |  | 2025-04-01 → 2026-05-28 | 58 | model_knowledge | assumed from catalogue | Confirm EPS contributions stop at 58 (whole 12% to EPF after). |
| contribution | IN |  | 2025-04-01 → 2026-05-28 | components: contribution_wage, employee, employer_total, eps_wage, eps, employer_epf, edli, admin_share (see below) | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | assumed from catalogue | Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it. _Note: EPFO FAQ Q21–Q22 (per KPMG): above ₹25,000 contributions may be restricted to the ceiling unless already paid on higher wages — input restrict_to_ceiling._ |
| admin_charges | IN |  | 2025-04-01 → 2026-05-28 | formula (see below) | catalogue | assumed from catalogue | Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee. |
| employee_rate | IN |  | 2026-05-29 → 2026-09-16 | 12% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employee rate 12% (not the 10% rate for notified establishments). _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| employer_rate | IN |  | 2026-05-29 → 2026-09-16 | 12% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employer rate 12%. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| eps_rate | IN |  | 2026-05-29 → 2026-09-16 | 8.33% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| wage_ceiling | IN |  | 2026-05-29 → 2026-09-16 | ₹15,000 | [pf_so_2702](https://www.scconline.com/blog/post/2026/06/01/15000-wage-ceiling-epf-coverage-membership-contributions/), [pf_so_5109](https://foxmandal.in/wp-content/uploads/2026/09/epfo-gazette.pdf) | secondary only | Confirm S.O. 2702(E) dated 29 May 2026 and its effective date (gazette copy at egazette.gov.in/WriteReadData/2026/273002.pdf could not be opened: certificate error). _Note: S.O. 5109(E) (primary) cites S.O. 2702(E) dated 29 May 2026 as superseded._ |
| edli_rate | IN |  | 2026-05-29 → 2026-09-16 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI 0.5% of wages up to the ceiling. |
| edli_wage_ceiling | IN |  | 2026-05-29 → 2026-09-16 | ₹15,000 | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf) | secondary only | Confirm EDLI wage ceiling equals the Chapter III wage ceiling. |
| admin_rate | IN |  | 2026-05-29 → 2026-09-16 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EPF admin charges 0.5% of EPF wages. |
| admin_minimum | IN |  | 2026-05-29 → 2026-09-16 | ₹500 | catalogue | assumed from catalogue | Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled). |
| eps_age_limit | IN |  | 2026-05-29 → 2026-09-16 | 58 | model_knowledge | assumed from catalogue | Confirm EPS contributions stop at 58 (whole 12% to EPF after). |
| contribution | IN |  | 2026-05-29 → 2026-09-16 | components: contribution_wage, employee, employer_total, eps_wage, eps, employer_epf, edli, admin_share (see below) | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | assumed from catalogue | Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it. _Note: EPFO FAQ Q21–Q22 (per KPMG): above ₹25,000 contributions may be restricted to the ceiling unless already paid on higher wages — input restrict_to_ceiling._ |
| admin_charges | IN |  | 2026-05-29 → 2026-09-16 | formula (see below) | catalogue | assumed from catalogue | Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee. |
| employee_rate | IN |  | 2026-09-17 → | 12% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employee rate 12% (not the 10% rate for notified establishments). _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| employer_rate | IN |  | 2026-09-17 → | 12% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employer rate 12%. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| eps_rate | IN |  | 2026-09-17 → | 8.33% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| wage_ceiling | IN |  | 2026-09-17 → | ₹25,000 | [pf_so_5109](https://foxmandal.in/wp-content/uploads/2026/09/epfo-gazette.pdf), [pf_foxmandal](https://foxmandal.in/news/epfo-wage-ceiling-raised-what-employers-need-to-do-now/), [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf) | primary confirmed | Confirm ₹25,000 from 17 Sep 2026 against egazette.gov.in (the gazette page read was a copy hosted by a law firm). |
| edli_rate | IN |  | 2026-09-17 → | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI 0.5% of wages up to the ceiling. |
| edli_wage_ceiling | IN |  | 2026-09-17 → | ₹25,000 | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf) | secondary only | Confirm EDLI contributions are now on wages up to ₹25,000 (max ₹125/month). _Note: KPMG: FAQ says EDLI follows the revised ceiling; maximum assurance stays ₹7 lakh._ |
| admin_rate | IN |  | 2026-09-17 → | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EPF admin charges 0.5% of EPF wages. |
| admin_minimum | IN |  | 2026-09-17 → | ₹500 | catalogue | assumed from catalogue | Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled). |
| eps_age_limit | IN |  | 2026-09-17 → | 58 | model_knowledge | assumed from catalogue | Confirm EPS contributions stop at 58 (whole 12% to EPF after). |
| contribution | IN |  | 2026-09-17 → | components: contribution_wage, employee, employer_total, eps_wage, eps, employer_epf, edli, admin_share (see below) | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | assumed from catalogue | Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it. _Note: EPFO FAQ Q21–Q22 (per KPMG): above ₹25,000 contributions may be restricted to the ceiling unless already paid on higher wages — input restrict_to_ceiling._ |
| admin_charges | IN |  | 2026-09-17 → | formula (see below) | catalogue | assumed from catalogue | Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee. |

Formula — contribution: IN 2025-04-01 → 2026-05-28; contribution: IN 2026-05-29 → 2026-09-16; contribution: IN 2026-09-17 →:

```
contribution_wage = if(restrict_to_ceiling, min(pf_wage, pf.wage_ceiling), pf_wage)
employee = round_rupee(contribution_wage * pf.employee_rate)
employer_total = round_rupee(contribution_wage * pf.employer_rate)
eps_wage = if(eps_member and age_years < pf.eps_age_limit, min(pf_wage, pf.wage_ceiling), ₹0)
eps = round_rupee(eps_wage * pf.eps_rate)
employer_epf = employer_total - eps
edli = round_rupee(min(pf_wage, pf.edli_wage_ceiling) * pf.edli_rate)
admin_share = round_paise(contribution_wage * pf.admin_rate)
```

Formula — admin_charges: IN 2025-04-01 → 2026-05-28; admin_charges: IN 2026-05-29 → 2026-09-16; admin_charges: IN 2026-09-17 →:

```
max(round_rupee(total_epf_wages * pf.admin_rate), pf.admin_minimum)
```

### `esi` — Employees' State Insurance

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| employee_rate | IN |  | 2025-04-01 → 2026-05-07 | 0.75% | [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | secondary only | Confirm 0.75% employee / 3.25% employer for 1 Apr 2025 – 7 May 2026 (ESI (Central) Rules r.51 as amended 2019). |
| employer_rate | IN |  | 2025-04-01 → 2026-05-07 | 3.25% | [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | secondary only | Confirm 0.75% employee / 3.25% employer for 1 Apr 2025 – 7 May 2026 (ESI (Central) Rules r.51 as amended 2019). |
| wage_ceiling | IN |  | 2025-04-01 → 2026-05-07 | ₹21,000 | [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | secondary only | Confirm ₹21,000 coverage ceiling (MoLE FAQ 16 Mar 2026 per L&S says it remains; no Chapter IV ceiling notification found). |
| disability_wage_ceiling | IN |  | 2025-04-01 → 2026-05-07 | ₹25,000 | [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review) | secondary only | Confirm ₹25,000 ceiling for employees with disability (old ESI rules r.50). |
| employee_exempt_daily_wage | IN |  | 2025-04-01 → 2026-05-07 | ₹176 | model_knowledge | assumed from catalogue | Confirm employees with average daily wage up to ₹176 pay no employee share. |
| disability_employer_waiver | IN |  | 2025-04-01 → 2026-05-07 | no | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | assumed from catalogue | Confirm no employer-share waiver existed before the SS (Central) Rules 2026. |
| disability_employer_waiver_months | IN |  | 2025-04-01 → 2026-05-07 | 0 | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | assumed from catalogue | As above. |
| period_one_start_month | IN |  | 2025-04-01 → 2026-05-07 | 4 | catalogue | assumed from catalogue | Confirm contribution periods 1 Apr–30 Sep and 1 Oct–31 Mar still apply under the SS Code rules. |
| period_two_start_month | IN |  | 2025-04-01 → 2026-05-07 | 10 | catalogue | assumed from catalogue | As above. |
| contribution_period | IN |  | 2025-04-01 → 2026-05-07 | formula (see below) | catalogue | assumed from catalogue | Formula only: maps a pay date to period 1 (Apr–Sep) or 2 (Oct–Mar). |
| contribution | IN |  | 2025-04-01 → 2026-05-07 | components: ceiling, covered, employee, employer (see below) | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/), catalogue | assumed from catalogue | Confirm: coverage continues to the end of the contribution period once covered; each share rounded up to the next rupee; employee share not deducted at or below the exempt daily wage. |
| employee_rate | IN |  | 2026-05-08 → | 0.75% | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/), [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review) | secondary only | Confirm r.19(1) SS (Central) Rules 2026: 0.75% employee, 3.25% employer, each rounded to the next higher rupee (rules PDF at prsindia.org could not be text-extracted). _Note: Taxmann attributes the rates to r.22, others to r.19 — confirm the rule number._ |
| employer_rate | IN |  | 2026-05-08 → | 3.25% | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/), [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review) | secondary only | Confirm r.19(1) SS (Central) Rules 2026: 0.75% employee, 3.25% employer, each rounded to the next higher rupee (rules PDF at prsindia.org could not be text-extracted). _Note: Taxmann attributes the rates to r.22, others to r.19 — confirm the rule number._ |
| wage_ceiling | IN |  | 2026-05-08 → | ₹21,000 | [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | secondary only | Confirm ₹21,000 coverage ceiling (MoLE FAQ 16 Mar 2026 per L&S says it remains; no Chapter IV ceiling notification found). |
| disability_wage_ceiling | IN |  | 2026-05-08 → | ₹25,000 | [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review) | assumed from catalogue | Confirm whether a separate ₹25,000 ceiling for employees with disability survives under the SS Code (L&S describe it as an old-rules provision). |
| employee_exempt_daily_wage | IN |  | 2026-05-08 → | ₹176 | model_knowledge | assumed from catalogue | Confirm the low-wage exemption (₹176/day) still applies under the SS (Central) Rules 2026; no source found. |
| disability_employer_waiver | IN |  | 2026-05-08 → | yes | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | secondary only | Confirm employer share is waived for employees with disability (r.19 SS Rules). |
| disability_employer_waiver_months | IN |  | 2026-05-08 → | 36 | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | secondary only | Confirm the waiver period (up to three years from the contribution period of joining). |
| period_one_start_month | IN |  | 2026-05-08 → | 4 | catalogue | assumed from catalogue | Confirm contribution periods 1 Apr–30 Sep and 1 Oct–31 Mar still apply under the SS Code rules. |
| period_two_start_month | IN |  | 2026-05-08 → | 10 | catalogue | assumed from catalogue | As above. |
| contribution_period | IN |  | 2026-05-08 → | formula (see below) | catalogue | assumed from catalogue | Formula only: maps a pay date to period 1 (Apr–Sep) or 2 (Oct–Mar). |
| contribution | IN |  | 2026-05-08 → | components: ceiling, covered, employee, employer (see below) | [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/), catalogue | assumed from catalogue | Confirm: coverage continues to the end of the contribution period once covered; each share rounded up to the next rupee; employee share not deducted at or below the exempt daily wage. |

Formula — contribution_period: IN 2025-04-01 → 2026-05-07; contribution_period: IN 2026-05-08 →:

```
if(month(pay_date) >= esi.period_one_start_month and month(pay_date) < esi.period_two_start_month, 1, 2)
```

Formula — contribution: IN 2025-04-01 → 2026-05-07; contribution: IN 2026-05-08 →:

```
ceiling = if(is_disabled, esi.disability_wage_ceiling, esi.wage_ceiling)
covered = covered_earlier_in_period or coverage_wage <= ceiling
employee = round_up_rupee(esi_wage * esi.employee_rate)   [only when covered and average_daily_wage > esi.employee_exempt_daily_wage]
employer = round_up_rupee(esi_wage * esi.employer_rate)   [only when covered and not (is_disabled and within_disability_waiver and esi.disability_employer_waiver)]
```

### `professional_tax` — Professional tax

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| levied | IN/MH |  | 2025-04-01 → | yes | [pt_mh](https://greythr.freshdesk.com/support/solutions/articles/1060000050524-what-are-the-revised-rates-of-professional-tax-in-maharashtra-) | secondary only | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). _Note: Sources agree on men: nil to ₹7,500, ₹175 to ₹10,000, ₹200 above (₹300 in February); women nil to ₹25,000 (from 2023). One site shows ₹208 in March — not seeded._ |
| basis_period | IN/MH |  | 2025-04-01 → | “month” | [pt_mh](https://greythr.freshdesk.com/support/solutions/articles/1060000050524-what-are-the-revised-rates-of-professional-tax-in-maharashtra-) | secondary only | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). _Note: Sources agree on men: nil to ₹7,500, ₹175 to ₹10,000, ₹200 above (₹300 in February); women nil to ₹25,000 (from 2023). One site shows ₹208 in March — not seeded._ |
| slabs_general | IN/MH |  | 2025-04-01 → | ≤ ₹7,500: ₹0; ≤ ₹10,000: ₹175; above: ₹200 (Feb ₹300) | [pt_mh](https://greythr.freshdesk.com/support/solutions/articles/1060000050524-what-are-the-revised-rates-of-professional-tax-in-maharashtra-) | secondary only | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). _Note: Sources agree on men: nil to ₹7,500, ₹175 to ₹10,000, ₹200 above (₹300 in February); women nil to ₹25,000 (from 2023). One site shows ₹208 in March — not seeded._ |
| slabs_women | IN/MH |  | 2025-04-01 → | ≤ ₹25,000: ₹0; above: ₹200 (Feb ₹300) | [pt_mh](https://greythr.freshdesk.com/support/solutions/articles/1060000050524-what-are-the-revised-rates-of-professional-tax-in-maharashtra-) | secondary only | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). _Note: Sources agree on men: nil to ₹7,500, ₹175 to ₹10,000, ₹200 above (₹300 in February); women nil to ₹25,000 (from 2023). One site shows ₹208 in March — not seeded._ |
| annual_cap | IN/MH |  | 2025-04-01 → | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/MH |  | 2025-04-01 → | “Persons with disability (certificate), and other categories listed in the Act; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List the exempt categories that apply to salaried staff. |
| due | IN/MH |  | 2025-04-01 → | deduction: day last +0m; payment: day last +0m | model_knowledge | assumed from catalogue | Confirm payment by the last day of the month for employers whose previous-year liability exceeded ₹50,000 (annual payment by 31 March otherwise — not modelled). |
| amount | IN/MH |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/KA |  | 2024-04-01 → 2025-03-31 | yes | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm. |
| basis_period | IN/KA |  | 2024-04-01 → 2025-03-31 | “month” | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm monthly basis. |
| slabs_general | IN/KA |  | 2024-04-01 → 2025-03-31 | ≤ ₹24,999.99: ₹0; above: ₹200 | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm pre-April-2025 slab: nil below ₹25,000, ₹200 at ₹25,000 and above (annual ₹2,400). _Note: One source (akriviahcm) shows ₹150 for ₹15,001–₹24,999; others show nil. Seeded nil._ |
| slabs_women | IN/KA |  | 2024-04-01 → 2025-03-31 | ≤ ₹24,999.99: ₹0; above: ₹200 | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm no separate women’s slab. |
| annual_cap | IN/KA |  | 2024-04-01 → 2025-03-31 | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/KA |  | 2024-04-01 → 2025-03-31 | “As listed in the Karnataka Act; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List exempt categories. |
| due | IN/KA |  | 2024-04-01 → 2025-03-31 | deduction: day last +0m; payment: day 20 +1m | model_knowledge | assumed from catalogue | Confirm payment by the 20th of the following month. |
| amount | IN/KA |  | 2024-04-01 → 2025-03-31 | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/KA |  | 2025-04-01 → | yes | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm. |
| basis_period | IN/KA |  | 2025-04-01 → | “month” | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm monthly basis. |
| slabs_general | IN/KA |  | 2025-04-01 → | ≤ ₹24,999.99: ₹0; above: ₹200 (Feb ₹300) | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm against the Karnataka Gazette (notification DPAL 08 SHASANA 2025, 15 Apr 2025, as cited by secondary sources): ₹200/month, ₹300 in February, from ₹25,000. |
| slabs_women | IN/KA |  | 2025-04-01 → | ≤ ₹24,999.99: ₹0; above: ₹200 (Feb ₹300) | [pt_ka](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary only | Confirm no separate women’s slab. |
| annual_cap | IN/KA |  | 2025-04-01 → | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/KA |  | 2025-04-01 → | “As listed in the Karnataka Act; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List exempt categories. |
| due | IN/KA |  | 2025-04-01 → | deduction: day last +0m; payment: day 20 +1m | model_knowledge | assumed from catalogue | Confirm payment by the 20th of the following month. |
| amount | IN/KA |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/GJ |  | 2025-04-01 → | yes | [pt_gj](https://cleartax.in/s/professional-tax-gujarat) | secondary only | Confirm. |
| basis_period | IN/GJ |  | 2025-04-01 → | “month” | [pt_gj](https://cleartax.in/s/professional-tax-gujarat) | secondary only | Confirm monthly basis. |
| slabs_general | IN/GJ |  | 2025-04-01 → | ≤ ₹12,000: ₹0; above: ₹200 | [pt_gj](https://cleartax.in/s/professional-tax-gujarat) | secondary only | Confirm the slab and the boundary: is exactly ₹12,000 nil or ₹200? Seeded nil (“up to ₹12,000”). _Note: One source (Kredily) still shows the older graded table (₹80 / ₹150); ClearTax gives a ₹2,500 annual figure, others ₹2,400 (12 × ₹200)._ |
| slabs_women | IN/GJ |  | 2025-04-01 → | ≤ ₹12,000: ₹0; above: ₹200 | [pt_gj](https://cleartax.in/s/professional-tax-gujarat) | secondary only | Confirm no separate women’s slab. |
| annual_cap | IN/GJ |  | 2025-04-01 → | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/GJ |  | 2025-04-01 → | “Persons with disability (certificate) and others listed in the Gujarat Act; HR sets the exempt flag.” | [pt_gj](https://cleartax.in/s/professional-tax-gujarat) | secondary only | List exempt categories. |
| due | IN/GJ |  | 2025-04-01 → | deduction: day last +0m; payment: day 15 +1m | model_knowledge | assumed from catalogue | Confirm payment by the 15th of the following month. |
| amount | IN/GJ |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/TN |  | 2025-04-01 → | yes | [pt_tn](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | secondary only | Confirm. |
| basis_period | IN/TN |  | 2025-04-01 → | “half_year” | [pt_tn](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | secondary only | Confirm half-years Apr–Sep and Oct–Mar on half-yearly salary. |
| slabs_general | IN/TN |  | 2025-04-01 → | ≤ ₹21,000: ₹0; ≤ ₹30,000: ₹180; ≤ ₹45,000: ₹425; ≤ ₹60,000: ₹930; ≤ ₹75,000: ₹1,025; above: ₹1,250 | [pt_tn](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | assumed from catalogue | Confirm every slab against the Greater Chennai Corporation notice and decide which local body’s rates apply to each office (PT in Tamil Nadu is levied by the local body). _Note: ₹180 confirmed by two sources; ₹425 by one (another says ₹430); ₹930 not found in any source (35% on ₹690 ≈ ₹931.50); ₹1,025 and ₹1,250 unchanged since the earlier table. Seeded values are the most defensible reading, not confirmed._ |
| slabs_women | IN/TN |  | 2025-04-01 → | ≤ ₹21,000: ₹0; ≤ ₹30,000: ₹180; ≤ ₹45,000: ₹425; ≤ ₹60,000: ₹930; ≤ ₹75,000: ₹1,025; above: ₹1,250 | [pt_tn](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | assumed from catalogue | Confirm no separate women’s slab. |
| annual_cap | IN/TN |  | 2025-04-01 → | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/TN |  | 2025-04-01 → | “As listed by the local body; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List exempt categories. |
| due | IN/TN |  | 2025-04-01 → | deduction [Sep, Mar]: day last +0m; payment [Sep, Mar]: day last +0m | [pt_tn](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | secondary only | Confirm deduction in September and March and payment by 30 September / 31 March (DT Next: “must be paid before Sept 30”). |
| amount | IN/TN |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/RJ |  | 2025-04-01 → | no | catalogue, model_knowledge | assumed from catalogue | Confirm Rajasthan levies no professional tax on salaried employees. |
| basis_period | IN/RJ |  | 2025-04-01 → | “month” | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_general | IN/RJ |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_women | IN/RJ |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| annual_cap | IN/RJ |  | 2025-04-01 → | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/RJ |  | 2025-04-01 → | “Not levied.” | catalogue | assumed from catalogue | Unused (not levied). |
| due | IN/RJ |  | 2025-04-01 → | (no dates) | catalogue | assumed from catalogue | No deduction or payment dates. |
| amount | IN/RJ |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/DL |  | 2025-04-01 → | no | catalogue, model_knowledge | assumed from catalogue | Confirm Delhi levies no professional tax on salaried employees. |
| basis_period | IN/DL |  | 2025-04-01 → | “month” | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_general | IN/DL |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_women | IN/DL |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| annual_cap | IN/DL |  | 2025-04-01 → | ₹2,500 | catalogue | assumed from catalogue | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/DL |  | 2025-04-01 → | “Not levied.” | catalogue | assumed from catalogue | Unused (not levied). |
| due | IN/DL |  | 2025-04-01 → | (no dates) | catalogue | assumed from catalogue | No deduction or payment dates. |
| amount | IN/DL |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |

Formula — amount: IN/MH 2025-04-01 →; amount: IN/KA 2024-04-01 → 2025-03-31; amount: IN/KA 2025-04-01 →; amount: IN/GJ 2025-04-01 →; amount: IN/TN 2025-04-01 →; amount: IN/RJ 2025-04-01 →; amount: IN/DL 2025-04-01 →:

```
if(not professional_tax.levied or exempt, ₹0, if(is_woman, slab(professional_tax.slabs_women, basis_amount), slab(professional_tax.slabs_general, basis_amount)))
```

### `lwf` — Labour welfare fund

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| applies | IN/MH |  | 2025-04-01 → | yes | [lwf_mh](https://calcguru.in/?p=8383) | secondary only | Confirm. |
| frequency | IN/MH |  | 2025-04-01 → | “half_yearly” | [lwf_mh](https://calcguru.in/?p=8383) | secondary only | Confirm half-years ending 30 June and 31 December. |
| employee_amount | IN/MH |  | 2025-04-01 → | ₹25 | [lwf_mh](https://calcguru.in/?p=8383), [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm ₹25 per half-year under s.6BB(2)(a) as amended by Act 25 of 2024, and its first applicable half-year. _Note: Other sources still show ₹12 / ₹36 (or ₹6 / ₹18 up to ₹3,000 wages); the Board’s Form A-1 still prints the old slabs._ |
| employer_amount | IN/MH |  | 2025-04-01 → | ₹75 | [lwf_mh](https://calcguru.in/?p=8383), [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm ₹75 per half-year (three times the employee amount). |
| coverage | IN/MH |  | 2025-04-01 → | “Employees under the Act; persons in managerial capacity and certain supervisory staff excluded (check definition).” | model_knowledge | assumed from catalogue | Define which salaried staff are excluded from MH LWF. |
| due | IN/MH |  | 2025-04-01 → | deduction [Jun, Dec]: day last +0m; payment [Jun, Dec]: day 15 +1m | [lwf_mh](https://calcguru.in/?p=8383) | secondary only | Confirm deduction from June and December wages; payment before 15 July / 15 January. |
| contribution | IN/MH |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/GJ |  | 2025-04-01 → | yes | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| frequency | IN/GJ |  | 2025-04-01 → | “half_yearly” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| employee_amount | IN/GJ |  | 2025-04-01 → | ₹6 | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm ₹6 per half-year. |
| employer_amount | IN/GJ |  | 2025-04-01 → | ₹12 | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm ₹12 per half-year. _Note: One source gives ₹3 for the employer; most give ₹12._ |
| coverage | IN/GJ |  | 2025-04-01 → | “Employees under the Gujarat LWF Act.” | model_knowledge | assumed from catalogue | Define exclusions. |
| due | IN/GJ |  | 2025-04-01 → | deduction [Jun, Dec]: day last +0m; payment [Jun, Dec]: day 15 +1m | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm deduction months (June, December) and payment by 15 July / 15 January. _Note: Deduction months not stated by the source; assumed June and December._ |
| contribution | IN/GJ |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/KA |  | 2025-04-01 → | yes | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| frequency | IN/KA |  | 2025-04-01 → | “yearly” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| employee_amount | IN/KA |  | 2025-04-01 → | ₹50 | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm ₹50 a year and the date it replaced ₹20. _Note: Sources disagree: ₹20 / ₹40 (older) vs ₹50 / ₹100 (revision reported for 2024–25). Seeded the revised amounts from the baseline; the change date is unknown._ |
| employer_amount | IN/KA |  | 2025-04-01 → | ₹100 | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm ₹100 a year. |
| coverage | IN/KA |  | 2025-04-01 → | “All employees (no managerial/supervisory exclusion reported).” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm coverage. |
| due | IN/KA |  | 2025-04-01 → | deduction [Dec]: day last +0m; payment [Dec]: day 15 +1m | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm deduction from December wages and payment by 15 January. _Note: Other sources give 31 December or 31 January._ |
| contribution | IN/KA |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/TN |  | 2025-04-01 → | yes | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| frequency | IN/TN |  | 2025-04-01 → | “yearly” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| employee_amount | IN/TN |  | 2025-04-01 → | ₹20 | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm ₹20 a year. _Note: Sources disagree: ₹20/₹40 yearly, ₹14/₹28 half-yearly, ₹10/₹20 monthly. Lowest confidence._ |
| employer_amount | IN/TN |  | 2025-04-01 → | ₹40 | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm ₹40 a year. |
| coverage | IN/TN |  | 2025-04-01 → | “Employees under the TN LWF Act; supervisory wage threshold per TN Act 8 of 2018.” | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm the supervisory threshold. |
| due | IN/TN |  | 2025-04-01 → | deduction [Dec]: day last +0m; payment [Dec]: day 31 +1m | [lwf_states](https://calcguru.in/?p=8381), model_knowledge | assumed from catalogue | Confirm deduction from December wages and the due date. _Note: CalcGuru lists 31 July; others 31 January. Seeded 31 January._ |
| contribution | IN/TN |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/DL |  | 2025-04-01 → | yes | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm Delhi levies LWF on salaried staff. _Note: One source lists Delhi among states without an LWF levy; CalcGuru lists ₹0.75 / ₹2.25._ |
| frequency | IN/DL |  | 2025-04-01 → | “half_yearly” | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm. |
| employee_amount | IN/DL |  | 2025-04-01 → | ₹0.75 | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm ₹0.75 per half-year. |
| employer_amount | IN/DL |  | 2025-04-01 → | ₹2.25 | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm ₹2.25 per half-year. |
| coverage | IN/DL |  | 2025-04-01 → | “Employees below the supervisory wage threshold (Act ₹1,600; Board reportedly ₹2,500).” | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm the threshold; most salaried staff may be excluded. |
| due | IN/DL |  | 2025-04-01 → | deduction [Jun, Dec]: day last +0m; payment [Jun, Dec]: day 15 +1m | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm June / December deduction and 15 July / 15 January payment. _Note: Another source gives March and September._ |
| contribution | IN/DL |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/RJ |  | 2025-04-01 → | no | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm Rajasthan has no LWF Act / levy. |
| frequency | IN/RJ |  | 2025-04-01 → | “none” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Unused. |
| employee_amount | IN/RJ |  | 2025-04-01 → | ₹0 | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Unused. |
| employer_amount | IN/RJ |  | 2025-04-01 → | ₹0 | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Unused. |
| coverage | IN/RJ |  | 2025-04-01 → | “Not levied.” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Unused. |
| due | IN/RJ |  | 2025-04-01 → | (no dates) | [lwf_states](https://calcguru.in/?p=8381) | secondary only | No dates. |
| contribution | IN/RJ |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |

Formula — contribution: IN/MH 2025-04-01 →; contribution: IN/GJ 2025-04-01 →; contribution: IN/KA 2025-04-01 →; contribution: IN/TN 2025-04-01 →; contribution: IN/DL 2025-04-01 →; contribution: IN/RJ 2025-04-01 →:

```
employee = lwf.employee_amount   [only when lwf.applies and applicable]
employer = lwf.employer_amount   [only when lwf.applies and applicable]
```

### `minimum_wage` — Minimum wages

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| monthly_rate | IN/DL |  | 2023-04-01 → 2023-09-30 | all / unskilled: ₹17,234; all / semi_skilled: ₹18,993; all / skilled: ₹20,903; all / clerical_non_matriculate: ₹18,993; all / clerical_matriculate: ₹20,903; all / clerical_graduate: ₹22,744 | [mw_dl_2023](https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf) | primary confirmed | Historical only (1 Apr – 30 Sep 2023). Enter the current Delhi order; confirm which skill category each junior grade maps to. |
| zones | IN/DL |  | 2023-04-01 → 2023-09-30 | “all = whole NCT of Delhi (single zone).” | [mw_dl_2023](https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf) | primary confirmed | Historical only (1 Apr – 30 Sep 2023). Enter the current Delhi order; confirm which skill category each junior grade maps to. |
| meets_minimum | IN/DL |  | 2023-04-01 → 2023-09-30 | formula (see below) | catalogue | assumed from catalogue | Formula only: wage at or above the zone × skill rate. |

Formula — meets_minimum: IN/DL 2023-04-01 → 2023-09-30:

```
monthly_wage >= lookup(minimum_wage.monthly_rate, zone, skill)
```

### `working_hours` — Working hours and overtime (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| daily_hours | IN | new_code | 2025-11-21 → | 8 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm 8 hours a day. |
| weekly_hours | IN | new_code | 2025-11-21 → | 48 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm 48 hours a week. |
| spread_over_hours | IN | new_code | 2025-11-21 → | 10.5 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm spread-over 10.5 hours. |
| overtime_multiplier | IN | new_code | 2025-11-21 → | 2 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN | new_code | 2025-11-21 → | 0 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm the overtime limit (0 hours per not_seeded). |
| overtime_limit_period | IN | new_code | 2025-11-21 → | “not_seeded” | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm the period of the overtime limit. |
| overtime_day_divisor | IN | new_code | 2025-11-21 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN | new_code | 2025-11-21 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/MH | old_act | 2025-04-01 → | 9 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm 9 hours a day. |
| weekly_hours | IN/MH | old_act | 2025-04-01 → | 48 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm 48 hours a week. |
| spread_over_hours | IN/MH | old_act | 2025-04-01 → | 10.5 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm spread-over 10.5 hours. |
| overtime_multiplier | IN/MH | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/MH | old_act | 2025-04-01 → | 125 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm the overtime limit (125 hours per quarter). _Note: A 2025 amendment raising daily hours / overtime limits was reported; not checked._ |
| overtime_limit_period | IN/MH | old_act | 2025-04-01 → | “quarter” | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/MH | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/MH | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/GJ | old_act | 2025-04-01 → | 9 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm 9 hours a day. |
| weekly_hours | IN/GJ | old_act | 2025-04-01 → | 48 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm 48 hours a week. |
| spread_over_hours | IN/GJ | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm spread-over 12 hours. |
| overtime_multiplier | IN/GJ | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/GJ | old_act | 2025-04-01 → | 125 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm the overtime limit (125 hours per quarter). |
| overtime_limit_period | IN/GJ | old_act | 2025-04-01 → | “quarter” | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/GJ | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/GJ | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/KA | old_act | 2025-04-01 → | 9 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm 9 hours a day. |
| weekly_hours | IN/KA | old_act | 2025-04-01 → | 48 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm 48 hours a week. |
| spread_over_hours | IN/KA | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm spread-over 12 hours. |
| overtime_multiplier | IN/KA | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/KA | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm the overtime limit (0 hours per not_seeded). |
| overtime_limit_period | IN/KA | old_act | 2025-04-01 → | “not_seeded” | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/KA | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/KA | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/TN | old_act | 2025-04-01 → | 8 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm 8 hours a day. |
| weekly_hours | IN/TN | old_act | 2025-04-01 → | 48 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm 48 hours a week. |
| spread_over_hours | IN/TN | old_act | 2025-04-01 → | 10 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm spread-over 10 hours. |
| overtime_multiplier | IN/TN | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/TN | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm the overtime limit (0 hours per not_seeded). |
| overtime_limit_period | IN/TN | old_act | 2025-04-01 → | “not_seeded” | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/TN | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/TN | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/DL | old_act | 2025-04-01 → | 9 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm 9 hours a day. |
| weekly_hours | IN/DL | old_act | 2025-04-01 → | 48 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm 48 hours a week. |
| spread_over_hours | IN/DL | old_act | 2025-04-01 → | 10.5 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm spread-over 10.5 hours. |
| overtime_multiplier | IN/DL | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/DL | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm the overtime limit (0 hours per not_seeded). |
| overtime_limit_period | IN/DL | old_act | 2025-04-01 → | “not_seeded” | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/DL | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/DL | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/RJ | old_act | 2025-04-01 → | 9 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm 9 hours a day. |
| weekly_hours | IN/RJ | old_act | 2025-04-01 → | 48 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm 48 hours a week. |
| spread_over_hours | IN/RJ | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm spread-over 12 hours. |
| overtime_multiplier | IN/RJ | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/RJ | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm the overtime limit (0 hours per not_seeded). _Note: Overtime multiplier (1.5× or 2×) not confirmed._ |
| overtime_limit_period | IN/RJ | old_act | 2025-04-01 → | “not_seeded” | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/RJ | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/RJ | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |

Formula — overtime_pay: IN new_code 2025-11-21 →; overtime_pay: IN/MH old_act 2025-04-01 →; overtime_pay: IN/GJ old_act 2025-04-01 →; overtime_pay: IN/KA old_act 2025-04-01 →; overtime_pay: IN/TN old_act 2025-04-01 →; overtime_pay: IN/DL old_act 2025-04-01 →; overtime_pay: IN/RJ old_act 2025-04-01 →:

```
round_rupee(ordinary_monthly_wage / working_hours.overtime_day_divisor / working_hours.daily_hours * working_hours.overtime_multiplier * overtime_hours)
```

Regime selector `working_hours:regime`:

| Scope | Effective | Regime | Confidence | Reviewer must confirm |
|---|---|---|---|---|
| IN | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/MH | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/GJ | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/RJ | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/KA | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/TN | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/DL | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |

### `leave_statutory` — Statutory leave (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| eligibility_days_worked | IN | new_code | 2025-11-21 → | 180 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm earned leave needs 180 days worked. |
| work_days_per_leave_day | IN | new_code | 2025-11-21 → | 20 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN | new_code | 2025-11-21 → | 0 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN | new_code | 2025-11-21 → | 30 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm carry-forward cap 30 days. |
| casual_leave_days | IN | new_code | 2025-11-21 → | 0 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm 0 casual leave days. |
| sick_leave_days | IN | new_code | 2025-11-21 → | 0 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm 0 sick leave days. |
| annual_earned_leave | IN | new_code | 2025-11-21 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/MH | old_act | 2025-04-01 → | 240 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/MH | old_act | 2025-04-01 → | 20 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/MH | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/MH | old_act | 2025-04-01 → | 45 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm carry-forward cap 45 days. |
| casual_leave_days | IN/MH | old_act | 2025-04-01 → | 8 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm 8 casual leave days. |
| sick_leave_days | IN/MH | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm 0 sick leave days. |
| annual_earned_leave | IN/MH | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/GJ | old_act | 2025-04-01 → | 240 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/GJ | old_act | 2025-04-01 → | 20 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/GJ | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/GJ | old_act | 2025-04-01 → | 63 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm carry-forward cap 63 days. |
| casual_leave_days | IN/GJ | old_act | 2025-04-01 → | 7 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm 7 casual leave days. |
| sick_leave_days | IN/GJ | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm 0 sick leave days. |
| annual_earned_leave | IN/GJ | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/KA | old_act | 2025-04-01 → | 240 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/KA | old_act | 2025-04-01 → | 20 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/KA | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/KA | old_act | 2025-04-01 → | 30 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm carry-forward cap 30 days. |
| casual_leave_days | IN/KA | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm 0 casual leave days. |
| sick_leave_days | IN/KA | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm 12 sick leave days. |
| annual_earned_leave | IN/KA | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/TN | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm earned leave needs 0 days worked. |
| work_days_per_leave_day | IN/TN | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm earned leave is a fixed entitlement, not accrual per days worked. |
| fixed_annual_days | IN/TN | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm fixed entitlement 12 days. |
| carry_forward_cap | IN/TN | old_act | 2025-04-01 → | 24 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm carry-forward cap 24 days. |
| casual_leave_days | IN/TN | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm 12 casual leave days. |
| sick_leave_days | IN/TN | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm 0 sick leave days. |
| annual_earned_leave | IN/TN | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/DL | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm earned leave needs 0 days worked. |
| work_days_per_leave_day | IN/DL | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm earned leave is a fixed entitlement, not accrual per days worked. |
| fixed_annual_days | IN/DL | old_act | 2025-04-01 → | 15 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm fixed entitlement 15 days. |
| carry_forward_cap | IN/DL | old_act | 2025-04-01 → | 45 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm carry-forward cap 45 days. |
| casual_leave_days | IN/DL | old_act | 2025-04-01 → | 12 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm 12 casual leave days. |
| sick_leave_days | IN/DL | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm 0 sick leave days. |
| annual_earned_leave | IN/DL | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/RJ | old_act | 2025-04-01 → | 240 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/RJ | old_act | 2025-04-01 → | 20 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/RJ | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/RJ | old_act | 2025-04-01 → | 30 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm carry-forward cap 30 days. |
| casual_leave_days | IN/RJ | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm 0 casual leave days. |
| sick_leave_days | IN/RJ | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm 0 sick leave days. |
| annual_earned_leave | IN/RJ | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |

Formula — annual_earned_leave: IN new_code 2025-11-21 →; annual_earned_leave: IN/MH old_act 2025-04-01 →; annual_earned_leave: IN/GJ old_act 2025-04-01 →; annual_earned_leave: IN/KA old_act 2025-04-01 →; annual_earned_leave: IN/TN old_act 2025-04-01 →; annual_earned_leave: IN/DL old_act 2025-04-01 →; annual_earned_leave: IN/RJ old_act 2025-04-01 →:

```
if(leave_statutory.work_days_per_leave_day > 0, if(days_worked >= leave_statutory.eligibility_days_worked, floor(days_worked / leave_statutory.work_days_per_leave_day), 0), if(months_of_service >= 12, leave_statutory.fixed_annual_days, 0))
```

Regime selector `leave_statutory:regime`:

| Scope | Effective | Regime | Confidence | Reviewer must confirm |
|---|---|---|---|---|
| IN | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/MH | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/GJ | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/RJ | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/KA | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/TN | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |
| IN/DL | 2025-04-01 → | old_act | assumed from catalogue | Decide whether the state’s Shops and Establishments Act or the OSH Code (with state rules) governs office staff here, and from when; old Act seeded as the default while the state position is unclear. |

### `holiday_work` — Work on holidays and weekly offs

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| min_paid_holidays | IN |  | 2025-04-01 → | 3 | model_knowledge | assumed from catalogue | Confirm the national floor (26 Jan, 15 Aug, 2 Oct) and add each state’s festival-holiday minimum as a state version. |
| holiday_wage_multiplier | IN |  | 2025-04-01 → | 2 | catalogue | assumed from catalogue | Policy: twice the day’s wage for a worked holiday. |
| substitute_holiday_allowed | IN |  | 2025-04-01 → | yes | catalogue | assumed from catalogue | Policy: comp-off may replace the extra wage. |
| comp_off_validity_days | IN |  | 2025-04-01 → | 30 | policy | assumed from catalogue | Policy choice: comp-off validity (30 days proposed). |
| extra_pay | IN |  | 2025-04-01 → | formula (see below) | policy | assumed from catalogue | Confirm that a monthly-salaried employee already paid for the holiday gets (multiplier − 1) × day’s wage extra, or nothing extra when a substituted holiday is taken. |
| min_paid_holidays | IN/KA |  | 2025-04-01 → | 10 | [nfh_ka](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) | secondary only | Confirm 10 holidays a year under amended s.3 and whether it covers office staff of the company. |
| holiday_wage_multiplier | IN/KA |  | 2025-04-01 → | 2 | [nfh_ka](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) | secondary only | Confirm s.5(2): twice the wages at the employee’s option. |
| substitute_holiday_allowed | IN/KA |  | 2025-04-01 → | yes | [nfh_ka](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) | secondary only | Confirm s.5(2) option of wages plus substituted holiday. |
| comp_off_validity_days | IN/KA |  | 2025-04-01 → | 30 | policy, [nfh_ka](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) | assumed from catalogue | Policy: no statutory time limit found for the substituted holiday; 30 days proposed. |
| extra_pay | IN/KA |  | 2025-04-01 → | formula (see below) | policy | assumed from catalogue | Confirm that a monthly-salaried employee already paid for the holiday gets (multiplier − 1) × day’s wage extra, or nothing extra when a substituted holiday is taken. |

Formula — extra_pay: IN 2025-04-01 →; extra_pay: IN/KA 2025-04-01 →:

```
if(substitute_taken and holiday_work.substitute_holiday_allowed, ₹0, round_rupee(daily_wage * holidays_worked * (holiday_work.holiday_wage_multiplier - 1)))
```

### `bonus` — Statutory bonus (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| eligibility_wage_ceiling | IN | old_act | 2025-04-01 → | ₹21,000 | catalogue | assumed from catalogue | Confirm ₹21,000 (PB Act s.2(13)). |
| calculation_ceiling | IN | old_act | 2025-04-01 → | ₹7,000 | catalogue | assumed from catalogue | Confirm ₹7,000 or the scheduled-employment minimum wage, whichever higher (PB Act s.12). |
| minimum_rate | IN | old_act | 2025-04-01 → | 8.33% | catalogue | assumed from catalogue | Confirm PB Act s.10: minimum 8.33% or ₹100. |
| maximum_rate | IN | old_act | 2025-04-01 → | 20% | catalogue | assumed from catalogue | Confirm maximum 20% (PB Act s.11). |
| minimum_amount | IN | old_act | 2025-04-01 → | ₹100 | catalogue | assumed from catalogue | Confirm ₹100 minimum bonus (₹60 for employees under 15 not modelled). |
| minimum_days_worked | IN | old_act | 2025-04-01 → | 30 | catalogue | assumed from catalogue | Confirm at least 30 working days in the accounting year. |
| payment_within_months | IN | old_act | 2025-04-01 → | 8 | model_knowledge | assumed from catalogue | Confirm payment within 8 months of the accounting year end. |
| monthly_bonus_wage | IN | old_act | 2025-04-01 → | formula (see below) | catalogue, [bonus_notifications](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) | assumed from catalogue | Confirm eligibility is tested month by month and the month’s bonus wage is capped at max(calculation ceiling, minimum wage). |
| annual_bonus | IN | old_act | 2025-04-01 → | components: rate_applied, bonus (see below) | catalogue | assumed from catalogue | Confirm: declared rate clamped to 8.33–20%, rounded to the rupee, at least ₹100, only with 30+ days worked. |
| eligibility_wage_ceiling | IN | new_code | 2025-11-21 → | ₹21,000 | [bonus_notifications](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) | secondary only | Confirm the eligibility ceiling and that the appropriate government for the company’s establishments (state) has notified the same amount. _Note: Central notifications cover the central sphere; Bihar issued its own; no notification found for MH, GJ, RJ, KA, TN or DL._ |
| calculation_ceiling | IN | new_code | 2025-11-21 → | ₹7,000 | [bonus_notifications](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) | secondary only | Confirm ₹7,000 or the applicable minimum wage, whichever higher (secondary sources differ on “Central Government’s” vs “applicable” minimum wage). |
| minimum_rate | IN | new_code | 2025-11-21 → | 8.33% | catalogue | assumed from catalogue | Confirm Code on Wages s.26: minimum 8.33% or ₹100. |
| maximum_rate | IN | new_code | 2025-11-21 → | 20% | catalogue | assumed from catalogue | Confirm maximum 20% (Code on Wages s.26). |
| minimum_amount | IN | new_code | 2025-11-21 → | ₹100 | catalogue | assumed from catalogue | Confirm ₹100 minimum bonus (₹60 for employees under 15 not modelled). |
| minimum_days_worked | IN | new_code | 2025-11-21 → | 30 | catalogue | assumed from catalogue | Confirm at least 30 working days in the accounting year. |
| payment_within_months | IN | new_code | 2025-11-21 → | 8 | model_knowledge | assumed from catalogue | Confirm payment within 8 months of the accounting year end. |
| monthly_bonus_wage | IN | new_code | 2025-11-21 → | formula (see below) | catalogue, [bonus_notifications](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) | assumed from catalogue | Confirm eligibility is tested month by month and the month’s bonus wage is capped at max(calculation ceiling, minimum wage). |
| annual_bonus | IN | new_code | 2025-11-21 → | components: rate_applied, bonus (see below) | catalogue | assumed from catalogue | Confirm: declared rate clamped to 8.33–20%, rounded to the rupee, at least ₹100, only with 30+ days worked. |

Formula — monthly_bonus_wage: IN old_act 2025-04-01 →; monthly_bonus_wage: IN new_code 2025-11-21 →:

```
if(bonus_wage <= bonus.eligibility_wage_ceiling, min(bonus_wage, max(bonus.calculation_ceiling, minimum_wage_monthly)), ₹0)
```

Formula — annual_bonus: IN old_act 2025-04-01 →; annual_bonus: IN new_code 2025-11-21 →:

```
rate_applied = clamp(declared_rate, bonus.minimum_rate, bonus.maximum_rate)
bonus = max(round_rupee(year_bonus_wages * rate_applied), bonus.minimum_amount)   [only when days_worked >= bonus.minimum_days_worked and year_bonus_wages > ₹0]
```

Regime selector `bonus:regime`:

| Scope | Effective | Regime | Confidence | Reviewer must confirm |
|---|---|---|---|---|
| IN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |

### `gratuity` — Gratuity (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| days_wages_per_year | IN | old_act | 2025-04-01 → | 15 | catalogue, [gratuity_ceiling](https://hellobanker.in/?p=87268) | assumed from catalogue | Confirm 15 days’ wages per year of service. |
| days_divisor | IN | old_act | 2025-04-01 → | 26 | catalogue, [gratuity_ceiling](https://hellobanker.in/?p=87268) | assumed from catalogue | Confirm 26 as the divisor for monthly-rated staff. |
| minimum_service_years | IN | old_act | 2025-04-01 → | 5 | catalogue | assumed from catalogue | Confirm 5 years’ continuous service (not for death/disablement), incl. the 4 years 240 days reading. |
| fixed_term_minimum_service_years | IN | old_act | 2025-04-01 → | 5 | model_knowledge | assumed from catalogue | Confirm fixed-term staff needed 5 years under the PG Act. |
| fixed_term_pro_rata | IN | old_act | 2025-04-01 → | no | model_knowledge | assumed from catalogue | Confirm no pro-rata gratuity before the Code. |
| part_year_months | IN | old_act | 2025-04-01 → | 6 | catalogue | assumed from catalogue | Confirm a part year above 6 months counts as a full year. |
| ceiling | IN | old_act | 2025-04-01 → | ₹20,00,000 | [gratuity_ceiling](https://hellobanker.in/?p=87268) | secondary only | Confirm the ₹20 lakh ceiling (S.O. of 29 Mar 2018 under PG Act; MoLE letter 3 Aug 2026 reportedly says it continues under the SS Code). _Note: No fresh ceiling notification under SS Code s.53 found._ |
| payment_within_days | IN | old_act | 2025-04-01 → | 30 | catalogue | assumed from catalogue | Confirm payment within 30 days of becoming payable. |
| amount | IN | old_act | 2025-04-01 → | components: service_years, eligible, countable_years, gratuity (see below) | catalogue | assumed from catalogue | Confirm formula: last wage × 15 / 26 × years counted, nearest rupee, capped; fixed-term staff counted by exact service under the Code. |
| days_wages_per_year | IN | new_code | 2025-11-21 → | 15 | catalogue, [gratuity_ceiling](https://hellobanker.in/?p=87268) | assumed from catalogue | Confirm 15 days’ wages per year of service. |
| days_divisor | IN | new_code | 2025-11-21 → | 26 | catalogue, [gratuity_ceiling](https://hellobanker.in/?p=87268) | assumed from catalogue | Confirm 26 as the divisor for monthly-rated staff. |
| minimum_service_years | IN | new_code | 2025-11-21 → | 5 | catalogue | assumed from catalogue | Confirm 5 years’ continuous service (not for death/disablement), incl. the 4 years 240 days reading. |
| fixed_term_minimum_service_years | IN | new_code | 2025-11-21 → | 1 | [gratuity_ceiling](https://hellobanker.in/?p=87268), catalogue | secondary only | Confirm fixed-term employees qualify after 1 year. |
| fixed_term_pro_rata | IN | new_code | 2025-11-21 → | yes | catalogue | assumed from catalogue | Confirm “pro rata” means exact service (years + months/12) rather than the >6-month round-up. _Note: One source says r.33 SS (Central) Rules 2026 rounds a part year over six months up; if that applies to fixed-term staff too, set this to false._ |
| part_year_months | IN | new_code | 2025-11-21 → | 6 | catalogue | assumed from catalogue | Confirm a part year above 6 months counts as a full year. |
| ceiling | IN | new_code | 2025-11-21 → | ₹20,00,000 | [gratuity_ceiling](https://hellobanker.in/?p=87268) | secondary only | Confirm the ₹20 lakh ceiling (S.O. of 29 Mar 2018 under PG Act; MoLE letter 3 Aug 2026 reportedly says it continues under the SS Code). _Note: No fresh ceiling notification under SS Code s.53 found._ |
| payment_within_days | IN | new_code | 2025-11-21 → | 30 | catalogue | assumed from catalogue | Confirm payment within 30 days of becoming payable. |
| amount | IN | new_code | 2025-11-21 → | components: service_years, eligible, countable_years, gratuity (see below) | catalogue | assumed from catalogue | Confirm formula: last wage × 15 / 26 × years counted, nearest rupee, capped; fixed-term staff counted by exact service under the Code. |

Formula — amount: IN old_act 2025-04-01 →; amount: IN new_code 2025-11-21 →:

```
service_years = completed_years + extra_months / 12
eligible = death_or_disablement or service_years >= if(is_fixed_term, gratuity.fixed_term_minimum_service_years, gratuity.minimum_service_years)
countable_years = if(is_fixed_term and gratuity.fixed_term_pro_rata, service_years, completed_years + if(extra_months > gratuity.part_year_months, 1, 0))
gratuity = min(round_rupee(last_wage * gratuity.days_wages_per_year / gratuity.days_divisor * countable_years), gratuity.ceiling)   [only when eligible]
```

Regime selector `gratuity:regime`:

| Scope | Effective | Regime | Confidence | Reviewer must confirm |
|---|---|---|---|---|
| IN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |

### `income_tax` — Income tax on salary

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| law | IN |  | 2025-04-01 → 2026-03-31 | “it_act_1961” | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm. |
| tax_year | IN |  | 2025-04-01 → 2026-03-31 | “2025-26” | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm. |
| new_regime_section | IN |  | 2025-04-01 → 2026-03-31 | “115BAC” | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm. |
| rebate_section | IN |  | 2025-04-01 → 2026-03-31 | “87A” | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm. |
| salary_tds_section | IN |  | 2025-04-01 → 2026-03-31 | “192” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) | secondary only | Confirm. |
| new_slabs | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹4,00,000: 0%; ≤ ₹8,00,000: 5%; ≤ ₹12,00,000: 10%; ≤ ₹16,00,000: 15%; ≤ ₹20,00,000: 20%; ≤ ₹24,00,000: 25%; above: 30% [progressive] | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm new-regime slabs: nil to ₹4 lakh, then 5/10/15/20/25% per ₹4 lakh, 30% above ₹24 lakh. |
| old_slabs_below_60 | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹2,50,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm old-regime slabs below 60: nil to ₹2.5 lakh, 5% to ₹5 lakh, 20% to ₹10 lakh, 30% above. |
| old_slabs_60_to_79 | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹3,00,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm old-regime slabs 60–79: nil to ₹3 lakh. |
| old_slabs_80_plus | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹5,00,000: 0%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm old-regime slabs 80+: nil to ₹5 lakh. |
| new_standard_deduction | IN |  | 2025-04-01 → 2026-03-31 | ₹75,000 | [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf), catalogue | secondary only | Confirm standard deduction ₹75,000 (new regime) / ₹50,000 (old regime) under s.16(ia) for FY 2025-26. _Note: The e-filing portal page read does not state the standard deduction._ |
| old_standard_deduction | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf), catalogue | secondary only | Confirm standard deduction ₹75,000 (new regime) / ₹50,000 (old regime) under s.16(ia) for FY 2025-26. _Note: The e-filing portal page read does not state the standard deduction._ |
| new_rebate_income_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹12,00,000 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm rebate limit ₹12 lakh (new regime). |
| new_rebate_max | IN |  | 2025-04-01 → 2026-03-31 | ₹60,000 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm rebate up to ₹60,000 (new regime). |
| new_rebate_marginal_relief | IN |  | 2025-04-01 → 2026-03-31 | yes | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm marginal relief: tax above the rebate limit never exceeds income above the limit (new regime). |
| old_rebate_income_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹5,00,000 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm rebate limit ₹5 lakh (old regime). |
| old_rebate_max | IN |  | 2025-04-01 → 2026-03-31 | ₹12,500 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm rebate up to ₹12,500 (old regime). |
| new_surcharge_rates | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; above: 25% | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm new-regime surcharge: 10% above ₹50 lakh, 15% above ₹1 crore, 25% above ₹2 crore (capped at 25%). |
| new_surcharge_floor | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; above: ₹2,00,00,000 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Derived: lower threshold of each new-regime surcharge band (must match new_surcharge_rates). |
| old_surcharge_rates | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; ≤ ₹5,00,00,000: 25%; above: 37% | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm old-regime surcharge: 10% / 15% / 25% / 37% above ₹50 lakh / ₹1 crore / ₹2 crore / ₹5 crore. |
| old_surcharge_floor | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; ≤ ₹5,00,00,000: ₹2,00,00,000; above: ₹5,00,00,000 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Derived: lower threshold of each old-regime surcharge band (must match old_surcharge_rates). |
| cess_rate | IN |  | 2025-04-01 → 2026-03-31 | 4% | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary confirmed | Confirm 4% health and education cess on tax plus surcharge. |
| income_rounding_step | IN |  | 2025-04-01 → 2026-03-31 | ₹10 | model_knowledge | assumed from catalogue | Confirm total income is rounded to the nearest ₹10 (s.288A of the 1961 Act / its 2025-Act equivalent). |
| tax_rounding_step | IN |  | 2025-04-01 → 2026-03-31 | ₹10 | model_knowledge | assumed from catalogue | Confirm tax payable is rounded to the nearest ₹10 (s.288B / 2025-Act equivalent). |
| computation | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, standard_deduction, taxable_income, base_tax, rebate_limit, rebate, tax_after_rebate, surcharge_rate, surcharge_floor, floor_rate, tax_at_floor, surcharge, cess, total_tax (see below) | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1), catalogue | assumed from catalogue | Confirm the order: standard deduction → total income (₹10) → slab tax → rebate (with marginal relief) → surcharge with marginal relief → 4% cess → ₹10 rounding; rebate for residents only. |
| tax_year_start | IN |  | 2025-04-01 → 2026-03-31 | 2025-04-01 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | secondary only | Confirm FY 2025-26 starts 1 Apr 2025. _Note: The e-filing page names AY 2026-27; the FY dates are the previous year under s.3._ |
| tax_year_end | IN |  | 2025-04-01 → 2026-03-31 | 2026-03-31 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | secondary only | Confirm FY 2025-26 ends 31 Mar 2026. _Note: The e-filing page names AY 2026-27; the FY dates are the previous year under s.3._ |
| default_regime | IN |  | 2025-04-01 → 2026-03-31 | “new” | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) | secondary only | Confirm the new regime (s.115BAC(1A)) applies for TDS unless the employee intimates the old regime. |
| regime_change_until_month | IN |  | 2025-04-01 → 2026-03-31 | 0 | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) | assumed from catalogue | Decide whether an employee may change the regime intimated for TDS during the year, and up to which month (1 = April). Seeded 0 = no change during the year. _Note: Circular 04/2023 asks for the intimation each year; the summaries read do not say whether it may be revised mid-year. Section 192(3) lets the employer adjust for excess or shortfall within the year._ |
| regime_reference | IN |  | 2025-04-01 → 2026-03-31 | “s.115BAC(1A) / (6); CBDT Circular 04/2023” | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) | secondary only | Confirm. |
| hra_section | IN |  | 2025-04-01 → 2026-03-31 | “10(13A), Rule 2A” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm. |
| standard_deduction_section | IN |  | 2025-04-01 → 2026-03-31 | “16(ia)” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm. |
| professional_tax_section | IN |  | 2025-04-01 → 2026-03-31 | “16(iii)” | model_knowledge | assumed from catalogue | Confirm. |
| perquisite_section | IN |  | 2025-04-01 → 2026-03-31 | “17(2)” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm. |
| allowance_exemption_section | IN |  | 2025-04-01 → 2026-03-31 | “10(14)(ii), Rule 2BB” | model_knowledge | assumed from catalogue | Confirm. |
| house_property_section | IN |  | 2025-04-01 → 2026-03-31 | “24(b), 71(3A)” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm (mapping lists 24 only). |
| arrears_relief_section | IN |  | 2025-04-01 → 2026-03-31 | “89” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm. |
| deduction_sections | IN |  | 2025-04-01 → 2026-03-31 | investments: 80C; pension_fund: 80CCC; nps_employee: 80CCD(1); nps_additional: 80CCD(1B); nps_employer: 80CCD(2); health_self: 80D; health_parents: 80D; education_loan_interest: 80E; donations: 80G; deposit_interest: 80TTA / 80TTB | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm the 1961 Chapter VI-A section for each head; combined limit under 80CCE. |
| salary_categories | IN |  | 2025-04-01 → 2026-03-31 | basic: basic_salary; da: basic_salary; hra: hra; default other | model_knowledge | assumed from catalogue | Confirm “salary” for the HRA and employer-NPS limits = basic + DA. DA counts only where the terms of employment make it part of retirement benefits, and turnover-based commission also counts; neither distinction is visible from the wage category. |
| hra_rent_excess_share | IN |  | 2025-04-01 → 2026-03-31 | 10% | model_knowledge | assumed from catalogue | Confirm HRA limb: rent paid less 10% of salary. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| hra_metro_share | IN |  | 2025-04-01 → 2026-03-31 | 50% | model_knowledge | assumed from catalogue | Confirm 50% of salary for the listed cities. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| hra_other_share | IN |  | 2025-04-01 → 2026-03-31 | 40% | model_knowledge | assumed from catalogue | Confirm 40% of salary elsewhere. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| hra_city_class | IN |  | 2025-04-01 → 2026-03-31 | delhi: metro; mumbai: metro; kolkata: metro; chennai: metro; default other | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm the 50% cities under Rule 2A for FY 2025-26: Delhi, Mumbai, Kolkata, Chennai only. _Note: KPMG on the 2026 Rules lists the four cities added from 1 Apr 2026, implying these four before._ |
| hra_exempt_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm HRA is not exempt in the new (default) regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| hra_exemption | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, allowed, city_share, limb_received, limb_rent_excess, limb_salary_share, exemption (see below) | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf), model_knowledge | assumed from catalogue | Confirm HRA exemption = least of HRA received, rent − 10% of salary, 50%/40% of salary, for the months rent is paid, accommodation not owned. The calculator evaluates it per stretch of months with the same rent and city. |
| children_education_monthly | IN |  | 2025-04-01 → 2026-03-31 | ₹100 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹100 per child per month (Rule 2BB, FY 2025-26). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| hostel_monthly | IN |  | 2025-04-01 → 2026-03-31 | ₹300 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹300 per child per month (Rule 2BB, FY 2025-26). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| allowance_children_max | IN |  | 2025-04-01 → 2026-03-31 | 2 | model_knowledge | assumed from catalogue | Confirm children education / hostel allowance is for at most two children. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| allowance_exemptions_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm children education and hostel allowances are not exempt in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| allowance_exemptions | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, allowed, eligible_children, education_exempt, hostel_exempt, total (see below) | model_knowledge | assumed from catalogue | Confirm the allowance is exempt up to the monthly amount per child (at most two) for the months received, old regime only. |
| car_perquisite_values | IN |  | 2025-04-01 → 2026-03-31 | employer / up_to_1600cc: ₹1,800; employer / above_1600cc: ₹2,400; employee / up_to_1600cc: ₹600; employee / above_1600cc: ₹900 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm Rule 3 values for FY 2025-26: ₹1,800 / ₹2,400 a month when the employer meets running costs, ₹600 / ₹900 when the employee meets private-use costs. _Note: Values given by KPMG as the “old” 1962-Rules figures. Some secondary sources state ₹5,000 / ₹7,000 already for earlier years; resolve against Rule 3 as amended up to 31 Mar 2026._ |
| driver_perquisite_value | IN |  | 2025-04-01 → 2026-03-31 | ₹900 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹900 a month for a driver (FY 2025-26). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| motor_car_perquisite | IN |  | 2025-04-01 → 2026-03-31 | components: monthly, value (see below) | model_knowledge | assumed from catalogue | Confirm the flat monthly value for a car used partly for private purposes (by engine size and who bears running costs) plus the driver value. Cars used only for official or only for private purposes are not modelled (supply the value as a perquisite input). |
| professional_tax_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm professional tax is not deductible from salary in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| salary_income | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, gross, exemptions, pt_allowed, net_salary (see below) | model_knowledge | assumed from catalogue | Confirm the order: gross salary (all employers) + perquisites − exempt allowances − professional tax (old regime) = salary before the standard deduction (applied in `computation`). |
| self_occupied_interest_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹2,00,000 | model_knowledge | assumed from catalogue | Confirm ₹2,00,000 limit on interest for self-occupied property. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| self_occupied_interest_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm no self-occupied interest deduction in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| house_property_loss_setoff_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹2,00,000 | model_knowledge | assumed from catalogue | Confirm house-property loss set off against other heads up to ₹2,00,000. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| house_property_loss_setoff_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm no set-off of house-property loss against other heads in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| house_property | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, interest_allowed, before_setoff, income (see below) | model_knowledge | assumed from catalogue | Confirm: self-occupied interest limited (old regime only); loss set off against other income only up to the limit and never in the new regime. Salary TDS may be reduced only for a house-property loss. |
| combined_investment_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹1,50,000 | model_knowledge | assumed from catalogue | Confirm combined ₹1,50,000 limit for investments, pension fund and own NPS contribution. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| nps_additional_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | model_knowledge | assumed from catalogue | Confirm additional ₹50,000 for own NPS contribution. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| nps_employer_share_old | IN |  | 2025-04-01 → 2026-03-31 | 10% | model_knowledge | assumed from catalogue | Confirm employer NPS limit 10% of salary (non-government employer, old regime). _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| nps_employer_share_new | IN |  | 2025-04-01 → 2026-03-31 | 14% | model_knowledge | assumed from catalogue | Confirm employer NPS limit 14% of salary in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| health_insurance_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹25,000 | model_knowledge | assumed from catalogue | Confirm ₹25,000 health insurance limit (self/family; parents separately). _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| health_insurance_senior_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | model_knowledge | assumed from catalogue | Confirm ₹50,000 where the insured person is a senior citizen. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| deposit_interest_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹10,000 | model_knowledge | assumed from catalogue | Confirm ₹10,000 savings-account interest deduction (non-senior). _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| deposit_interest_senior_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | model_knowledge | assumed from catalogue | Confirm ₹50,000 deposit interest deduction for senior citizens. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| new_regime_deduction_heads | IN |  | 2025-04-01 → 2026-03-31 | nps_employer: true; default false | model_knowledge | assumed from catalogue | Confirm the only deduction head (of those modelled) allowed in the new regime is the employer NPS contribution. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| deductions | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, is_senior, eligible_investments, eligible_pension_fund, eligible_nps_employee, eligible_nps_additional, eligible_nps_employer, eligible_health_self, eligible_health_parents, eligible_education_loan_interest, eligible_donations, eligible_deposit_interest, combined_allowed, allowed_investments, allowed_pension_fund, allowed_nps_employee, allowed_nps_additional, nps_employer_limit, allowed_nps_employer, allowed_health_self, allowed_health_parents, allowed_education_loan_interest, allowed_donations, allowed_deposit_interest, total (see below) | model_knowledge | assumed from catalogue | Confirm per-head and combined limits and that the employee claim, not the employer, decides the split inside the combined limit. Donations are taken at the qualifying amount declared (fund-wise limits and the 10% cap are not modelled); deposit interest is savings-account interest below 60 and all deposit interest from 60. |
| tds_period_rounding | IN |  | 2025-04-01 → 2026-03-31 | formula (see below) | model_knowledge | assumed from catalogue | Confirm each period’s TDS is rounded to the nearest rupee. _Note: The rounding provision read (s.516 of the 2025 Bill: “any amount payable … rounded off to the nearest multiple of ₹10”) may be read to apply to tax deducted; payroll practice rounds TDS to the rupee. The last period of the year always takes the exact remainder._ |
| law | IN |  | 2026-04-01 → 2027-03-31 | “it_act_2025” | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| tax_year | IN |  | 2026-04-01 → 2027-03-31 | “2026-27” | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| new_regime_section | IN |  | 2026-04-01 → 2027-03-31 | “202” | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm s.202 is the default (new) regime section. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| rebate_section | IN |  | 2026-04-01 → 2027-03-31 | “156” | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/) | assumed from catalogue | Confirm the rebate section number in the 2025 Act. _Note: Sources disagree: one search summary says s.156, TAXAJ says the rebate sits in s.202._ |
| salary_tds_section | IN |  | 2026-04-01 → 2027-03-31 | “392” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html), catalogue | secondary only | Confirm s.392 (salary TDS). |
| new_slabs | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹4,00,000: 0%; ≤ ₹8,00,000: 5%; ≤ ₹12,00,000: 10%; ≤ ₹16,00,000: 15%; ≤ ₹20,00,000: 20%; ≤ ₹24,00,000: 25%; above: 30% [progressive] | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm new-regime slabs: nil to ₹4 lakh, then 5/10/15/20/25% per ₹4 lakh, 30% above ₹24 lakh. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_slabs_below_60 | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹2,50,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm old-regime slabs below 60: nil to ₹2.5 lakh, 5% to ₹5 lakh, 20% to ₹10 lakh, 30% above. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_slabs_60_to_79 | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹3,00,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm old-regime slabs 60–79: nil to ₹3 lakh. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_slabs_80_plus | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹5,00,000: 0%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm old-regime slabs 80+: nil to ₹5 lakh. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| new_standard_deduction | IN |  | 2026-04-01 → 2027-03-31 | ₹75,000 | [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf), [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/) | secondary only | Confirm standard deduction ₹75,000 where tax is computed under s.202(1), else ₹50,000. _Note: Read only as a search excerpt of the official Act PDF (403 on fetch)._ |
| old_standard_deduction | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf), [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/) | secondary only | Confirm standard deduction ₹75,000 where tax is computed under s.202(1), else ₹50,000. _Note: Read only as a search excerpt of the official Act PDF (403 on fetch)._ |
| new_rebate_income_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹12,00,000 | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm rebate limit ₹12 lakh (new regime). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| new_rebate_max | IN |  | 2026-04-01 → 2027-03-31 | ₹60,000 | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm rebate up to ₹60,000 (new regime). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| new_rebate_marginal_relief | IN |  | 2026-04-01 → 2027-03-31 | yes | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm marginal relief: tax above the rebate limit never exceeds income above the limit (new regime). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_rebate_income_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹5,00,000 | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm rebate limit ₹5 lakh (old regime). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_rebate_max | IN |  | 2026-04-01 → 2027-03-31 | ₹12,500 | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm rebate up to ₹12,500 (old regime). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| new_surcharge_rates | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; above: 25% | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm new-regime surcharge: 10% above ₹50 lakh, 15% above ₹1 crore, 25% above ₹2 crore (capped at 25%). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| new_surcharge_floor | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; above: ₹2,00,00,000 | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Derived: lower threshold of each new-regime surcharge band (must match new_surcharge_rates). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_surcharge_rates | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; ≤ ₹5,00,00,000: 25%; above: 37% | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm old-regime surcharge: 10% / 15% / 25% / 37% above ₹50 lakh / ₹1 crore / ₹2 crore / ₹5 crore. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| old_surcharge_floor | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; ≤ ₹5,00,00,000: ₹2,00,00,000; above: ₹5,00,00,000 | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Derived: lower threshold of each old-regime surcharge band (must match old_surcharge_rates). _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| cess_rate | IN |  | 2026-04-01 → 2027-03-31 | 4% | [it_taxaj_2627](https://www.taxaj.com/learn/new-incometax-slab-rates/), [it_act_2025_pdf](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | secondary only | Confirm 4% health and education cess on tax plus surcharge. _Note: Secondary sources say s.202 of the 2025 Act carries the 2025-26 rates unchanged into tax year 2026-27 and Finance Act 2026 made no change; the Act PDF on incometaxindia.gov.in returned 403._ |
| income_rounding_step | IN |  | 2026-04-01 → 2027-03-31 | ₹10 | model_knowledge | assumed from catalogue | Confirm total income is rounded to the nearest ₹10 (s.288A of the 1961 Act / its 2025-Act equivalent). |
| tax_rounding_step | IN |  | 2026-04-01 → 2027-03-31 | ₹10 | model_knowledge | assumed from catalogue | Confirm tax payable is rounded to the nearest ₹10 (s.288B / 2025-Act equivalent). |
| computation | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, standard_deduction, taxable_income, base_tax, rebate_limit, rebate, tax_after_rebate, surcharge_rate, surcharge_floor, floor_rate, tax_at_floor, surcharge, cess, total_tax (see below) | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1), catalogue | assumed from catalogue | Confirm the order: standard deduction → total income (₹10) → slab tax → rebate (with marginal relief) → surcharge with marginal relief → 4% cess → ₹10 rounding; rebate for residents only. |
| tax_year_start | IN |  | 2026-04-01 → 2027-03-31 | 2026-04-01 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm tax year 2026-27 starts 1 Apr 2026 (s.3). _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| tax_year_end | IN |  | 2026-04-01 → 2027-03-31 | 2027-03-31 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm tax year 2026-27 ends 31 Mar 2027 (s.3). _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| default_regime | IN |  | 2026-04-01 → 2027-03-31 | “new” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm s.202(1) applies unless the option under s.202(4) is exercised. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| regime_change_until_month | IN |  | 2026-04-01 → 2027-03-31 | 0 | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt), [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Decide whether a change of regime for TDS is accepted during the year and up to which month (1 = April). Seeded 0 = no change. _Note: No 2025-Act circular on employee intimation located; Circular 04/2023 was issued under the 1961 Act. s.392(5)(c) lets the employer adjust for excess or shortfall within the year._ |
| regime_reference | IN |  | 2026-04-01 → 2027-03-31 | “s.202(1) / 202(4)” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm, and name the CBDT instruction on intimation under the 2025 Act if any. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| hra_section | IN |  | 2026-04-01 → 2027-03-31 | “Schedule III Sl. No. 11 (s.11)” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm, and the rule that prescribes the limits (secondary sources: rule 279). _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| standard_deduction_section | IN |  | 2026-04-01 → 2027-03-31 | “19(1) Table Sl. No. 2” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| professional_tax_section | IN |  | 2026-04-01 → 2027-03-31 | “19(1) Table Sl. No. 1” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| perquisite_section | IN |  | 2026-04-01 → 2027-03-31 | “17” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| allowance_exemption_section | IN |  | 2026-04-01 → 2027-03-31 | “Schedule III Sl. No. 13 (s.11)” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Confirm children education / hostel allowance falls under Sl. No. 13 (allowances for personal expenses, as prescribed). |
| house_property_section | IN |  | 2026-04-01 → 2027-03-31 | “22(2), 109(1)(b)” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| arrears_relief_section | IN |  | 2026-04-01 → 2027-03-31 | “157” | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| deduction_sections | IN |  | 2026-04-01 → 2027-03-31 | investments: 123 (Schedule XV); pension_fund: 123 (Schedule XV); nps_employee: 123 (Schedule XV); nps_additional: 124(3); nps_employer: 124(1)–(2); health_self: 126; health_parents: 126; education_loan_interest: 129; donations: 133; deposit_interest: 153 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf), [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm each head’s 2025-Act section. _Note: Own NPS contribution within the combined limit inferred from s.124(6) (“paragraph 1(y) of Schedule XV”); the concordance read maps 80CCD to 124 generally. Sources disagree on 80CCC/80CCD(1)._ |
| salary_categories | IN |  | 2026-04-01 → 2027-03-31 | basic: basic_salary; da: basic_salary; hra: hra; default other | model_knowledge | assumed from catalogue | Confirm “salary” for the HRA and employer-NPS limits = basic + DA. DA counts only where the terms of employment make it part of retirement benefits, and turnover-based commission also counts; neither distinction is visible from the wage category. |
| hra_rent_excess_share | IN |  | 2026-04-01 → 2027-03-31 | 10% | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | assumed from catalogue | Confirm HRA limb: rent paid less 10% of salary. _Note: Prescribed by the Income-tax Rules 2026 (not read); KPMG mentions the city list and allowance amounts but not these shares or the child limit._ |
| hra_metro_share | IN |  | 2026-04-01 → 2027-03-31 | 50% | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | assumed from catalogue | Confirm 50% of salary for the listed cities. _Note: Prescribed by the Income-tax Rules 2026 (not read); KPMG mentions the city list and allowance amounts but not these shares or the child limit._ |
| hra_other_share | IN |  | 2026-04-01 → 2027-03-31 | 40% | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | assumed from catalogue | Confirm 40% of salary elsewhere. _Note: Prescribed by the Income-tax Rules 2026 (not read); KPMG mentions the city list and allowance amounts but not these shares or the child limit._ |
| hra_city_class | IN |  | 2026-04-01 → 2027-03-31 | ahmedabad: metro; bengaluru: metro; chennai: metro; delhi: metro; hyderabad: metro; kolkata: metro; mumbai: metro; pune: metro; default other | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm the 50% cities from 1 Apr 2026: Delhi, Mumbai, Kolkata, Chennai, Ahmedabad, Bengaluru, Hyderabad, Pune; and whether “Delhi” means NCT of Delhi or the city only. _Note: Secondary sources attribute the list to rule 279 of the Income-tax Rules 2026; some called it a draft._ |
| hra_exempt_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm HRA is not exempt in the new (default) regime. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| hra_exemption | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, allowed, city_share, limb_received, limb_rent_excess, limb_salary_share, exemption (see below) | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf), model_knowledge | assumed from catalogue | Confirm HRA exemption = least of HRA received, rent − 10% of salary, 50%/40% of salary, for the months rent is paid, accommodation not owned. The calculator evaluates it per stretch of months with the same rent and city. |
| children_education_monthly | IN |  | 2026-04-01 → 2027-03-31 | ₹3,000 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹3,000 per child per month from 1 Apr 2026. _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| hostel_monthly | IN |  | 2026-04-01 → 2027-03-31 | ₹9,000 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹9,000 per child per month. _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| allowance_children_max | IN |  | 2026-04-01 → 2027-03-31 | 2 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | assumed from catalogue | Confirm children education / hostel allowance is for at most two children. _Note: Prescribed by the Income-tax Rules 2026 (not read); KPMG mentions the city list and allowance amounts but not these shares or the child limit._ |
| allowance_exemptions_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm children education and hostel allowances are not exempt in the new regime. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| allowance_exemptions | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, allowed, eligible_children, education_exempt, hostel_exempt, total (see below) | model_knowledge | assumed from catalogue | Confirm the allowance is exempt up to the monthly amount per child (at most two) for the months received, old regime only. |
| car_perquisite_values | IN |  | 2026-04-01 → 2027-03-31 | employer / up_to_1600cc: ₹5,000; employer / above_1600cc: ₹7,000; employee / up_to_1600cc: ₹2,000; employee / above_1600cc: ₹3,000 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹5,000 / ₹7,000 a month (employer meets running costs; electric cars in the lower band) and ₹2,000 / ₹3,000 (employee meets private-use costs). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| driver_perquisite_value | IN |  | 2026-04-01 → 2027-03-31 | ₹3,000 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹3,000 a month for a driver. _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| motor_car_perquisite | IN |  | 2026-04-01 → 2027-03-31 | components: monthly, value (see below) | model_knowledge | assumed from catalogue | Confirm the flat monthly value for a car used partly for private purposes (by engine size and who bears running costs) plus the driver value. Cars used only for official or only for private purposes are not modelled (supply the value as a perquisite input). |
| professional_tax_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm professional tax is not deductible from salary in the new regime. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| salary_income | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, gross, exemptions, pt_allowed, net_salary (see below) | model_knowledge | assumed from catalogue | Confirm the order: gross salary (all employers) + perquisites − exempt allowances − professional tax (old regime) = salary before the standard deduction (applied in `computation`). |
| self_occupied_interest_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹2,00,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm ₹2,00,000 limit on interest for self-occupied property. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| self_occupied_interest_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm no self-occupied interest deduction in the new regime. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| house_property_loss_setoff_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹2,00,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm house-property loss set off against other heads up to ₹2,00,000. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| house_property_loss_setoff_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm no set-off of house-property loss against other heads in the new regime. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| house_property | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, interest_allowed, before_setoff, income (see below) | model_knowledge | assumed from catalogue | Confirm: self-occupied interest limited (old regime only); loss set off against other income only up to the limit and never in the new regime. Salary TDS may be reduced only for a house-property loss. |
| combined_investment_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹1,50,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm combined ₹1,50,000 limit for investments, pension fund and own NPS contribution. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| nps_additional_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm additional ₹50,000 for own NPS contribution. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| nps_employer_share_old | IN |  | 2026-04-01 → 2027-03-31 | 10% | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm employer NPS limit 10% of salary (non-government employer, old regime). _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| nps_employer_share_new | IN |  | 2026-04-01 → 2027-03-31 | 14% | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm employer NPS limit 14% of salary in the new regime. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| health_insurance_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹25,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm ₹25,000 health insurance limit (self/family; parents separately). _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| health_insurance_senior_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm ₹50,000 where the insured person is a senior citizen. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| deposit_interest_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹10,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm ₹10,000 savings-account interest deduction (non-senior). _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| deposit_interest_senior_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm ₹50,000 deposit interest deduction for senior citizens. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| new_regime_deduction_heads | IN |  | 2026-04-01 → 2027-03-31 | nps_employer: true; default false | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm the only deduction head (of those modelled) allowed in the new regime is the employer NPS contribution. _Note: Read in the Income-tax Bill 2025 as passed by Lok Sabha (primary legislative text); the enacted Act as amended by the Finance Act 2026 (incometaxindia.gov.in) returned 403, so graded secondary._ |
| deductions | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, is_senior, eligible_investments, eligible_pension_fund, eligible_nps_employee, eligible_nps_additional, eligible_nps_employer, eligible_health_self, eligible_health_parents, eligible_education_loan_interest, eligible_donations, eligible_deposit_interest, combined_allowed, allowed_investments, allowed_pension_fund, allowed_nps_employee, allowed_nps_additional, nps_employer_limit, allowed_nps_employer, allowed_health_self, allowed_health_parents, allowed_education_loan_interest, allowed_donations, allowed_deposit_interest, total (see below) | model_knowledge | assumed from catalogue | Confirm per-head and combined limits and that the employee claim, not the employer, decides the split inside the combined limit. Donations are taken at the qualifying amount declared (fund-wise limits and the 10% cap are not modelled); deposit interest is savings-account interest below 60 and all deposit interest from 60. |
| tds_period_rounding | IN |  | 2026-04-01 → 2027-03-31 | formula (see below) | model_knowledge | assumed from catalogue | Confirm each period’s TDS is rounded to the nearest rupee. _Note: The rounding provision read (s.516 of the 2025 Bill: “any amount payable … rounded off to the nearest multiple of ₹10”) may be read to apply to tax deducted; payroll practice rounds TDS to the rupee. The last period of the year always takes the exact remainder._ |

Formula — computation: IN 2025-04-01 → 2026-03-31; computation: IN 2026-04-01 → 2027-03-31:

```
is_new = tax_regime == "new"
standard_deduction = min(salary_income, if(is_new, income_tax.new_standard_deduction, income_tax.old_standard_deduction))
taxable_income = round_to(max(salary_income - standard_deduction + other_income - deductions, ₹0), income_tax.income_rounding_step, "nearest")
base_tax = round_paise(if(is_new, slab(income_tax.new_slabs, taxable_income), if(age_band == "80_plus", slab(income_tax.old_slabs_80_plus, taxable_income), if(age_band == "60_to_79", slab(income_tax.old_slabs_60_to_79, taxable_income), slab(income_tax.old_slabs_below_60, taxable_income)))))
rebate_limit = if(is_new, income_tax.new_rebate_income_limit, income_tax.old_rebate_income_limit)
rebate = if(not is_resident, ₹0, if(taxable_income <= rebate_limit, min(base_tax, if(is_new, income_tax.new_rebate_max, income_tax.old_rebate_max)), if(is_new and income_tax.new_rebate_marginal_relief, max(base_tax - (taxable_income - rebate_limit), ₹0), ₹0)))
tax_after_rebate = base_tax - rebate
surcharge_rate = if(is_new, slab(income_tax.new_surcharge_rates, taxable_income), slab(income_tax.old_surcharge_rates, taxable_income))
surcharge_floor = if(is_new, slab(income_tax.new_surcharge_floor, taxable_income), slab(income_tax.old_surcharge_floor, taxable_income))
floor_rate = if(is_new, slab(income_tax.new_surcharge_rates, surcharge_floor), slab(income_tax.old_surcharge_rates, surcharge_floor))
tax_at_floor = round_paise(if(is_new, slab(income_tax.new_slabs, surcharge_floor), if(age_band == "80_plus", slab(income_tax.old_slabs_80_plus, surcharge_floor), if(age_band == "60_to_79", slab(income_tax.old_slabs_60_to_79, surcharge_floor), slab(income_tax.old_slabs_below_60, surcharge_floor)))))
surcharge = round_paise(min(tax_after_rebate * surcharge_rate, max(tax_at_floor + tax_at_floor * floor_rate + (taxable_income - surcharge_floor) - tax_after_rebate, ₹0)))   [only when surcharge_rate > 0]
cess = round_paise((tax_after_rebate + surcharge) * income_tax.cess_rate)
total_tax = round_to(tax_after_rebate + surcharge + cess, income_tax.tax_rounding_step, "nearest")
```

Formula — hra_exemption: IN 2025-04-01 → 2026-03-31; hra_exemption: IN 2026-04-01 → 2027-03-31:

```
is_new = tax_regime == "new"
allowed = rent_paid > ₹0 and (not is_new or income_tax.hra_exempt_new_regime)
city_share = if(lookup(income_tax.hra_city_class, city) == "metro", income_tax.hra_metro_share, income_tax.hra_other_share)
limb_received = hra_received
limb_rent_excess = max(rent_paid - round_paise(basic_salary * income_tax.hra_rent_excess_share), ₹0)
limb_salary_share = round_paise(basic_salary * city_share)
exemption = if(allowed, min(limb_received, limb_rent_excess, limb_salary_share), ₹0)
```

Formula — allowance_exemptions: IN 2025-04-01 → 2026-03-31; allowance_exemptions: IN 2026-04-01 → 2027-03-31:

```
is_new = tax_regime == "new"
allowed = not is_new or income_tax.allowance_exemptions_new_regime
eligible_children = min(children, income_tax.allowance_children_max)
education_exempt = if(allowed, min(education_allowance, round_paise(income_tax.children_education_monthly * eligible_children * months)), ₹0)
hostel_exempt = if(allowed, min(hostel_allowance, round_paise(income_tax.hostel_monthly * eligible_children * months)), ₹0)
total = education_exempt + hostel_exempt
```

Formula — motor_car_perquisite: IN 2025-04-01 → 2026-03-31; motor_car_perquisite: IN 2026-04-01 → 2027-03-31:

```
monthly = lookup(income_tax.car_perquisite_values, cost_bearer, engine_band) + if(with_driver, income_tax.driver_perquisite_value, ₹0)
value = round_paise(monthly * months)
```

Formula — salary_income: IN 2025-04-01 → 2026-03-31; salary_income: IN 2026-04-01 → 2027-03-31:

```
is_new = tax_regime == "new"
gross = gross_salary + perquisites + previous_employer_salary
exemptions = hra_exemption + allowance_exemption
pt_allowed = if(is_new and not income_tax.professional_tax_new_regime, ₹0, professional_tax)
net_salary = max(gross - exemptions - pt_allowed, ₹0)
```

Formula — house_property: IN 2025-04-01 → 2026-03-31; house_property: IN 2026-04-01 → 2027-03-31:

```
is_new = tax_regime == "new"
interest_allowed = if(is_new and not income_tax.self_occupied_interest_new_regime, ₹0, min(self_occupied_interest, income_tax.self_occupied_interest_limit))
before_setoff = let_out_income - interest_allowed
income = if(before_setoff >= ₹0, before_setoff, if(is_new and not income_tax.house_property_loss_setoff_new_regime, ₹0, max(before_setoff, -income_tax.house_property_loss_setoff_limit)))
```

Formula — deductions: IN 2025-04-01 → 2026-03-31; deductions: IN 2026-04-01 → 2027-03-31:

```
is_new = tax_regime == "new"
is_senior = age_band != "below_60"
eligible_investments = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "investments"), ₹0, claim_investments)
eligible_pension_fund = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "pension_fund"), ₹0, claim_pension_fund)
eligible_nps_employee = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "nps_employee"), ₹0, claim_nps_employee)
eligible_nps_additional = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "nps_additional"), ₹0, claim_nps_additional)
eligible_nps_employer = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "nps_employer"), ₹0, claim_nps_employer)
eligible_health_self = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "health_self"), ₹0, claim_health_self)
eligible_health_parents = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "health_parents"), ₹0, claim_health_parents)
eligible_education_loan_interest = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "education_loan_interest"), ₹0, claim_education_loan_interest)
eligible_donations = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "donations"), ₹0, claim_donations)
eligible_deposit_interest = if(is_new and not lookup(income_tax.new_regime_deduction_heads, "deposit_interest"), ₹0, claim_deposit_interest)
combined_allowed = min(eligible_investments + eligible_pension_fund + eligible_nps_employee, income_tax.combined_investment_limit)
allowed_investments = min(eligible_investments, combined_allowed)
allowed_pension_fund = min(eligible_pension_fund, combined_allowed - allowed_investments)
allowed_nps_employee = combined_allowed - allowed_investments - allowed_pension_fund
allowed_nps_additional = min(eligible_nps_additional, income_tax.nps_additional_limit)
nps_employer_limit = round_paise(basic_salary * if(is_new, income_tax.nps_employer_share_new, income_tax.nps_employer_share_old))
allowed_nps_employer = min(eligible_nps_employer, nps_employer_limit)
allowed_health_self = min(eligible_health_self, if(is_senior, income_tax.health_insurance_senior_limit, income_tax.health_insurance_limit))
allowed_health_parents = min(eligible_health_parents, if(parents_senior, income_tax.health_insurance_senior_limit, income_tax.health_insurance_limit))
allowed_education_loan_interest = eligible_education_loan_interest
allowed_donations = eligible_donations
allowed_deposit_interest = min(eligible_deposit_interest, if(is_senior, income_tax.deposit_interest_senior_limit, income_tax.deposit_interest_limit))
total = allowed_investments + allowed_pension_fund + allowed_nps_employee + allowed_nps_additional + allowed_nps_employer + allowed_health_self + allowed_health_parents + allowed_education_loan_interest + allowed_donations + allowed_deposit_interest
```

Formula — tds_period_rounding: IN 2025-04-01 → 2026-03-31; tds_period_rounding: IN 2026-04-01 → 2027-03-31:

```
round_rupee(amount)
```

### `tds_calendar` — Salary TDS calendar

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| law | IN |  | 2025-04-01 → 2026-03-31 | “it_act_1961” | catalogue | assumed from catalogue | Confirm. |
| annual_certificate_form | IN |  | 2025-04-01 → 2026-03-31 | “Form 16” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) | secondary only | Confirm Form 16 is still issued for FY 2025-26 (by 15 June 2026). |
| quarterly_statement_form | IN |  | 2025-04-01 → 2026-03-31 | “Form 24Q” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) | secondary only | Confirm Form 24Q for quarters up to March 2026. |
| declaration_form | IN |  | 2025-04-01 → 2026-03-31 | “Form 12BB” | model_knowledge | assumed from catalogue | Confirm Form 12BB (rule 26C) for claims declared for tax years up to 2025-26. |
| previous_employer_form | IN |  | 2025-04-01 → 2026-03-31 | “Form 12B” | model_knowledge | assumed from catalogue | Confirm Form 12B (rule 26A) for salary from a previous employer up to 2025-26. |
| due | IN |  | 2025-04-01 → 2026-03-31 | deposit: day 7 +1m (Mar: day 30 +1m); quarterly_statement [Jun, Sep, Dec, Mar]: day 31 +1m (Mar: day 31 +2m); annual_certificate [Mar]: day 15 +3m | catalogue, model_knowledge | assumed from catalogue | Confirm deposit by the 7th of the next month (30 April for March), statements by 31 Jul / 31 Oct / 31 Jan / 31 May, certificate by 15 June. |
| law | IN |  | 2026-04-01 → | “it_act_2025” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) | secondary only | Confirm. |
| annual_certificate_form | IN |  | 2026-04-01 → | “Form 130” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html), catalogue | secondary only | Confirm Form 130 (r.215 Income-tax Rules 2026) replaces Form 16 from tax year 2026-27. _Note: COMPLIANCE.md flagged Form 130/138 as “named in one source — verify”._ |
| quarterly_statement_form | IN |  | 2026-04-01 → | “Form 138” | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html), catalogue | secondary only | Confirm Form 138 (r.219) replaces Form 24Q. |
| declaration_form | IN |  | 2026-04-01 → | (empty) | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Name the Income-tax Rules 2026 form for claims under s.392(5)(b) (replacing Form 12BB). _Note: Not located in any source read; left empty rather than guessed._ |
| previous_employer_form | IN |  | 2026-04-01 → | (empty) | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Name the Income-tax Rules 2026 form for particulars under s.392(4)(a)(i) (replacing Form 12B). _Note: Not located in any source read; left empty rather than guessed._ |
| due | IN |  | 2026-04-01 → | deposit: day 7 +1m (Mar: day 30 +1m); quarterly_statement [Jun, Sep, Dec, Mar]: day 31 +1m (Mar: day 31 +2m); annual_certificate [Mar]: day 15 +3m | [it_forms_2025](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) | secondary only | Confirm the 2026 Rules keep the same dates (quarterly dates seen in a secondary table; the 7th-of-month deposit only in a payroll vendor flowchart). |

### `statutory_calendar` — Statutory due dates (PF, ESI, bonus)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| due | IN |  | 2025-04-01 → | pf_payment: day 15 +1m; pf_return: day 15 +1m; esi_payment: day 15 +1m; bonus_payment [Mar]: day 30 +8m | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm PF/ECR and ESI by the 15th of the next month under the SS Code schemes and rules, and bonus by 30 November for a March year end. _Note: KPMG (EPFO FAQ): September 2026 ECR due 15 October 2026. ESI and bonus dates are from the catalogue only._ |

### `wage_payment` — Payment of wages (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| pay_by_day | IN | old_act | 2025-04-01 → | 7 | model_knowledge | assumed from catalogue | Confirm s.5(1): before the 7th day (fewer than 1,000 persons). |
| large_establishment_threshold | IN | old_act | 2025-04-01 → | 1000 | model_knowledge | assumed from catalogue | Confirm 1,000 persons threshold. |
| large_establishment_pay_by_day | IN | old_act | 2025-04-01 → | 10 | model_knowledge | assumed from catalogue | Confirm before the 10th day for 1,000+ persons. |
| final_settlement_working_days | IN | old_act | 2025-04-01 → | 2 | model_knowledge | assumed from catalogue | Confirm s.5(2): on termination by the employer, before the end of the second working day. |
| final_settlement_on_resignation | IN | old_act | 2025-04-01 → | no | model_knowledge | assumed from catalogue | Confirm the PW Act deadline did not cover resignation (state S&E Acts may set one — not modelled). |
| deduction_cap_share | IN | old_act | 2025-04-01 → | 50% | catalogue | assumed from catalogue | Confirm total deductions ≤ 50% of wages (s.7(3)). |
| deduction_cap_share_with_cooperative | IN | old_act | 2025-04-01 → | 75% | model_knowledge | assumed from catalogue | Confirm 75% where deductions include co-operative society payments. |
| coverage_wage_ceiling | IN | old_act | 2025-04-01 → | ₹24,000 | model_knowledge | assumed from catalogue | Confirm the PW Act applied to wages up to ₹24,000 a month (2017 notification). |
| max_deductions | IN | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: wages × cap share, rounded down to the rupee (rounding is a WP-31 choice). |
| pay_by_day | IN | new_code | 2025-11-21 → | 7 | catalogue, [ff_two_days](https://www.livelaw.in/articles/two-working-days-code-wages-employee-final-settlement-552780) | assumed from catalogue | Confirm s.17(1)(iii): monthly wages before the 7th day of the next month. |
| large_establishment_threshold | IN | new_code | 2025-11-21 → | 0 | catalogue | assumed from catalogue | Confirm the Code has no larger-establishment exception. |
| large_establishment_pay_by_day | IN | new_code | 2025-11-21 → | 7 | catalogue | assumed from catalogue | Unused (no exception). |
| final_settlement_working_days | IN | new_code | 2025-11-21 → | 2 | [ff_two_days](https://www.livelaw.in/articles/two-working-days-code-wages-employee-final-settlement-552780), catalogue | secondary only | Confirm s.17(2): within two working days of removal, dismissal, retrenchment, resignation or closure. |
| final_settlement_on_resignation | IN | new_code | 2025-11-21 → | yes | [ff_two_days](https://www.livelaw.in/articles/two-working-days-code-wages-employee-final-settlement-552780) | secondary only | Confirm resignation is covered and whether state rules can extend the period (one report says so). |
| deduction_cap_share | IN | new_code | 2025-11-21 → | 50% | catalogue | assumed from catalogue | Confirm s.18(2): deductions ≤ 50% of wages. |
| deduction_cap_share_with_cooperative | IN | new_code | 2025-11-21 → | 50% | catalogue | assumed from catalogue | Confirm the Code has no higher co-operative cap. |
| coverage_wage_ceiling | IN | new_code | 2025-11-21 → | ₹0 | catalogue | assumed from catalogue | Confirm wage payment provisions cover all employees (no wage ceiling). |
| max_deductions | IN | new_code | 2025-11-21 → | formula (see below) | catalogue | assumed from catalogue | Formula only: wages × cap share, rounded down to the rupee (rounding is a WP-31 choice). |

Formula — max_deductions: IN old_act 2025-04-01 →; max_deductions: IN new_code 2025-11-21 →:

```
round_down_rupee(wages * if(includes_cooperative, wage_payment.deduction_cap_share_with_cooperative, wage_payment.deduction_cap_share))
```

Regime selector `wage_payment:regime`:

| Scope | Effective | Regime | Confidence | Reviewer must confirm |
|---|---|---|---|---|
| IN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/MH | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/GJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/RJ | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/KA | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/TN | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-04-01 → 2025-11-20 | old_act | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |
| IN/DL | 2025-11-21 → | new_code | secondary only | Confirm the Code provision behind this pack was in force from 21 Nov 2025 for this scope (commencement notifications S.O. 5319(E)–5322(E)). |

### `separation_tax` — Income tax on payments at separation

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| gratuity_section | IN |  | 2025-04-01 → 2026-03-31 | “10(10)(iii)” | catalogue | assumed from catalogue | Confirm the section reference. |
| gratuity_exempt_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹20,00,000 | catalogue | assumed from catalogue | Confirm ₹20 lakh (Notification 8 Mar 2019 under s.10(10)(iii)) and its carry-over to the 2025 Act; the limit is per working life, so gratuity exempted earlier (another employer) reduces it. _Note: Earlier exemptions with other employers are not recorded: the whole limit is applied._ |
| leave_encashment_section | IN |  | 2025-04-01 → 2026-03-31 | “10(10AA)(ii)” | catalogue | assumed from catalogue | Confirm the section reference. |
| leave_encashment_exempt_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹25,00,000 | catalogue | assumed from catalogue | Confirm ₹25 lakh (Notification 31/2023, from 1 Apr 2023) and its carry-over to the 2025 Act; a per-life limit. |
| leave_encashment_salary_months | IN |  | 2025-04-01 → 2026-03-31 | 10 | catalogue | assumed from catalogue | Confirm ten months’ average salary. |
| leave_days_per_year | IN |  | 2025-04-01 → 2026-03-31 | 30 | catalogue | assumed from catalogue | Confirm 30 days per completed year, and whether leave taken during service must be subtracted. |
| heirs_payments_exempt | IN |  | 2025-04-01 → 2026-03-31 | yes | catalogue | assumed from catalogue | Confirm that gratuity, leave encashment and other dues paid to legal heirs after a death are not salary of the deceased, so no TDS is deducted from them. |
| gratuity_exemption | IN |  | 2025-04-01 → 2026-03-31 | components: exempt (see below) | catalogue | assumed from catalogue | Confirm: exempt = least of gratuity received, 15 days’ wages per completed year (the statutory amount) and the limit. |
| leave_encashment_exemption | IN |  | 2025-04-01 → 2026-03-31 | components: salary_cap, days_counted, cash_value, exempt (see below) | catalogue | assumed from catalogue | Confirm the four-way test; the cash value here uses the days encashed (capped at 30 per completed year) and a 30-day month, and the average salary is the last full month’s basic + DA. _Note: Average salary is defined over the ten months before retirement; the settlement passes the last month._ |
| gratuity_section | IN |  | 2026-04-01 → | (empty) | catalogue | assumed from catalogue | Enter the 2025-Act reference for exempt gratuity (not found in the WP-37 session). |
| gratuity_exempt_limit | IN |  | 2026-04-01 → | ₹20,00,000 | catalogue | assumed from catalogue | Confirm ₹20 lakh (Notification 8 Mar 2019 under s.10(10)(iii)) and its carry-over to the 2025 Act; the limit is per working life, so gratuity exempted earlier (another employer) reduces it. _Note: Earlier exemptions with other employers are not recorded: the whole limit is applied._ |
| leave_encashment_section | IN |  | 2026-04-01 → | (empty) | catalogue | assumed from catalogue | Enter the 2025-Act reference for exempt leave encashment (not found in the WP-37 session). |
| leave_encashment_exempt_limit | IN |  | 2026-04-01 → | ₹25,00,000 | catalogue | assumed from catalogue | Confirm ₹25 lakh (Notification 31/2023, from 1 Apr 2023) and its carry-over to the 2025 Act; a per-life limit. |
| leave_encashment_salary_months | IN |  | 2026-04-01 → | 10 | catalogue | assumed from catalogue | Confirm ten months’ average salary. |
| leave_days_per_year | IN |  | 2026-04-01 → | 30 | catalogue | assumed from catalogue | Confirm 30 days per completed year, and whether leave taken during service must be subtracted. |
| heirs_payments_exempt | IN |  | 2026-04-01 → | yes | catalogue | assumed from catalogue | Confirm that gratuity, leave encashment and other dues paid to legal heirs after a death are not salary of the deceased, so no TDS is deducted from them. |
| gratuity_exemption | IN |  | 2026-04-01 → | components: exempt (see below) | catalogue | assumed from catalogue | Confirm: exempt = least of gratuity received, 15 days’ wages per completed year (the statutory amount) and the limit. |
| leave_encashment_exemption | IN |  | 2026-04-01 → | components: salary_cap, days_counted, cash_value, exempt (see below) | catalogue | assumed from catalogue | Confirm the four-way test; the cash value here uses the days encashed (capped at 30 per completed year) and a 30-day month, and the average salary is the last full month’s basic + DA. _Note: Average salary is defined over the ten months before retirement; the settlement passes the last month._ |

Formula — gratuity_exemption: IN 2025-04-01 → 2026-03-31; gratuity_exemption: IN 2026-04-01 →:

```
exempt = min(gratuity_paid, statutory_gratuity, separation_tax.gratuity_exempt_limit)
```

Formula — leave_encashment_exemption: IN 2025-04-01 → 2026-03-31; leave_encashment_exemption: IN 2026-04-01 →:

```
salary_cap = round_paise(average_monthly_salary * separation_tax.leave_encashment_salary_months)
days_counted = min(days_encashed, completed_years * separation_tax.leave_days_per_year)
cash_value = round_paise(average_monthly_salary * days_counted / 30)
exempt = max(min(encashment_paid, separation_tax.leave_encashment_exempt_limit, salary_cap, cash_value), ₹0)
```

### `after_exit_payments` — Payments made after leaving

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| pf_applies | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Decide whether PF contributions are due on an amount paid after the member left (for the months it relates to, as arrears usually are), and on which wages: under the Code a statutory bonus paid on its own exceeds the 50 % exclusion cap, so the add-back would make half of it PF wages. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| esi_applies | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Decide whether ESI contributions are due on an amount paid after the employee left, and for which contribution period. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| professional_tax_applies | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Decide, per state, whether professional tax is deducted from an amount paid to a former employee in a month they were not employed. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| lwf_applies | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Decide, per state, whether the labour welfare fund is deducted from an amount paid to a former employee (states deduct from employees on the register on the deduction date). _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| missing_pan_section | IN |  | 2025-04-01 → 2026-03-31 | “206AA” | model_knowledge | assumed from catalogue | Confirm the section reference. |
| missing_pan_rate | IN |  | 2025-04-01 → 2026-03-31 | 20% | model_knowledge | assumed from catalogue | Confirm the lowest rate when the payee has no PAN (20 % under s.206AA of the 1961 Act) and its 2025-Act counterpart. |
| missing_pan_tds | IN |  | 2025-04-01 → 2026-03-31 | formula (see below) | model_knowledge | assumed from catalogue | Confirm: with no PAN, tax is deducted at the higher of the worked-out tax and the rate on the taxable payment, but nothing when the year’s income is below the taxable limit (no tax for the year); rounded to the rupee. ASSUMPTION to decide: the rate applies even when the year’s tax was already deducted in full, so it can take more than the tax due, and payroll has no refund path for the excess. _Note: For salary the instruction speaks of the average rate of tax for the year or 20 %, whichever is higher; on a single payment after exit the worked-out tax is that payment’s tax. No source was reached in the WP-39 session._ |
| pf_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide whether PF contributions are due on an amount paid after the member left (for the months it relates to, as arrears usually are), and on which wages: under the Code a statutory bonus paid on its own exceeds the 50 % exclusion cap, so the add-back would make half of it PF wages. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| esi_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide whether ESI contributions are due on an amount paid after the employee left, and for which contribution period. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| professional_tax_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide, per state, whether professional tax is deducted from an amount paid to a former employee in a month they were not employed. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| lwf_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide, per state, whether the labour welfare fund is deducted from an amount paid to a former employee (states deduct from employees on the register on the deduction date). _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| missing_pan_section | IN |  | 2026-04-01 → | (empty) | model_knowledge | assumed from catalogue | Enter the 2025-Act reference for deducting tax from a payee with no PAN (not found in the WP-39 session). |
| missing_pan_rate | IN |  | 2026-04-01 → | 20% | model_knowledge | assumed from catalogue | Confirm the lowest rate when the payee has no PAN (20 % under s.206AA of the 1961 Act) and its 2025-Act counterpart. |
| missing_pan_tds | IN |  | 2026-04-01 → | formula (see below) | model_knowledge | assumed from catalogue | Confirm: with no PAN, tax is deducted at the higher of the worked-out tax and the rate on the taxable payment, but nothing when the year’s income is below the taxable limit (no tax for the year); rounded to the rupee. ASSUMPTION to decide: the rate applies even when the year’s tax was already deducted in full, so it can take more than the tax due, and payroll has no refund path for the excess. _Note: For salary the instruction speaks of the average rate of tax for the year or 20 %, whichever is higher; on a single payment after exit the worked-out tax is that payment’s tax. No source was reached in the WP-39 session._ |

Formula — missing_pan_tds: IN 2025-04-01 → 2026-03-31; missing_pan_tds: IN 2026-04-01 →:

```
if(annual_tax <= ₹0, computed_tds, max(computed_tds, round_rupee(taxable_payment * after_exit_payments.missing_pan_rate)))
```

## Sources

| Id | Document | Kind | Accessed |
|---|---|---|---|
| bonus_notifications | [SCC Online: Centre notifies bonus eligibility (₹21,000) and calculation (₹7,000 or minimum wage) under Code on Wages s.26, 25 Aug 2026, retrospective from 21 Nov 2025](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) | secondary | 2026-11-19 |
| catalogue | docs/COMPLIANCE.md rule catalogue (unverified seed hints, Nov 2026) | catalogue |  |
| codes_commencement | [LiveLaw: Centre brings four Labour Codes into operation w.e.f. 21 Nov 2025 (S.O. 5319(E)–5322(E))](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | secondary | 2026-11-19 |
| esi_rule_19 | [TaxClue: Rule 19 SS (Central) Rules 2026 — ESI 3.25% employer, 0.75% employee, each rounded to the next higher rupee; employer-share relief for disabled employees up to 3 years](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | secondary | 2026-11-19 |
| esi_status | [Lakshmikumaran & Sridharan (via Legal500): Status of ESI compliance under the SS Code — r.19 SS (Central) Rules 2026, ₹21,000 ceiling per MoLE FAQ 16 Mar 2026, ESI rules saved to 20 Nov 2026](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review) | secondary | 2026-11-19 |
| ff_two_days | [LiveLaw: Two working days — Code on Wages s.17(2) and final settlement](https://www.livelaw.in/articles/two-working-days-code-wages-employee-final-settlement-552780) | secondary | 2026-11-19 |
| gratuity_ceiling | [HelloBanker: MoLE letter of 3 Aug 2026 — gratuity ceiling remains ₹20 lakh under the SS Code](https://hellobanker.in/?p=87268) | secondary | 2026-11-19 |
| it_act_2025_pdf | [Income-tax Act, 2025 as amended by Finance Act 2026 (incometaxindia.gov.in PDF; returned 403 — only a search excerpt was read)](https://www.incometaxindia.gov.in/documents/d/guest/income_tax_act_2025_as_amended_by_fa_act_2026-pdf) | primary | 2026-11-19 |
| it_bill_2025_passed | [The Income-tax Bill, 2025 (Bill No. 104-C of 2025) as passed by Lok Sabha, 11 Aug 2025 (PRS copy; the Bill text, not the enacted Act as amended by the Finance Act 2026) — ss.17, 19, 22, 109, 123, 124, 126, 153, 156, 157, 202, 392, Schedule III](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | primary | 2026-11-19 |
| it_circular_04_2023 | [Taxmann: CBDT Circular No. 04/2023 (5 Apr 2023) — employer seeks each employee’s intended regime for TDS each year; without intimation, TDS under the default (new) regime](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) | secondary | 2026-11-19 |
| it_forms_2025 | [Zoho Payroll Academy: New Income Tax Act — s.392 salary TDS, Form 130 (Rule 215), Form 138 (Rule 219), quarterly due dates](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) | secondary | 2026-11-19 |
| it_portal_ay2627 | [Income Tax Department e-filing portal: Salaried individuals for AY 2026-27 (slabs, 87A rebate, surcharge, cess)](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | primary | 2026-11-19 |
| it_rules_2026_kpmg | [KPMG GMS Flash Alert 2026-081: Income-tax Rules 2026 notified 20 Mar 2026 — HRA 50% cities, children education / hostel allowance, motor car perquisite (old and new values)](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary | 2026-11-19 |
| it_section_map | [TaxGuru: Income-tax Act 2025 vs 1961 section mapping cheat sheet (secondary concordance)](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary | 2026-11-19 |
| it_taxaj_2627 | [TAXAJ: Income tax slab rates tax year 2026-27 under the Income-tax Act 2025 (Aug 2026)](https://www.taxaj.com/learn/new-incometax-slab-rates/) | secondary | 2026-11-19 |
| lwf_mh | [CalcGuru: Labour Welfare Fund Maharashtra — s.6BB as substituted by Maharashtra Act 25 of 2024 (₹25 / ₹75 per half-year)](https://calcguru.in/?p=8383) | secondary | 2026-11-19 |
| lwf_states | [CalcGuru: Labour Welfare Fund India 2026 — every state rate](https://calcguru.in/?p=8381) | secondary | 2026-11-19 |
| model_knowledge | General knowledge of the Act text; no source reached in the WP-31 session | catalogue |  |
| mw_dl_2023 | [Govt of NCT of Delhi, Office of the Labour Commissioner, Order F.No.(142)/02/MW/VIII/Part file/429-443 dated 20 Apr 2023 (DA w.e.f. 1 Apr 2023)](https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf) | primary | 2026-11-19 |
| nfh_ka | [greytHR wiki: Karnataka Industrial Establishments (National and Festival Holidays) Act 1963 — 10 holidays (amended s.3); s.5(2) twice wages or wages plus substituted holiday](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) | secondary | 2026-11-19 |
| pf_faq_kpmg | [KPMG Tax Flash (26 Sep 2026) summarising EPFO FAQs on the ₹25,000 wage ceiling (12% / 8.33% EPS / 3.67% EPF; Sept 2026 apportioned)](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf) | secondary | 2026-11-19 |
| pf_foxmandal | [Fox Mandal: EPFO wage ceiling raised — S.O. 5109(E) supersedes S.O. 2702(E)](https://foxmandal.in/news/epfo-wage-ceiling-raised-what-employers-need-to-do-now/) | secondary | 2026-11-19 |
| pf_so_2702 | [SCC Online: S.O. 2702(E) of 29 May 2026 notifies ₹15,000 wage ceiling under SS Code s.2(89)](https://www.scconline.com/blog/post/2026/06/01/15000-wage-ceiling-epf-coverage-membership-contributions/) | secondary | 2026-11-19 |
| pf_so_5109 | [Gazette of India S.O. 5109(E), 17 Sep 2026: wage ceiling ₹25,000 for Chapter III of the SS Code (copy of the Gazette page hosted by Fox Mandal)](https://foxmandal.in/wp-content/uploads/2026/09/epfo-gazette.pdf) | primary | 2026-11-19 |
| policy | Company policy default proposed by WP-31 (no statute sets this value) | catalogue |  |
| pt_gj | [ClearTax: Professional tax Gujarat (nil up to ₹12,000; ₹200 above)](https://cleartax.in/s/professional-tax-gujarat) | secondary | 2026-11-19 |
| pt_ka | [Lexplosion: Karnataka notifies revised PT under the KTPTCE (Amendment) Act 2025 — ₹200/month, ₹300 in February, ≥ ₹25,000, w.e.f. 1 Apr 2025](https://lexplosion.in/karnataka-govt-notifies-revised-professional-tax-rate-under-karnataka-tax-on-profession-trades-callings-and-employments-amendment-act-2025/) | secondary | 2026-11-19 |
| pt_mh | [greytHR support: revised professional tax rates in Maharashtra (men ₹7,500 / ₹10,000 bands; women exempt to ₹25,000; Feb ₹300)](https://greythr.freshdesk.com/support/solutions/articles/1060000050524-what-are-the-revised-rates-of-professional-tax-in-maharashtra-) | secondary | 2026-11-19 |
| pt_tn | [DT Next: Chennai Corporation resolution to raise half-yearly professional tax by 35% for ₹21,001–₹60,000 (2024)](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | secondary | 2026-11-19 |
