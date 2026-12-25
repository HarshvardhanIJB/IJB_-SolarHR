# Statutory rule packs — sign-off list

Generated from `packages/rules/src/packs` by `signoff.test.ts` (do not edit by hand: change the data, then run `pnpm exec vitest run packages/rules -u`). Research as of 2026-12-25.

**Nothing below is verified.** Every version is seeded with `verified: false`. Work pack by pack: confirm or correct each value against the source, then mark the version verified in the rules screen (maker-checker). Payroll for a state cannot be locked while any pack it uses is unverified.

Totals: 17 packs, 122 versions (incl. regime selectors), 586 seeded values — 297 primary confirmed, 97 secondary only, 192 assumed from catalogue / general knowledge.

Confidence: **primary confirmed** = read in a gazette, Act or government page; **secondary only** = law-firm, news or payroll-vendor summary; **assumed** = catalogue hint, policy proposal or general knowledge with no source read.

## Open questions for the consultant

1. Which states and local bodies do the company’s offices and sites fall under? Only MH, GJ, RJ, KA, TN and DL are seeded; Tamil Nadu professional tax is seeded with Greater Chennai Corporation rates.
2. For office staff, does each state’s Shops and Establishments Act or the OSH Code (with state rules) govern working hours, overtime and leave, and from when? All six states are seeded as old Act (state S&E values are assumed, not checked).
3. Code wage definition (from 21 Nov 2025): employer PF contributions and statutory bonus are among exclusions (a)–(i) in the half test (Code on Wages s.2(y), SS Code s.2(88)), and ESI is tested on wages so defined, not on gross pay. Confirm the rounding of the add-back and the treatment of pay in kind.
4. PF: for 1 Apr 2025 – 20 Nov 2025, were universally paid allowances PF wages (Vivekananda Vidyamandir, 2019)? Which employees above ₹25,000 contribute on full wages rather than the ceiling? Who became an EPS member on 17 Sep 2026?
5. ESI: from 21 Nov 2026 is a covered employee still covered to the end of the contribution period? The proviso to r.50 was superseded by S.O. 6339(E) and no replacement was seen. Before 8 May 2026 the pack gives no employer waiver for employees with disability, while r.51A gave one for up to three years.
6. Bonus under the Code: has the appropriate (state) government for each office notified the ₹21,000 / ₹7,000 ceilings? Which minimum wage applies in the calculation ceiling?
7. Gratuity for fixed-term staff under the Code: s.53(2) says pro rata, Central Rules r.33 rounds a part year over six months up. Which applies? A deceased employee is also paid pro rata, which the formula does not do.
8. Working hours and leave: the Shops and Establishments Acts differ from the seeded values in several states (listed below). Which State’s Act governs each office, and are the texts read the current ones?
9. Income tax 2026-27: confirm the Income-tax Act 2025 rates, the rebate section (156 or 202), the standard-deduction provision, Form 130 / Form 138 and the TDS due dates in the Income-tax Rules 2026.
10. Minimum wages: provide the current orders (zone × skill, with VDA) for every state with staff; none could be read, so minimum_wage blocks payroll everywhere.
11. LWF: confirm Delhi applies to salaried staff at all, Tamil Nadu amounts and due date, Karnataka’s change date from ₹20/₹40 to ₹50/₹100, and which managerial/supervisory staff each state excludes.
12. PF in September 2026: EPFO requires 1–16 and 17–30 September computed separately. Is the monthly ceiling (₹15,000 / ₹25,000) applied to each part as is, or pro rata by days like the wages? The data gives both segments; the method is WP-32’s and needs your answer.
13. Rounding: confirm nearest-rupee PF, next-rupee ESI, nearest-rupee gratuity and bonus, paisa rounding of the Code add-back, and rounding down of the deduction cap.
14. Final settlement (WP-37): gratuity counts completed months only, so 6 months and some days is not "more than six months". Should days count? Is the 4 years 240 days reading of continuous service to be applied?
15. Wage categories (WP-37): gratuity and other payments on leaving are put in the new `terminal_benefits` category (Code s.2(y)(j)/(k): counted in no wage base and no remuneration total, outside the 50% proviso) — confirm. Leave encashment on separation and notice pay are not covered by that: the demo policy counts both as wages (`other_allowances`) until you rule; confirm their category. Professional tax is levied by the engine on the month’s gross, which includes these payments: confirm whether they count for PT.
16. Final settlement (WP-37): does the deduction cap (50% of wages) apply to recovering a notice shortfall from final dues? Today the payroll engine caps it and the rest is shown as recoverable from the person.
17. Final settlement (WP-37): leave encashment exemption — the settlement uses the last full month’s basic + DA as the ten-month average salary and the days encashed (30 per completed year) as the leave earned; confirm or supply the leave taken over the whole service.
18. Final settlement (WP-37): the deadline (2 working days of leaving under the Code) counts working days by the holiday calendar and the weekly off of the person’s location; confirm which calendar applies and whether state rules extend it.
19. Statutory bonus (WP-37): days worked are taken as the paid days of each month (leave with wages counted); confirm, and confirm that a month above the eligibility wage earns no statutory bonus even if other months qualify.
20. Salary TDS regime (WP-35): may an employee change the regime intimated for TDS during the year, and up to which month? Seeded `regime_change_until_month` = 0 (no change) for both years; Circular 04/2023 (1961 Act) as read does not say, and no 2025-Act instruction was located.
21. Salary TDS under the 2025 Act (WP-35): name the Income-tax Rules 2026 forms replacing Form 12BB (claims, s.392(5)(b)) and Form 12B (previous employer, s.392(4)(a)(i)) — seeded blank; confirm the rule prescribing HRA limits and the 50 % city list (secondary sources: rule 279; Ahmedabad, Bengaluru, Hyderabad and Pune added from 1 Apr 2026) and the children education / hostel amounts (₹3,000 / ₹9,000).
22. Salary for HRA and the employer-NPS limit (WP-35): seeded as basic + DA wage categories. Does the company’s DA form part of retirement benefits, and is any turnover-based commission paid (both change “salary”)?
23. Motor car perquisite for FY 2025-26 (WP-35): KPMG gives ₹1,800 / ₹2,400 (+ ₹900 driver) as the pre-2026 values; some secondary sources state ₹5,000 / ₹7,000 earlier. Which applied up to 31 Mar 2026?
24. TDS rounding per pay period (WP-35): seeded nearest rupee; the 2025 Bill’s rounding section (s.516) speaks of any amount payable rounded to ₹10. Confirm the rule for each TDS deduction under both Acts.
25. Payments after leaving (WP-39, pack `after_exit_payments`): an amount paid through payroll after the person left (a statutory bonus or ex-gratia today; arrears, incentives or refunds later). Demo: PF, ESI, professional tax and LWF are NOT worked out on it (`pf_applies`, `esi_applies`, `professional_tax_applies`, `lwf_applies` = false). Decide each; if PF or ESI apply, say for which wage month or contribution period, and whether the Code’s 50 % add-back is tested on the payment alone (a statutory bonus paid on its own would then be half PF wages).
26. Tax on a payment after leaving (WP-39): the payroll works out the tax for the tax year of payment as if the person left in that month (no months left to spread over), on what this employer (the paying legal entity) paid and deducted that year, decided for the build because each employer deducts on what it paid (another entity’s pay of the year is not counted here, while regular monthly runs still count every entity’s, which is also to confirm), in the last regime on record (else the default regime). With no PAN on record the demo rule deducts the higher of that tax and 20 % of the taxable payment (s.206AA; the 2025-Act reference is blank), but nothing when the year’s income stays below the taxable limit. Confirm, and confirm the quarterly statement and the annual certificate report such a payment under the same section as salary.
27. Dues of an employee who has died (WP-39): the build never pays them through payroll after exit (to the person’s own account under their PAN); a statutory bonus or other amount due goes to the nominee or legal heirs outside payroll. Confirm, and say how its tax is deducted and reported when it is paid to a nominee or heirs.
28. Deduction sections under the 2025 Act (WP-35): sources disagree whether pension-fund (80CCC) and own NPS (80CCD(1)) contributions sit in s.123 (Schedule XV) or s.124; donations are taken at the qualifying amount declared (fund-wise limits and the 10 % cap not modelled) — acceptable for TDS?

## Payroll blockers by state (as of 2026-12-25)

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

## Where the primary text differs from the seeded value — 33

No value was changed. A change is a new effective-dated version, which changes pay: the CA decides.

- `esi.disability_employer_waiver` (IN 2025-04-01 → 2026-05-07) — seeded no waiver, 0 months. r.51A: the employer share is not payable for up to 3 years for an employee with disability (reimbursed by the Central Government).
- `esi.disability_employer_waiver_months` (IN 2025-04-01 → 2026-05-07) — seeded no waiver, 0 months. r.51A: the employer share is not payable for up to 3 years for an employee with disability (reimbursed by the Central Government).
- `professional_tax.due` (IN/TN 2025-04-01 →) — deducted from the August and January pay (remitted by 30 September for August), not September and March.
- `working_hours.overtime_limit_hours` (IN new_code 2025-11-21 →) — seeded no limit; the Central Rules allow at most 144 overtime hours a quarter.
- `working_hours.overtime_limit_period` (IN new_code 2025-11-21 →) — seeded no limit; the Central Rules allow at most 144 overtime hours a quarter.
- `working_hours.daily_hours` (IN/MH old_act 2025-04-01 →) — Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established.
- `working_hours.spread_over_hours` (IN/MH old_act 2025-04-01 →) — Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established.
- `working_hours.overtime_limit_hours` (IN/MH old_act 2025-04-01 →) — Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established.
- `working_hours.daily_hours` (IN/GJ old_act 2025-04-01 →) — 10 hours a day from 16 Dec 2025 (Gujarat Act 1 of 2026).
- `working_hours.spread_over_hours` (IN/GJ old_act 2025-04-01 →) — the spread-over is 10.5 hours.
- `working_hours.overtime_limit_hours` (IN/GJ old_act 2025-04-01 →) — 144 overtime hours a quarter from 16 Dec 2025 (Gujarat Act 1 of 2026).
- `working_hours.overtime_limit_hours` (IN/KA old_act 2025-04-01 →) — seeded no limit; at most 50 overtime hours in three months.
- `working_hours.overtime_limit_period` (IN/KA old_act 2025-04-01 →) — seeded no limit; at most 50 overtime hours in three months.
- `working_hours.spread_over_hours` (IN/TN old_act 2025-04-01 →) — the spread-over is 12 hours.
- `working_hours.overtime_limit_hours` (IN/DL old_act 2025-04-01 →) — seeded no limit; at most 150 overtime hours a year.
- `working_hours.overtime_limit_period` (IN/DL old_act 2025-04-01 →) — seeded no limit; at most 150 overtime hours a year.
- `working_hours.overtime_multiplier` (IN/RJ old_act 2025-04-01 →) — overtime is paid at one and a half times the ordinary rate, not twice.
- `working_hours.overtime_limit_hours` (IN/RJ old_act 2025-04-01 →) — seeded no limit; at most 50 overtime hours in a quarter.
- `working_hours.overtime_limit_period` (IN/RJ old_act 2025-04-01 →) — seeded no limit; at most 50 overtime hours in a quarter.
- `leave_statutory.annual_earned_leave` (IN new_code 2025-11-21 →) — someone who joins after 1 January qualifies after working a quarter of the rest of the year; the formula needs the full number of days.
- `leave_statutory.sick_leave_days` (IN/GJ old_act 2025-04-01 →) — 7 days of leave on medical grounds a year.
- `leave_statutory.eligibility_days_worked` (IN/KA old_act 2025-04-01 →) — no number of days has to be worked before leave is earned.
- `leave_statutory.carry_forward_cap` (IN/KA old_act 2025-04-01 →) — 45 days may be carried forward.
- `leave_statutory.carry_forward_cap` (IN/TN old_act 2025-04-01 →) — leave accumulates up to 45 days.
- `leave_statutory.sick_leave_days` (IN/TN old_act 2025-04-01 →) — 12 days of sick leave a year, beside 12 days of casual leave.
- `leave_statutory.work_days_per_leave_day` (IN/RJ old_act 2025-04-01 →) — an adult earns one day for every 12 days worked, not 20.
- `gratuity.amount` (IN new_code 2025-11-21 →) — the formula rounds the years of a deceased employee; the Code pays a deceased employee pro rata.
- `income_tax.deductions` (IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31) — the formula has no 10 %-of-salary limit on the employee's own NPS contribution (s.80CCD(1) of 1961; Schedule XV para 1(y) of 2025).
- `tds_calendar.declaration_form` (IN 2026-04-01 →) — seeded blank; the Rules name Form No. 124.
- `tds_calendar.previous_employer_form` (IN 2026-04-01 →) — seeded blank; the Rules name Form No. 122.
- `separation_tax.gratuity_section` (IN 2026-04-01 →) — seeded blank; the exemption is s.19(1) Table Sl. No. 5 and 6.
- `separation_tax.leave_encashment_section` (IN 2026-04-01 →) — seeded blank; the exemption is s.19(1) Table Sl. No. 14.
- `after_exit_payments.missing_pan_section` (IN 2026-04-01 →) — seeded blank; it is s.397(2).

## Low-confidence values (assumed) — 192

- `wages_definition.exclusion_cap_share` — IN old_act 2025-04-01 →
- `wages_definition.pf_includes_other_allowances` — IN old_act 2025-04-01 →
- `wages_definition.bases` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `pf.admin_minimum` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `pf.eps_age_limit` — IN 2025-04-01 → 2026-05-28
- `pf.contribution` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `pf.admin_charges` — IN 2025-04-01 → 2026-05-28; IN 2026-05-29 → 2026-09-16; IN 2026-09-17 →
- `esi.contribution` — IN 2025-04-01 → 2026-05-07; IN 2026-05-08 →
- `esi.disability_employer_waiver` — IN 2025-04-01 → 2026-05-07
- `esi.disability_employer_waiver_months` — IN 2025-04-01 → 2026-05-07
- `professional_tax.amount` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/GJ 2025-04-01 →; IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.exemptions` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.due` — IN/MH 2025-04-01 →; IN/KA 2024-04-01 → 2025-03-31; IN/KA 2025-04-01 →; IN/GJ 2025-04-01 →; IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.levied` — IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.basis_period` — IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.slabs_general` — IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `professional_tax.slabs_women` — IN/RJ 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.contribution` — IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →; IN/RJ 2025-04-01 →
- `lwf.coverage` — IN/GJ 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `lwf.employee_amount` — IN/TN 2025-04-01 →
- `lwf.employer_amount` — IN/TN 2025-04-01 →
- `lwf.due` — IN/TN 2025-04-01 →
- `minimum_wage.meets_minimum` — IN/DL 2023-04-01 → 2023-09-30
- `working_hours.spread_over_hours` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →
- `working_hours.overtime_limit_hours` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_limit_period` — IN new_code 2025-11-21 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_pay` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.daily_hours` — IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →
- `working_hours.overtime_day_divisor` — IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `working_hours.overtime_multiplier` — IN/RJ old_act 2025-04-01 →
- `leave_statutory.casual_leave_days` — IN new_code 2025-11-21 →; IN/KA old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.sick_leave_days` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.annual_earned_leave` — IN new_code 2025-11-21 →; IN/MH old_act 2025-04-01 →; IN/GJ old_act 2025-04-01 →; IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →; IN/DL old_act 2025-04-01 →; IN/RJ old_act 2025-04-01 →
- `leave_statutory.eligibility_days_worked` — IN/KA old_act 2025-04-01 →
- `leave_statutory.carry_forward_cap` — IN/KA old_act 2025-04-01 →; IN/TN old_act 2025-04-01 →
- `leave_statutory.work_days_per_leave_day` — IN/RJ old_act 2025-04-01 →
- `holiday_work.min_paid_holidays` — IN 2025-04-01 →
- `holiday_work.holiday_wage_multiplier` — IN 2025-04-01 →
- `holiday_work.substitute_holiday_allowed` — IN 2025-04-01 →
- `holiday_work.comp_off_validity_days` — IN 2025-04-01 →; IN/KA 2025-04-01 →
- `holiday_work.extra_pay` — IN 2025-04-01 →; IN/KA 2025-04-01 →
- `bonus.monthly_bonus_wage` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `bonus.annual_bonus` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.amount` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `gratuity.fixed_term_pro_rata` — IN old_act 2025-04-01 →
- `income_tax.computation` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.regime_change_until_month` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.allowance_exemption_section` — IN 2025-04-01 → 2026-03-31
- `income_tax.hra_rent_excess_share` — IN 2025-04-01 → 2026-03-31
- `income_tax.hra_metro_share` — IN 2025-04-01 → 2026-03-31
- `income_tax.hra_other_share` — IN 2025-04-01 → 2026-03-31
- `income_tax.allowance_children_max` — IN 2025-04-01 → 2026-03-31
- `income_tax.allowance_exemptions_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.house_property_loss_setoff_new_regime` — IN 2025-04-01 → 2026-03-31
- `income_tax.salary_categories` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.hra_exemption` — IN 2025-04-01 → 2026-03-31
- `income_tax.allowance_exemptions` — IN 2025-04-01 → 2026-03-31
- `income_tax.motor_car_perquisite` — IN 2025-04-01 → 2026-03-31
- `income_tax.salary_income` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.house_property` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.deductions` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `income_tax.tds_period_rounding` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 → 2027-03-31
- `tds_calendar.law` — IN 2025-04-01 → 2026-03-31
- `tds_calendar.declaration_form` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `tds_calendar.previous_employer_form` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `tds_calendar.due` — IN 2025-04-01 → 2026-03-31
- `wage_payment.max_deductions` — IN old_act 2025-04-01 →; IN new_code 2025-11-21 →
- `separation_tax.gratuity_exempt_limit` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_encashment_exempt_limit` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.heirs_payments_exempt` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.gratuity_exemption` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.leave_encashment_exemption` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `separation_tax.gratuity_section` — IN 2026-04-01 →
- `separation_tax.leave_encashment_section` — IN 2026-04-01 →
- `after_exit_payments.pf_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.esi_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.professional_tax_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.lwf_applies` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.missing_pan_tds` — IN 2025-04-01 → 2026-03-31; IN 2026-04-01 →
- `after_exit_payments.missing_pan_section` — IN 2026-04-01 →
- `working_hours:regime.regime` — IN 2025-04-01 →; IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/RJ 2025-04-01 →; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →
- `leave_statutory:regime.regime` — IN 2025-04-01 →; IN/MH 2025-04-01 →; IN/GJ 2025-04-01 →; IN/RJ 2025-04-01 →; IN/KA 2025-04-01 →; IN/TN 2025-04-01 →; IN/DL 2025-04-01 →

## Values to confirm, by pack

### `wages_definition` — Wage definition and wage bases (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| exclusion_cap_share | IN | old_act | 2025-04-01 → | 0% | model_knowledge | assumed from catalogue | Confirm that no 50% add-back applied under the pre-Code Acts (value unused by the old_act formulas). |
| pf_includes_other_allowances | IN | old_act | 2025-04-01 → | no | model_knowledge | assumed from catalogue | Decide whether universally paid allowances (e.g. special allowance) are PF wages for periods before 21 Nov 2025. _Note: Supreme Court, RPFC v. Vivekananda Vidyamandir (2019) held universally paid allowances are basic wages; many employers did not follow. Seeded false; arrears exposure is a consultant decision._ |
| bases | IN | old_act | 2025-04-01 → | components: basic_da, excluded_total, total_remuneration, add_back, code_wages, pf_wage, esi_wage, esi_coverage_wage, bonus_wage, gratuity_wage, ordinary_rate_wage, basic_da_share (see below) | model_knowledge, catalogue | assumed from catalogue | Confirm each category mapping: ESI wage includes HRA, conveyance, overtime and commission and excludes annual bonus, employer contributions and special-expense reimbursement; ESI coverage test excludes overtime; ordinary rate wage includes HRA and conveyance. _Note: Written from the Act definitions as generally understood; Act texts were not re-read in the WP-31 session._ |
| exclusion_cap_share | IN | new_code | 2025-11-21 → | 50% | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.2(y), proviso, [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.2(88), proviso | primary confirmed | Confirm 50% under Code on Wages s.2(y) proviso and that no other percentage has been notified. |
| pf_includes_other_allowances | IN | new_code | 2025-11-21 → | yes | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.2(y), proviso, [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.2(88), proviso | primary confirmed | Confirm: under the Code every allowance not in exclusions (a)–(k) is wages, so this flag is informational (true) and unused by the new_code formulas. |
| bases | IN | new_code | 2025-11-21 → | components: basic_da, excluded_total, total_remuneration, add_back, code_wages, pf_wage, esi_wage, esi_coverage_wage, bonus_wage, gratuity_wage, ordinary_rate_wage, basic_da_share (see below) | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.2(y), [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.2(88), [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772), [esi_status](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review), catalogue | assumed from catalogue | Confirm (1) employer PF/pension contributions and statutory bonus count among exclusions (a)–(i) in the 50% test; (2) ESI contributions and the ESI coverage test both use Code wages (MoLE FAQ 16 Mar 2026 per L&S); (3) overtime base is Code wages; (4) add-back is rounded to the paisa. _Note: The exclusions and the half test are stated; rounding the add-back to paise and pay in kind are not._ |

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
| employee_rate | IN |  | 2025-04-01 → 2026-05-28 | 12% | [epf_act_1952](https://www.epfo.gov.in/epf-mp-act-1952/) s.6, [epf_scheme_1952](https://www.epfo.gov.in/employees-provident-funds-scheme/) para 29, [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employee rate 12% (not the 10% rate for notified establishments). _Note: The Act and the 1952 Scheme say 10 %, or 12 % for notified establishments; the 12 % notification was not read. The 2026 Scheme says 12 % from 29 Jun 2026._ |
| employer_rate | IN |  | 2025-04-01 → 2026-05-28 | 12% | [epf_act_1952](https://www.epfo.gov.in/epf-mp-act-1952/) s.6, [epf_scheme_1952](https://www.epfo.gov.in/employees-provident-funds-scheme/) para 29, [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employer rate 12%. _Note: The Act and the 1952 Scheme say 10 %, or 12 % for notified establishments; the 12 % notification was not read. The 2026 Scheme says 12 % from 29 Jun 2026._ |
| eps_rate | IN |  | 2025-04-01 → 2026-05-28 | 8.33% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| wage_ceiling | IN |  | 2025-04-01 → 2026-05-28 | ₹15,000 | [epf_scheme_1952](https://www.epfo.gov.in/employees-provident-funds-scheme/) paras 2(f) and 26-B | primary confirmed | Confirm ₹15,000 ceiling for 1 Apr 2025 – 28 May 2026 (EPF Scheme para 2(f), in force since 1 Sep 2014) and how it applied between 21 Nov 2025 and 29 May 2026 under the SS Code. |
| edli_rate | IN |  | 2025-04-01 → 2026-05-28 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI 0.5% of wages up to the ceiling. |
| edli_wage_ceiling | IN |  | 2025-04-01 → 2026-05-28 | ₹15,000 | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI wage ceiling equals the PF ceiling (₹15,000). |
| admin_rate | IN |  | 2025-04-01 → 2026-05-28 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EPF admin charges 0.5% of EPF wages. |
| admin_minimum | IN |  | 2025-04-01 → 2026-05-28 | ₹500 | catalogue | assumed from catalogue | Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled). |
| eps_age_limit | IN |  | 2025-04-01 → 2026-05-28 | 58 | model_knowledge | assumed from catalogue | Confirm EPS contributions stop at 58 (whole 12% to EPF after). |
| contribution | IN |  | 2025-04-01 → 2026-05-28 | components: contribution_wage, employee, employer_total, eps_wage, eps, employer_epf, edli, admin_share (see below) | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | assumed from catalogue | Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it. _Note: EPFO FAQ Q21–Q22 (per KPMG): above ₹25,000 contributions may be restricted to the ceiling unless already paid on higher wages — input restrict_to_ceiling._ |
| admin_charges | IN |  | 2025-04-01 → 2026-05-28 | formula (see below) | catalogue | assumed from catalogue | Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee. |
| employee_rate | IN |  | 2026-05-29 → 2026-09-16 | 12% | [epf_act_1952](https://www.epfo.gov.in/epf-mp-act-1952/) s.6, [epf_scheme_1952](https://www.epfo.gov.in/employees-provident-funds-scheme/) para 29, [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employee rate 12% (not the 10% rate for notified establishments). _Note: The Act and the 1952 Scheme say 10 %, or 12 % for notified establishments; the 12 % notification was not read. The 2026 Scheme says 12 % from 29 Jun 2026._ |
| employer_rate | IN |  | 2026-05-29 → 2026-09-16 | 12% | [epf_act_1952](https://www.epfo.gov.in/epf-mp-act-1952/) s.6, [epf_scheme_1952](https://www.epfo.gov.in/employees-provident-funds-scheme/) para 29, [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm employer rate 12%. _Note: The Act and the 1952 Scheme say 10 %, or 12 % for notified establishments; the 12 % notification was not read. The 2026 Scheme says 12 % from 29 Jun 2026._ |
| eps_rate | IN |  | 2026-05-29 → 2026-09-16 | 8.33% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF. _Note: Rates shown in the EPFO FAQ illustrations summarised by KPMG; Act/Scheme text not read._ |
| wage_ceiling | IN |  | 2026-05-29 → 2026-09-16 | ₹15,000 | [so_2702](https://egazette.gov.in/WriteReadData/2026/273002.pdf) the notification | primary confirmed | Confirm S.O. 2702(E) dated 29 May 2026 and its effective date (gazette copy at egazette.gov.in/WriteReadData/2026/273002.pdf could not be opened: certificate error). |
| edli_rate | IN |  | 2026-05-29 → 2026-09-16 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI 0.5% of wages up to the ceiling. |
| edli_wage_ceiling | IN |  | 2026-05-29 → 2026-09-16 | ₹15,000 | [so_2702](https://egazette.gov.in/WriteReadData/2026/273002.pdf) the notification, [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.16(1)(c), Chapter III | primary confirmed | Confirm EDLI wage ceiling equals the Chapter III wage ceiling. |
| admin_rate | IN |  | 2026-05-29 → 2026-09-16 | 0.5% | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EPF admin charges 0.5% of EPF wages. |
| admin_minimum | IN |  | 2026-05-29 → 2026-09-16 | ₹500 | catalogue | assumed from catalogue | Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled). |
| eps_age_limit | IN |  | 2026-05-29 → 2026-09-16 | 58 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.2(82), proviso for Chapter III | primary confirmed | Confirm EPS contributions stop at 58 (whole 12% to EPF after). |
| contribution | IN |  | 2026-05-29 → 2026-09-16 | components: contribution_wage, employee, employer_total, eps_wage, eps, employer_epf, edli, admin_share (see below) | [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | assumed from catalogue | Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it. _Note: EPFO FAQ Q21–Q22 (per KPMG): above ₹25,000 contributions may be restricted to the ceiling unless already paid on higher wages — input restrict_to_ceiling._ |
| admin_charges | IN |  | 2026-05-29 → 2026-09-16 | formula (see below) | catalogue | assumed from catalogue | Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee. |
| employee_rate | IN |  | 2026-09-17 → | 12% | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 18(2) | primary confirmed | Confirm employee rate 12% (not the 10% rate for notified establishments). |
| employer_rate | IN |  | 2026-09-17 → | 12% | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 18(2) | primary confirmed | Confirm employer rate 12%. |
| eps_rate | IN |  | 2026-09-17 → | 8.33% | [eps_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/eps-scheme-2026.pdf) para 4(1) | primary confirmed | Confirm 8.33% of pensionable wage goes to EPS, the rest of 12% to EPF. |
| wage_ceiling | IN |  | 2026-09-17 → | ₹25,000 | [so_5109](https://pmvbry-cdn.epfindia.gov.in/wp-content/uploads/2026/09/Wage-Ceiling-Circular-28.09.2026.pdf) the notification | primary confirmed | Confirm ₹25,000 from 17 Sep 2026 against egazette.gov.in (the gazette page read was a copy hosted by a law firm). _Note: In force from the date of publication, 17 Sep 2026. No text read says how September is split._ |
| edli_rate | IN |  | 2026-09-17 → | 0.5% | [edli_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/edli-scheme-2026.pdf) para 5(2), [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EDLI 0.5% of wages up to the ceiling. _Note: The Scheme leaves the insurance rate to a separate notification, which was not found._ |
| edli_wage_ceiling | IN |  | 2026-09-17 → | ₹25,000 | [edli_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/edli-scheme-2026.pdf) para 5(1), [so_5109](https://pmvbry-cdn.epfindia.gov.in/wp-content/uploads/2026/09/Wage-Ceiling-Circular-28.09.2026.pdf) the notification | primary confirmed | Confirm EDLI contributions are now on wages up to ₹25,000 (max ₹125/month). |
| admin_rate | IN |  | 2026-09-17 → | 0.5% | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 29(1), [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | secondary only | Confirm EPF admin charges 0.5% of EPF wages. _Note: The Scheme leaves the administration charge to a separate notification, which was not found._ |
| admin_minimum | IN |  | 2026-09-17 → | ₹500 | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 29(1), catalogue | assumed from catalogue | Confirm ₹500 minimum admin charges per establishment per month (and ₹75 where no contributing member — not modelled). _Note: The Scheme leaves the administration charge to a separate notification, which was not found._ |
| eps_age_limit | IN |  | 2026-09-17 → | 58 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.2(82), proviso for Chapter III | primary confirmed | Confirm EPS contributions stop at 58 (whole 12% to EPF after). |
| contribution | IN |  | 2026-09-17 → | components: contribution_wage, employee, employer_total, eps_wage, eps, employer_epf, edli, admin_share (see below) | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 18(3) and (5), [eps_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/eps-scheme-2026.pdf) para 4(3), [edli_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/edli-scheme-2026.pdf) para 5(3), [pf_faq_kpmg](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf), catalogue | assumed from catalogue | Confirm: each contribution rounded to the nearest rupee; employer EPF = employer 12% minus EPS; EDLI on wage up to ceiling; contributions above the ceiling only when the employee is not restricted to it. _Note: Ceiling, rounding to the nearest rupee and the pension split are stated. No text rounds a per-person admin share to paise (admin_share)._ |
| admin_charges | IN |  | 2026-09-17 → | formula (see below) | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 29(1), catalogue | assumed from catalogue | Confirm admin charges are computed on total EPF wages of the establishment and rounded to the rupee. _Note: The Scheme leaves the administration charge to a separate notification, which was not found._ |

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
| employee_rate | IN |  | 2025-04-01 → 2026-05-07 | 0.75% | [esic_contribution_page](https://esic.gov.in/contribution) rates from 1 Jul 2019 | primary confirmed | Confirm 0.75% employee / 3.25% employer for 1 Apr 2025 – 7 May 2026 (ESI (Central) Rules r.51 as amended 2019). |
| employer_rate | IN |  | 2025-04-01 → 2026-05-07 | 3.25% | [esic_contribution_page](https://esic.gov.in/contribution) rates from 1 Jul 2019 | primary confirmed | Confirm 0.75% employee / 3.25% employer for 1 Apr 2025 – 7 May 2026 (ESI (Central) Rules r.51 as amended 2019). |
| wage_ceiling | IN |  | 2025-04-01 → 2026-05-07 | ₹21,000 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.50 and provisos | primary confirmed | Confirm ₹21,000 coverage ceiling (MoLE FAQ 16 Mar 2026 per L&S says it remains; no Chapter IV ceiling notification found). |
| disability_wage_ceiling | IN |  | 2025-04-01 → 2026-05-07 | ₹25,000 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.50 and provisos | primary confirmed | Confirm ₹25,000 ceiling for employees with disability (old ESI rules r.50). |
| employee_exempt_daily_wage | IN |  | 2025-04-01 → 2026-05-07 | ₹176 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.52, [esic_contribution_page](https://esic.gov.in/contribution) exemption | primary confirmed | Confirm employees with average daily wage up to ₹176 pay no employee share. |
| disability_employer_waiver | IN |  | 2025-04-01 → 2026-05-07 | no | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.51A, [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | assumed from catalogue | Confirm no employer-share waiver existed before the SS (Central) Rules 2026. _Note: DIFFERS: seeded no waiver, 0 months. r.51A: the employer share is not payable for up to 3 years for an employee with disability (reimbursed by the Central Government)._ |
| disability_employer_waiver_months | IN |  | 2025-04-01 → 2026-05-07 | 0 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.51A, [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) | assumed from catalogue | As above. _Note: DIFFERS: seeded no waiver, 0 months. r.51A: the employer share is not payable for up to 3 years for an employee with disability (reimbursed by the Central Government)._ |
| period_one_start_month | IN |  | 2025-04-01 → 2026-05-07 | 4 | [esi_regulations_1950](https://esic.gov.in/Tender/ESIReg1950.pdf) reg. 4 | primary confirmed | Confirm contribution periods 1 Apr–30 Sep and 1 Oct–31 Mar still apply under the SS Code rules. |
| period_two_start_month | IN |  | 2025-04-01 → 2026-05-07 | 10 | [esi_regulations_1950](https://esic.gov.in/Tender/ESIReg1950.pdf) reg. 4 | primary confirmed | As above. |
| contribution_period | IN |  | 2025-04-01 → 2026-05-07 | formula (see below) | [esi_regulations_1950](https://esic.gov.in/Tender/ESIReg1950.pdf) reg. 4 | primary confirmed | Formula only: maps a pay date to period 1 (Apr–Sep) or 2 (Oct–Mar). |
| contribution | IN |  | 2025-04-01 → 2026-05-07 | components: ceiling, covered, employee, employer (see below) | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) rr.50, 51A and 52, [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/), catalogue | assumed from catalogue | Confirm: coverage continues to the end of the contribution period once covered; each share rounded up to the next rupee; employee share not deducted at or below the exempt daily wage. _Note: Coverage carry-over and the exemption are stated; the rounding in r.51 is unclear in the consolidated copy._ |
| employee_rate | IN |  | 2026-05-08 → | 0.75% | [ss_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) r.19(1) | primary confirmed | Confirm r.19(1) SS (Central) Rules 2026: 0.75% employee, 3.25% employer, each rounded to the next higher rupee (rules PDF at prsindia.org could not be text-extracted). |
| employer_rate | IN |  | 2026-05-08 → | 3.25% | [ss_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) r.19(1) | primary confirmed | Confirm r.19(1) SS (Central) Rules 2026: 0.75% employee, 3.25% employer, each rounded to the next higher rupee (rules PDF at prsindia.org could not be text-extracted). |
| wage_ceiling | IN |  | 2026-05-08 → | ₹21,000 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.50, until 20 Nov 2026, [so_6339](https://egazette.gov.in/WriteReadData/2026/278112.pdf) para 1 and proviso | primary confirmed | Confirm ₹21,000 coverage ceiling (MoLE FAQ 16 Mar 2026 per L&S says it remains; no Chapter IV ceiling notification found). _Note: Tested on wages as s.2(88) of the Code defines them (s.2(26) first proviso, s.2(89)), not on gross pay._ |
| disability_wage_ceiling | IN |  | 2026-05-08 → | ₹25,000 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.50, until 20 Nov 2026, [so_6339](https://egazette.gov.in/WriteReadData/2026/278112.pdf) para 1 and proviso | primary confirmed | Confirm whether a separate ₹25,000 ceiling for employees with disability survives under the SS Code (L&S describe it as an old-rules provision). _Note: Tested on wages as s.2(88) of the Code defines them (s.2(26) first proviso, s.2(89)), not on gross pay._ |
| employee_exempt_daily_wage | IN |  | 2026-05-08 → | ₹176 | [esi_rules_1950](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) r.52, until 20 Nov 2026, [so_6338](https://egazette.gov.in/WriteReadData/2026/278111.pdf) para 1 | primary confirmed | Confirm the low-wage exemption (₹176/day) still applies under the SS (Central) Rules 2026; no source found. |
| disability_employer_waiver | IN |  | 2026-05-08 → | yes | [ss_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) r.19(2) | primary confirmed | Confirm employer share is waived for employees with disability (r.19 SS Rules). |
| disability_employer_waiver_months | IN |  | 2026-05-08 → | 36 | [ss_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) r.19(2) | primary confirmed | Confirm the waiver period (up to three years from the contribution period of joining). |
| period_one_start_month | IN |  | 2026-05-08 → | 4 | [esi_regulations_1950](https://esic.gov.in/Tender/ESIReg1950.pdf) reg. 4, until 20 Nov 2026, [esi_regulations_2026](https://egazette.gov.in/WriteReadData/2026/278125.pdf) reg. 5 | primary confirmed | Confirm contribution periods 1 Apr–30 Sep and 1 Oct–31 Mar still apply under the SS Code rules. |
| period_two_start_month | IN |  | 2026-05-08 → | 10 | [esi_regulations_1950](https://esic.gov.in/Tender/ESIReg1950.pdf) reg. 4, until 20 Nov 2026, [esi_regulations_2026](https://egazette.gov.in/WriteReadData/2026/278125.pdf) reg. 5 | primary confirmed | As above. |
| contribution_period | IN |  | 2026-05-08 → | formula (see below) | [esi_regulations_1950](https://esic.gov.in/Tender/ESIReg1950.pdf) reg. 4, until 20 Nov 2026, [esi_regulations_2026](https://egazette.gov.in/WriteReadData/2026/278125.pdf) reg. 5 | primary confirmed | Formula only: maps a pay date to period 1 (Apr–Sep) or 2 (Oct–Mar). |
| contribution | IN |  | 2026-05-08 → | components: ceiling, covered, employee, employer (see below) | [ss_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) r.19, [esi_rule_19](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/), catalogue | assumed from catalogue | Confirm: coverage continues to the end of the contribution period once covered; each share rounded up to the next rupee; employee share not deducted at or below the exempt daily wage. _Note: Coverage to the end of the contribution period was the proviso to ESI Rules r.50, which S.O. 6339(E) supersedes from 21 Nov 2026; no replacement was seen in the Code, the Central Rules or regulations 5 and 16-25 of 2026._ |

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
| levied | IN/MH |  | 2025-04-01 → | yes | [mh_pt_schedule](https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf) Schedule I entry 1, from 1 Apr 2023 | primary confirmed | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). |
| basis_period | IN/MH |  | 2025-04-01 → | “month” | [mh_pt_schedule](https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf) Schedule I entry 1, from 1 Apr 2023 | primary confirmed | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). |
| slabs_general | IN/MH |  | 2025-04-01 → | ≤ ₹7,500: ₹0; ≤ ₹10,000: ₹175; above: ₹200 (Feb ₹300) | [mh_pt_schedule](https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf) Schedule I entry 1, from 1 Apr 2023 | primary confirmed | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). |
| slabs_women | IN/MH |  | 2025-04-01 → | ≤ ₹25,000: ₹0; above: ₹200 (Feb ₹300) | [mh_pt_schedule](https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf) Schedule I entry 1, from 1 Apr 2023 | primary confirmed | Confirm Schedule entry 1, Maharashtra State Tax on Professions, Trades, Callings and Employments Act 1975, against mahagst.gov.in (official rates page could not be opened: certificate error). |
| annual_cap | IN/MH |  | 2025-04-01 → | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/MH |  | 2025-04-01 → | “Persons with disability (certificate), and other categories listed in the Act; HR sets the exempt flag.” | [mh_pt_schedule](https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf) PT Act s.27A read in the Act copy, model_knowledge | assumed from catalogue | List the exempt categories that apply to salaried staff. _Note: s.27A also exempts people aged 65 or more and parents of a child with disability; HR must set the flag._ |
| due | IN/MH |  | 2025-04-01 → | deduction: day last +0m; payment: day last +0m | model_knowledge | assumed from catalogue | Confirm payment by the last day of the month for employers whose previous-year liability exceeded ₹50,000 (annual payment by 31 March otherwise — not modelled). |
| amount | IN/MH |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/KA |  | 2024-04-01 → 2025-03-31 | yes | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 | primary confirmed | Confirm. |
| basis_period | IN/KA |  | 2024-04-01 → 2025-03-31 | “month” | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 | primary confirmed | Confirm monthly basis. |
| slabs_general | IN/KA |  | 2024-04-01 → 2025-03-31 | ≤ ₹24,999.99: ₹0; above: ₹200 | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 | primary confirmed | Confirm pre-April-2025 slab: nil below ₹25,000, ₹200 at ₹25,000 and above (annual ₹2,400). |
| slabs_women | IN/KA |  | 2024-04-01 → 2025-03-31 | ≤ ₹24,999.99: ₹0; above: ₹200 | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 | primary confirmed | Confirm no separate women’s slab. |
| annual_cap | IN/KA |  | 2024-04-01 → 2025-03-31 | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/KA |  | 2024-04-01 → 2025-03-31 | “As listed in the Karnataka Act; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List exempt categories. |
| due | IN/KA |  | 2024-04-01 → 2025-03-31 | deduction: day last +0m; payment: day 20 +1m | model_knowledge | assumed from catalogue | Confirm payment by the 20th of the following month. |
| amount | IN/KA |  | 2024-04-01 → 2025-03-31 | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/KA |  | 2025-04-01 → | yes | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 (threshold), [ka_pt_act_33_2025](https://dpal.karnataka.gov.in/uploads/media_to_upload1751017993.pdf) s.2 (amounts) | primary confirmed | Confirm. |
| basis_period | IN/KA |  | 2025-04-01 → | “month” | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 (threshold), [ka_pt_act_33_2025](https://dpal.karnataka.gov.in/uploads/media_to_upload1751017993.pdf) s.2 (amounts) | primary confirmed | Confirm monthly basis. |
| slabs_general | IN/KA |  | 2025-04-01 → | ≤ ₹24,999.99: ₹0; above: ₹200 (Feb ₹300) | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 (threshold), [ka_pt_act_33_2025](https://dpal.karnataka.gov.in/uploads/media_to_upload1751017993.pdf) s.2 (amounts) | primary confirmed | Confirm against the Karnataka Gazette (notification DPAL 08 SHASANA 2025, 15 Apr 2025, as cited by secondary sources): ₹200/month, ₹300 in February, from ₹25,000. |
| slabs_women | IN/KA |  | 2025-04-01 → | ≤ ₹24,999.99: ₹0; above: ₹200 (Feb ₹300) | [ka_pt_act_14_2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) Schedule, serial 1 (threshold), [ka_pt_act_33_2025](https://dpal.karnataka.gov.in/uploads/media_to_upload1751017993.pdf) s.2 (amounts) | primary confirmed | Confirm no separate women’s slab. |
| annual_cap | IN/KA |  | 2025-04-01 → | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/KA |  | 2025-04-01 → | “As listed in the Karnataka Act; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List exempt categories. |
| due | IN/KA |  | 2025-04-01 → | deduction: day last +0m; payment: day 20 +1m | model_knowledge | assumed from catalogue | Confirm payment by the 20th of the following month. |
| amount | IN/KA |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/GJ |  | 2025-04-01 → | yes | [gj_pt_rates](https://commercialtax.gujarat.gov.in/vatwebsite/download/schedule/Rate_of_Profession_Tax.pdf) Sr. No. 1 | primary confirmed | Confirm. |
| basis_period | IN/GJ |  | 2025-04-01 → | “month” | [gj_pt_rates](https://commercialtax.gujarat.gov.in/vatwebsite/download/schedule/Rate_of_Profession_Tax.pdf) Sr. No. 1 | primary confirmed | Confirm monthly basis. |
| slabs_general | IN/GJ |  | 2025-04-01 → | ≤ ₹12,000: ₹0; above: ₹200 | [gj_pt_rates](https://commercialtax.gujarat.gov.in/vatwebsite/download/schedule/Rate_of_Profession_Tax.pdf) Sr. No. 1 | primary confirmed | Confirm the slab and the boundary: is exactly ₹12,000 nil or ₹200? Seeded nil (“up to ₹12,000”). |
| slabs_women | IN/GJ |  | 2025-04-01 → | ≤ ₹12,000: ₹0; above: ₹200 | [gj_pt_rates](https://commercialtax.gujarat.gov.in/vatwebsite/download/schedule/Rate_of_Profession_Tax.pdf) Sr. No. 1 | primary confirmed | Confirm no separate women’s slab. |
| annual_cap | IN/GJ |  | 2025-04-01 → | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/GJ |  | 2025-04-01 → | “Persons with disability (certificate) and others listed in the Gujarat Act; HR sets the exempt flag.” | [pt_gj](https://cleartax.in/s/professional-tax-gujarat) | secondary only | List exempt categories. |
| due | IN/GJ |  | 2025-04-01 → | deduction: day last +0m; payment: day 15 +1m | model_knowledge | assumed from catalogue | Confirm payment by the 15th of the following month. |
| amount | IN/GJ |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/TN |  | 2025-04-01 → | yes | [gcc_pt_release](https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf) slab table from II/2024-2025 | primary confirmed | Confirm. |
| basis_period | IN/TN |  | 2025-04-01 → | “half_year” | [gcc_pt_release](https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf) slab table from II/2024-2025 | primary confirmed | Confirm half-years Apr–Sep and Oct–Mar on half-yearly salary. |
| slabs_general | IN/TN |  | 2025-04-01 → | ≤ ₹21,000: ₹0; ≤ ₹30,000: ₹180; ≤ ₹45,000: ₹425; ≤ ₹60,000: ₹930; ≤ ₹75,000: ₹1,025; above: ₹1,250 | [gcc_pt_release](https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf) slab table from II/2024-2025 | primary confirmed | Confirm every slab against the Greater Chennai Corporation notice and decide which local body’s rates apply to each office (PT in Tamil Nadu is levied by the local body). |
| slabs_women | IN/TN |  | 2025-04-01 → | ≤ ₹21,000: ₹0; ≤ ₹30,000: ₹180; ≤ ₹45,000: ₹425; ≤ ₹60,000: ₹930; ≤ ₹75,000: ₹1,025; above: ₹1,250 | [gcc_pt_release](https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf) slab table from II/2024-2025 | primary confirmed | Confirm no separate women’s slab. |
| annual_cap | IN/TN |  | 2025-04-01 → | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/TN |  | 2025-04-01 → | “As listed by the local body; HR sets the exempt flag.” | model_knowledge | assumed from catalogue | List exempt categories. |
| due | IN/TN |  | 2025-04-01 → | deduction [Sep, Mar]: day last +0m; payment [Sep, Mar]: day last +0m | [gcc_pt_release](https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf) Rule 277(2) and (3) as quoted, [pt_tn](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) | secondary only | Confirm deduction in September and March and payment by 30 September / 31 March (DT Next: “must be paid before Sept 30”). _Note: DIFFERS: deducted from the August and January pay (remitted by 30 September for August), not September and March._ |
| amount | IN/TN |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/RJ |  | 2025-04-01 → | no | catalogue, model_knowledge | assumed from catalogue | Confirm Rajasthan levies no professional tax on salaried employees. |
| basis_period | IN/RJ |  | 2025-04-01 → | “month” | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_general | IN/RJ |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_women | IN/RJ |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| annual_cap | IN/RJ |  | 2025-04-01 → | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
| exemptions | IN/RJ |  | 2025-04-01 → | “Not levied.” | catalogue | assumed from catalogue | Unused (not levied). |
| due | IN/RJ |  | 2025-04-01 → | (no dates) | catalogue | assumed from catalogue | No deduction or payment dates. |
| amount | IN/RJ |  | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: nil when not levied or exempt; otherwise the women’s or general slab for the basis amount. |
| levied | IN/DL |  | 2025-04-01 → | no | catalogue, model_knowledge | assumed from catalogue | Confirm Delhi levies no professional tax on salaried employees. |
| basis_period | IN/DL |  | 2025-04-01 → | “month” | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_general | IN/DL |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| slabs_women | IN/DL |  | 2025-04-01 → | above: ₹0 | catalogue | assumed from catalogue | Unused (not levied). |
| annual_cap | IN/DL |  | 2025-04-01 → | ₹2,500 | [constitution_60th_amendment](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) s.2, Article 276(2) | primary confirmed | Confirm the ₹2,500 annual ceiling (Constitution Art. 276(2)) and that the slabs never exceed it. |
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
| applies | IN/MH |  | 2025-04-01 → | yes | [mh_lwf_act](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) s.6BB(2)-(4) | primary confirmed | Confirm. |
| frequency | IN/MH |  | 2025-04-01 → | “half_yearly” | [mh_lwf_act](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) s.6BB(2)-(4) | primary confirmed | Confirm half-years ending 30 June and 31 December. |
| employee_amount | IN/MH |  | 2025-04-01 → | ₹25 | [mh_lwf_act](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) s.6BB(2)-(4) | primary confirmed | Confirm ₹25 per half-year under s.6BB(2)(a) as amended by Act 25 of 2024, and its first applicable half-year. |
| employer_amount | IN/MH |  | 2025-04-01 → | ₹75 | [mh_lwf_act](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) s.6BB(2)-(4) | primary confirmed | Confirm ₹75 per half-year (three times the employee amount). |
| coverage | IN/MH |  | 2025-04-01 → | “Employees under the Act; persons in managerial capacity and certain supervisory staff excluded (check definition).” | [mh_lwf_act](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) s.2(2) | primary confirmed | Define which salaried staff are excluded from MH LWF. |
| due | IN/MH |  | 2025-04-01 → | deduction [Jun, Dec]: day last +0m; payment [Jun, Dec]: day 15 +1m | [mh_lwf_act](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) s.6BB(2)-(4) | primary confirmed | Confirm deduction from June and December wages; payment before 15 July / 15 January. |
| contribution | IN/MH |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/GJ |  | 2025-04-01 → | yes | [gj_lwf_gazette](https://glwb.gujarat.gov.in/images/glwb/pdf/lwf.pdf) the notification | primary confirmed | Confirm. |
| frequency | IN/GJ |  | 2025-04-01 → | “half_yearly” | [gj_lwf_gazette](https://glwb.gujarat.gov.in/images/glwb/pdf/lwf.pdf) the notification | primary confirmed | Confirm. |
| employee_amount | IN/GJ |  | 2025-04-01 → | ₹6 | [gj_lwf_gazette](https://glwb.gujarat.gov.in/images/glwb/pdf/lwf.pdf) the notification | primary confirmed | Confirm ₹6 per half-year. |
| employer_amount | IN/GJ |  | 2025-04-01 → | ₹12 | [gj_lwf_gazette](https://glwb.gujarat.gov.in/images/glwb/pdf/lwf.pdf) the notification | primary confirmed | Confirm ₹12 per half-year. |
| coverage | IN/GJ |  | 2025-04-01 → | “Employees under the Gujarat LWF Act.” | model_knowledge | assumed from catalogue | Define exclusions. |
| due | IN/GJ |  | 2025-04-01 → | deduction [Jun, Dec]: day last +0m; payment [Jun, Dec]: day 15 +1m | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm deduction months (June, December) and payment by 15 July / 15 January. _Note: Deduction months not stated by the source; assumed June and December._ |
| contribution | IN/GJ |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/KA |  | 2025-04-01 → | yes | [ka_lwf_amendment](https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf) s.2, amending s.7A(2) | primary confirmed | Confirm. |
| frequency | IN/KA |  | 2025-04-01 → | “yearly” | [ka_lwf_amendment](https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf) s.2, amending s.7A(2) | primary confirmed | Confirm. |
| employee_amount | IN/KA |  | 2025-04-01 → | ₹50 | [ka_lwf_amendment](https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf) s.2, amending s.7A(2) | primary confirmed | Confirm ₹50 a year and the date it replaced ₹20. |
| employer_amount | IN/KA |  | 2025-04-01 → | ₹100 | [ka_lwf_amendment](https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf) s.2, amending s.7A(2) | primary confirmed | Confirm ₹100 a year. |
| coverage | IN/KA |  | 2025-04-01 → | “All employees (no managerial/supervisory exclusion reported).” | [ka_lwf_amendment](https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf) principal Act 1965, s.2(2), [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm coverage. _Note: The Act’s “employee” is skilled or unskilled, manual or clerical work; managerial and supervisory staff may be outside it._ |
| due | IN/KA |  | 2025-04-01 → | deduction [Dec]: day last +0m; payment [Dec]: day 15 +1m | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm deduction from December wages and payment by 15 January. _Note: Other sources give 31 December or 31 January._ |
| contribution | IN/KA |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/TN |  | 2025-04-01 → | yes | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. |
| frequency | IN/TN |  | 2025-04-01 → | “yearly” | [lwf_states](https://calcguru.in/?p=8381) | secondary only | Confirm. _Note: A Tamil Nadu Government policy note (2025-26) gives ₹20 and ₹40 a year; the order itself was not read._ |
| employee_amount | IN/TN |  | 2025-04-01 → | ₹20 | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm ₹20 a year. _Note: A Tamil Nadu Government policy note (2025-26) gives ₹20 and ₹40 a year; the order itself was not read._ |
| employer_amount | IN/TN |  | 2025-04-01 → | ₹40 | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm ₹40 a year. _Note: A Tamil Nadu Government policy note (2025-26) gives ₹20 and ₹40 a year; the order itself was not read._ |
| coverage | IN/TN |  | 2025-04-01 → | “Employees under the TN LWF Act; supervisory wage threshold per TN Act 8 of 2018.” | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm the supervisory threshold. |
| due | IN/TN |  | 2025-04-01 → | deduction [Dec]: day last +0m; payment [Dec]: day 31 +1m | [lwf_states](https://calcguru.in/?p=8381), model_knowledge | assumed from catalogue | Confirm deduction from December wages and the due date. _Note: CalcGuru lists 31 July; others 31 January. Seeded 31 January._ |
| contribution | IN/TN |  | 2025-04-01 → | components: employee, employer (see below) | catalogue | assumed from catalogue | Formula only: flat amounts when the state levies LWF and the employee is covered. |
| applies | IN/DL |  | 2025-04-01 → | yes | [dl_lwf_act](https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid) the contribution section | primary confirmed | Confirm Delhi levies LWF on salaried staff. |
| frequency | IN/DL |  | 2025-04-01 → | “half_yearly” | [dl_lwf_act](https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid) the contribution section | primary confirmed | Confirm. |
| employee_amount | IN/DL |  | 2025-04-01 → | ₹0.75 | [dl_lwf_act](https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid) the contribution section | primary confirmed | Confirm ₹0.75 per half-year. |
| employer_amount | IN/DL |  | 2025-04-01 → | ₹2.25 | [dl_lwf_act](https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid) the contribution section | primary confirmed | Confirm ₹2.25 per half-year. |
| coverage | IN/DL |  | 2025-04-01 → | “Employees below the supervisory wage threshold (Act ₹1,600; Board reportedly ₹2,500).” | [lwf_states](https://calcguru.in/?p=8381) | assumed from catalogue | Confirm the threshold; most salaried staff may be excluded. |
| due | IN/DL |  | 2025-04-01 → | deduction [Jun, Dec]: day last +0m; payment [Jun, Dec]: day 15 +1m | [dl_lwf_act](https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid) the contribution section | primary confirmed | Confirm June / December deduction and 15 July / 15 January payment. |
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
| monthly_rate | IN/DL |  | 2023-04-01 → 2023-09-30 | all / unskilled: ₹17,234; all / semi_skilled: ₹18,993; all / skilled: ₹20,903; all / clerical_non_matriculate: ₹18,993; all / clerical_matriculate: ₹20,903; all / clerical_graduate: ₹22,744 | [mw_dl_2023_order](https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf) table of rates from 1 Apr 2023 | primary confirmed | Historical only (1 Apr – 30 Sep 2023). Enter the current Delhi order; confirm which skill category each junior grade maps to. |
| zones | IN/DL |  | 2023-04-01 → 2023-09-30 | “all = whole NCT of Delhi (single zone).” | [mw_dl_2023_order](https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf) table of rates from 1 Apr 2023 | primary confirmed | Historical only (1 Apr – 30 Sep 2023). Enter the current Delhi order; confirm which skill category each junior grade maps to. |
| meets_minimum | IN/DL |  | 2023-04-01 → 2023-09-30 | formula (see below) | catalogue | assumed from catalogue | Formula only: wage at or above the zone × skill rate. |

Formula — meets_minimum: IN/DL 2023-04-01 → 2023-09-30:

```
monthly_wage >= lookup(minimum_wage.monthly_rate, zone, skill)
```

### `working_hours` — Working hours and overtime (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| daily_hours | IN | new_code | 2025-11-21 → | 8 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.25(1)(a) | primary confirmed | OSH Code 2020 ss.25–27 and rules: confirm 8 hours a day. |
| weekly_hours | IN | new_code | 2025-11-21 → | 48 | [osh_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Occupational_Safety_Rules,%202026.pdf) r.69(1)(b) | primary confirmed | OSH Code 2020 ss.25–27 and rules: confirm 48 hours a week. _Note: From the Central Rules, which bind the central sphere; a State makes its own rules._ |
| spread_over_hours | IN | new_code | 2025-11-21 → | 10.5 | catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm spread-over 10.5 hours. |
| overtime_multiplier | IN | new_code | 2025-11-21 → | 2 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.27 | primary confirmed | OSH Code 2020 ss.25–27 and rules: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN | new_code | 2025-11-21 → | 0 | [osh_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Occupational_Safety_Rules,%202026.pdf) r.69, proviso, catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm the overtime limit (0 hours per not_seeded). _Note: DIFFERS: seeded no limit; the Central Rules allow at most 144 overtime hours a quarter._ |
| overtime_limit_period | IN | new_code | 2025-11-21 → | “not_seeded” | [osh_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Occupational_Safety_Rules,%202026.pdf) r.69, proviso, catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 ss.25–27 and rules: confirm the period of the overtime limit. _Note: DIFFERS: seeded no limit; the Central Rules allow at most 144 overtime hours a quarter._ |
| overtime_day_divisor | IN | new_code | 2025-11-21 → | 26 | [osh_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Occupational_Safety_Rules,%202026.pdf) r.69(3) | primary confirmed | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). _Note: From the Central Rules, which bind the central sphere; a State makes its own rules._ |
| overtime_pay | IN | new_code | 2025-11-21 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/MH | old_act | 2025-04-01 → | 9 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) ss.12, 14 and 15, [mh_shops_ordinance_2025](https://portal.mcgm.gov.in/irj/go/km/docs/documents/Services/Shops%20&%20Establishments/SHOP%20ACT/Maharashtra%20Shops%20Amendment%20Ordinance%202025%2001.10.2025.pdf) cls. 5 to 7, model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm 9 hours a day. _Note: DIFFERS: Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established._ |
| weekly_hours | IN/MH | old_act | 2025-04-01 → | 48 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.12 | primary confirmed | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm 48 hours a week. |
| spread_over_hours | IN/MH | old_act | 2025-04-01 → | 10.5 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) ss.12, 14 and 15, [mh_shops_ordinance_2025](https://portal.mcgm.gov.in/irj/go/km/docs/documents/Services/Shops%20&%20Establishments/SHOP%20ACT/Maharashtra%20Shops%20Amendment%20Ordinance%202025%2001.10.2025.pdf) cls. 5 to 7, model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm spread-over 10.5 hours. _Note: DIFFERS: Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established._ |
| overtime_multiplier | IN/MH | old_act | 2025-04-01 → | 2 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.15 | primary confirmed | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/MH | old_act | 2025-04-01 → | 125 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) ss.12, 14 and 15, [mh_shops_ordinance_2025](https://portal.mcgm.gov.in/irj/go/km/docs/documents/Services/Shops%20&%20Establishments/SHOP%20ACT/Maharashtra%20Shops%20Amendment%20Ordinance%202025%2001.10.2025.pdf) cls. 5 to 7, model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm the overtime limit (125 hours per quarter). _Note: DIFFERS: Ordinance VIII of 2025 (1 Oct 2025) set 10 hours a day, a spread-over of 12 and 144 overtime hours a quarter; whether an Act replaced it was not established._ |
| overtime_limit_period | IN/MH | old_act | 2025-04-01 → | “quarter” | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.15 | primary confirmed | Maharashtra Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2017: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/MH | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/MH | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/GJ | old_act | 2025-04-01 → | 9 | [gj_shops_act_2026](https://col.gujarat.gov.in/Portal/Document/3_3276_1_actrules25092026.pdf) cl. 4 (s.12), model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm 9 hours a day. _Note: DIFFERS: 10 hours a day from 16 Dec 2025 (Gujarat Act 1 of 2026)._ |
| weekly_hours | IN/GJ | old_act | 2025-04-01 → | 48 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.12 | primary confirmed | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm 48 hours a week. |
| spread_over_hours | IN/GJ | old_act | 2025-04-01 → | 12 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.14, model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm spread-over 12 hours. _Note: DIFFERS: the spread-over is 10.5 hours._ |
| overtime_multiplier | IN/GJ | old_act | 2025-04-01 → | 2 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.15 | primary confirmed | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/GJ | old_act | 2025-04-01 → | 125 | [gj_shops_act_2026](https://col.gujarat.gov.in/Portal/Document/3_3276_1_actrules25092026.pdf) cl. 6 (s.15), model_knowledge | assumed from catalogue | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm the overtime limit (125 hours per quarter). _Note: DIFFERS: 144 overtime hours a quarter from 16 Dec 2025 (Gujarat Act 1 of 2026)._ |
| overtime_limit_period | IN/GJ | old_act | 2025-04-01 → | “quarter” | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.15 | primary confirmed | Gujarat Shops and Establishments (Regulation of Employment and Conditions of Service) Act 2019: confirm the period of the overtime limit. |
| overtime_day_divisor | IN/GJ | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/GJ | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/KA | old_act | 2025-04-01 → | 9 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.7(1) | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm 9 hours a day. |
| weekly_hours | IN/KA | old_act | 2025-04-01 → | 48 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.7(1) | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm 48 hours a week. |
| spread_over_hours | IN/KA | old_act | 2025-04-01 → | 12 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.10 | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm spread-over 12 hours. |
| overtime_multiplier | IN/KA | old_act | 2025-04-01 → | 2 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.8(1) | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/KA | old_act | 2025-04-01 → | 0 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.7(1), second proviso, model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm the overtime limit (0 hours per not_seeded). _Note: DIFFERS: seeded no limit; at most 50 overtime hours in three months._ |
| overtime_limit_period | IN/KA | old_act | 2025-04-01 → | “not_seeded” | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.7(1), second proviso, model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm the period of the overtime limit. _Note: DIFFERS: seeded no limit; at most 50 overtime hours in three months._ |
| overtime_day_divisor | IN/KA | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/KA | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/TN | old_act | 2025-04-01 → | 8 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) ss.9 and 14 | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm 8 hours a day. |
| weekly_hours | IN/TN | old_act | 2025-04-01 → | 48 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) ss.9 and 14 | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm 48 hours a week. |
| spread_over_hours | IN/TN | old_act | 2025-04-01 → | 10 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) ss.10 and 15, model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm spread-over 10 hours. _Note: DIFFERS: the spread-over is 12 hours._ |
| overtime_multiplier | IN/TN | old_act | 2025-04-01 → | 2 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.31 | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/TN | old_act | 2025-04-01 → | 0 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) ss.9(1) and 14(1), provisos, model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm the overtime limit (0 hours per not_seeded). _Note: No limit for a quarter or year: 10 hours a day and 54 a week including overtime._ |
| overtime_limit_period | IN/TN | old_act | 2025-04-01 → | “not_seeded” | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) ss.9(1) and 14(1), provisos, model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm the period of the overtime limit. _Note: No limit for a quarter or year: 10 hours a day and 54 a week including overtime._ |
| overtime_day_divisor | IN/TN | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/TN | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/DL | old_act | 2025-04-01 → | 9 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.8 | primary confirmed | Delhi Shops and Establishments Act 1954: confirm 9 hours a day. |
| weekly_hours | IN/DL | old_act | 2025-04-01 → | 48 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.8 | primary confirmed | Delhi Shops and Establishments Act 1954: confirm 48 hours a week. |
| spread_over_hours | IN/DL | old_act | 2025-04-01 → | 10.5 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.11, commercial establishments | primary confirmed | Delhi Shops and Establishments Act 1954: confirm spread-over 10.5 hours. |
| overtime_multiplier | IN/DL | old_act | 2025-04-01 → | 2 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.8, second proviso | primary confirmed | Delhi Shops and Establishments Act 1954: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. |
| overtime_limit_hours | IN/DL | old_act | 2025-04-01 → | 0 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.8, first proviso, model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm the overtime limit (0 hours per not_seeded). _Note: DIFFERS: seeded no limit; at most 150 overtime hours a year._ |
| overtime_limit_period | IN/DL | old_act | 2025-04-01 → | “not_seeded” | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.8, first proviso, model_knowledge | assumed from catalogue | Delhi Shops and Establishments Act 1954: confirm the period of the overtime limit. _Note: DIFFERS: seeded no limit; at most 150 overtime hours a year._ |
| overtime_day_divisor | IN/DL | old_act | 2025-04-01 → | 26 | policy | assumed from catalogue | Choose the days-per-month divisor for the hourly rate (26 seeded; some use 30 or actual days). |
| overtime_pay | IN/DL | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: monthly wage ÷ divisor ÷ daily hours × multiplier × hours, nearest rupee. |
| daily_hours | IN/RJ | old_act | 2025-04-01 → | 9 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.7(1) | primary confirmed | Rajasthan Shops and Commercial Establishments Act 1958: confirm 9 hours a day. |
| weekly_hours | IN/RJ | old_act | 2025-04-01 → | 48 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.7(1) | primary confirmed | Rajasthan Shops and Commercial Establishments Act 1958: confirm 48 hours a week. |
| spread_over_hours | IN/RJ | old_act | 2025-04-01 → | 12 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.10 | primary confirmed | Rajasthan Shops and Commercial Establishments Act 1958: confirm spread-over 12 hours. |
| overtime_multiplier | IN/RJ | old_act | 2025-04-01 → | 2 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.8(1), model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm overtime at 2× the ordinary rate and whether managerial/supervisory staff are excluded. _Note: DIFFERS: overtime is paid at one and a half times the ordinary rate, not twice._ |
| overtime_limit_hours | IN/RJ | old_act | 2025-04-01 → | 0 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.7(1), second proviso, model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm the overtime limit (0 hours per not_seeded). _Note: DIFFERS: seeded no limit; at most 50 overtime hours in a quarter._ |
| overtime_limit_period | IN/RJ | old_act | 2025-04-01 → | “not_seeded” | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.7(1), second proviso, model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm the period of the overtime limit. _Note: DIFFERS: seeded no limit; at most 50 overtime hours in a quarter._ |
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
| eligibility_days_worked | IN | new_code | 2025-11-21 → | 180 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32(1)(i)-(ii) | primary confirmed | OSH Code 2020 s.32: confirm earned leave needs 180 days worked. |
| work_days_per_leave_day | IN | new_code | 2025-11-21 → | 20 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32(1)(i)-(ii) | primary confirmed | OSH Code 2020 s.32: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN | new_code | 2025-11-21 → | 0 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32(1)(i)-(ii) | primary confirmed | OSH Code 2020 s.32: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN | new_code | 2025-11-21 → | 30 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32(1)(vii)(a) | primary confirmed | OSH Code 2020 s.32: confirm carry-forward cap 30 days. |
| casual_leave_days | IN | new_code | 2025-11-21 → | 0 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32, catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm 0 casual leave days. _Note: The Code gives no casual or sick leave._ |
| sick_leave_days | IN | new_code | 2025-11-21 → | 0 | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32, catalogue, [codes_commencement](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) | assumed from catalogue | OSH Code 2020 s.32: confirm 0 sick leave days. _Note: The Code gives no casual or sick leave._ |
| annual_earned_leave | IN | new_code | 2025-11-21 → | formula (see below) | [osh_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) s.32(1)(v), catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. _Note: DIFFERS: someone who joins after 1 January qualifies after working a quarter of the rest of the year; the formula needs the full number of days._ |
| eligibility_days_worked | IN/MH | old_act | 2025-04-01 → | 240 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.18(3) | primary confirmed | Maharashtra Shops and Establishments Act 2017: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/MH | old_act | 2025-04-01 → | 20 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.18(3) | primary confirmed | Maharashtra Shops and Establishments Act 2017: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/MH | old_act | 2025-04-01 → | 0 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.18(3) | primary confirmed | Maharashtra Shops and Establishments Act 2017: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/MH | old_act | 2025-04-01 → | 45 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.18(5) | primary confirmed | Maharashtra Shops and Establishments Act 2017: confirm carry-forward cap 45 days. |
| casual_leave_days | IN/MH | old_act | 2025-04-01 → | 8 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.18(2) | primary confirmed | Maharashtra Shops and Establishments Act 2017: confirm 8 casual leave days. |
| sick_leave_days | IN/MH | old_act | 2025-04-01 → | 0 | [mh_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) s.18, model_knowledge | assumed from catalogue | Maharashtra Shops and Establishments Act 2017: confirm 0 sick leave days. _Note: The Act gives no sick leave._ |
| annual_earned_leave | IN/MH | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/GJ | old_act | 2025-04-01 → | 240 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.18(4) | primary confirmed | Gujarat Shops and Establishments Act 2019: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/GJ | old_act | 2025-04-01 → | 20 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.18(4) | primary confirmed | Gujarat Shops and Establishments Act 2019: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/GJ | old_act | 2025-04-01 → | 0 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.18(4) | primary confirmed | Gujarat Shops and Establishments Act 2019: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/GJ | old_act | 2025-04-01 → | 63 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.18(5) | primary confirmed | Gujarat Shops and Establishments Act 2019: confirm carry-forward cap 63 days. |
| casual_leave_days | IN/GJ | old_act | 2025-04-01 → | 7 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.18(2) | primary confirmed | Gujarat Shops and Establishments Act 2019: confirm 7 casual leave days. |
| sick_leave_days | IN/GJ | old_act | 2025-04-01 → | 0 | [gj_shops_act](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) s.18(3), model_knowledge | assumed from catalogue | Gujarat Shops and Establishments Act 2019: confirm 0 sick leave days. _Note: DIFFERS: 7 days of leave on medical grounds a year._ |
| annual_earned_leave | IN/GJ | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/KA | old_act | 2025-04-01 → | 240 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.15(1), model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm earned leave needs 240 days worked. _Note: DIFFERS: no number of days has to be worked before leave is earned._ |
| work_days_per_leave_day | IN/KA | old_act | 2025-04-01 → | 20 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.15(1) | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm 1 day per 20 days worked. |
| fixed_annual_days | IN/KA | old_act | 2025-04-01 → | 0 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.15(1) | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/KA | old_act | 2025-04-01 → | 30 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.15(7), proviso, model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm carry-forward cap 30 days. _Note: DIFFERS: 45 days may be carried forward._ |
| casual_leave_days | IN/KA | old_act | 2025-04-01 → | 0 | model_knowledge | assumed from catalogue | Karnataka Shops and Commercial Establishments Act 1961: confirm 0 casual leave days. |
| sick_leave_days | IN/KA | old_act | 2025-04-01 → | 12 | [ka_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) s.15(3) | primary confirmed | Karnataka Shops and Commercial Establishments Act 1961: confirm 12 sick leave days. |
| annual_earned_leave | IN/KA | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/TN | old_act | 2025-04-01 → | 0 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.25(1)-(2) | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm earned leave needs 0 days worked. |
| work_days_per_leave_day | IN/TN | old_act | 2025-04-01 → | 0 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.25(1)-(2) | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm earned leave is a fixed entitlement, not accrual per days worked. |
| fixed_annual_days | IN/TN | old_act | 2025-04-01 → | 12 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.25(1)-(2) | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm fixed entitlement 12 days. |
| carry_forward_cap | IN/TN | old_act | 2025-04-01 → | 24 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.25(1), proviso, model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm carry-forward cap 24 days. _Note: DIFFERS: leave accumulates up to 45 days._ |
| casual_leave_days | IN/TN | old_act | 2025-04-01 → | 12 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.25(1)-(2) | primary confirmed | Tamil Nadu Shops and Establishments Act 1947: confirm 12 casual leave days. |
| sick_leave_days | IN/TN | old_act | 2025-04-01 → | 0 | [tn_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) s.25(2)(a), model_knowledge | assumed from catalogue | Tamil Nadu Shops and Establishments Act 1947: confirm 0 sick leave days. _Note: DIFFERS: 12 days of sick leave a year, beside 12 days of casual leave._ |
| annual_earned_leave | IN/TN | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/DL | old_act | 2025-04-01 → | 0 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.22(1) | primary confirmed | Delhi Shops and Establishments Act 1954: confirm earned leave needs 0 days worked. _Note: One entitlement of 12 days covers sickness and casual leave._ |
| work_days_per_leave_day | IN/DL | old_act | 2025-04-01 → | 0 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.22(1) | primary confirmed | Delhi Shops and Establishments Act 1954: confirm earned leave is a fixed entitlement, not accrual per days worked. _Note: One entitlement of 12 days covers sickness and casual leave._ |
| fixed_annual_days | IN/DL | old_act | 2025-04-01 → | 15 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.22(1) | primary confirmed | Delhi Shops and Establishments Act 1954: confirm fixed entitlement 15 days. _Note: One entitlement of 12 days covers sickness and casual leave._ |
| carry_forward_cap | IN/DL | old_act | 2025-04-01 → | 45 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.22(1A)(i) | primary confirmed | Delhi Shops and Establishments Act 1954: confirm carry-forward cap 45 days. |
| casual_leave_days | IN/DL | old_act | 2025-04-01 → | 12 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.22(1) | primary confirmed | Delhi Shops and Establishments Act 1954: confirm 12 casual leave days. _Note: One entitlement of 12 days covers sickness and casual leave._ |
| sick_leave_days | IN/DL | old_act | 2025-04-01 → | 0 | [dl_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) s.22(1) | primary confirmed | Delhi Shops and Establishments Act 1954: confirm 0 sick leave days. _Note: One entitlement of 12 days covers sickness and casual leave._ |
| annual_earned_leave | IN/DL | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: accrual per days worked after eligibility, or fixed days after 12 months. |
| eligibility_days_worked | IN/RJ | old_act | 2025-04-01 → | 240 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.14(1) | primary confirmed | Rajasthan Shops and Commercial Establishments Act 1958: confirm earned leave needs 240 days worked. |
| work_days_per_leave_day | IN/RJ | old_act | 2025-04-01 → | 20 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.14(1)(i), model_knowledge | assumed from catalogue | Rajasthan Shops and Commercial Establishments Act 1958: confirm 1 day per 20 days worked. _Note: DIFFERS: an adult earns one day for every 12 days worked, not 20._ |
| fixed_annual_days | IN/RJ | old_act | 2025-04-01 → | 0 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.14(1) | primary confirmed | Rajasthan Shops and Commercial Establishments Act 1958: confirm fixed entitlement 0 days. |
| carry_forward_cap | IN/RJ | old_act | 2025-04-01 → | 30 | [rj_shops_act](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) s.14(5), proviso | primary confirmed | Rajasthan Shops and Commercial Establishments Act 1958: confirm carry-forward cap 30 days. |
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
| min_paid_holidays | IN/KA |  | 2025-04-01 → | 10 | [ka_holidays_act](https://indiacode.gov.in/server/api/core/bitstreams/bf38288d-0969-4752-81e3-977ec73d0e16/content) s.3(1) and proviso | primary confirmed | Confirm 10 holidays a year under amended s.3 and whether it covers office staff of the company. |
| holiday_wage_multiplier | IN/KA |  | 2025-04-01 → | 2 | [ka_holidays_act](https://indiacode.gov.in/server/api/core/bitstreams/bf38288d-0969-4752-81e3-977ec73d0e16/content) s.5(2) | primary confirmed | Confirm s.5(2): twice the wages at the employee’s option. |
| substitute_holiday_allowed | IN/KA |  | 2025-04-01 → | yes | [ka_holidays_act](https://indiacode.gov.in/server/api/core/bitstreams/bf38288d-0969-4752-81e3-977ec73d0e16/content) s.5(2) | primary confirmed | Confirm s.5(2) option of wages plus substituted holiday. |
| comp_off_validity_days | IN/KA |  | 2025-04-01 → | 30 | policy, [nfh_ka](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) | assumed from catalogue | Policy: no statutory time limit found for the substituted holiday; 30 days proposed. |
| extra_pay | IN/KA |  | 2025-04-01 → | formula (see below) | policy | assumed from catalogue | Confirm that a monthly-salaried employee already paid for the holiday gets (multiplier − 1) × day’s wage extra, or nothing extra when a substituted holiday is taken. |

Formula — extra_pay: IN 2025-04-01 →; extra_pay: IN/KA 2025-04-01 →:

```
if(substitute_taken and holiday_work.substitute_holiday_allowed, ₹0, round_rupee(daily_wage * holidays_worked * (holiday_work.holiday_wage_multiplier - 1)))
```

### `bonus` — Statutory bonus (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| eligibility_wage_ceiling | IN | old_act | 2025-04-01 → | ₹21,000 | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.2(13) | primary confirmed | Confirm ₹21,000 (PB Act s.2(13)). |
| calculation_ceiling | IN | old_act | 2025-04-01 → | ₹7,000 | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.12 | primary confirmed | Confirm ₹7,000 or the scheduled-employment minimum wage, whichever higher (PB Act s.12). |
| minimum_rate | IN | old_act | 2025-04-01 → | 8.33% | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.10 | primary confirmed | Confirm PB Act s.10: minimum 8.33% or ₹100. |
| maximum_rate | IN | old_act | 2025-04-01 → | 20% | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.11 | primary confirmed | Confirm maximum 20% (PB Act s.11). |
| minimum_amount | IN | old_act | 2025-04-01 → | ₹100 | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.10 | primary confirmed | Confirm ₹100 minimum bonus (₹60 for employees under 15 not modelled). |
| minimum_days_worked | IN | old_act | 2025-04-01 → | 30 | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.8 | primary confirmed | Confirm at least 30 working days in the accounting year. |
| payment_within_months | IN | old_act | 2025-04-01 → | 8 | [bonus_act_1965](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) s.19 | primary confirmed | Confirm payment within 8 months of the accounting year end. |
| monthly_bonus_wage | IN | old_act | 2025-04-01 → | formula (see below) | catalogue, [bonus_notifications](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) | assumed from catalogue | Confirm eligibility is tested month by month and the month’s bonus wage is capped at max(calculation ceiling, minimum wage). |
| annual_bonus | IN | old_act | 2025-04-01 → | components: rate_applied, bonus (see below) | catalogue | assumed from catalogue | Confirm: declared rate clamped to 8.33–20%, rounded to the rupee, at least ₹100, only with 30+ days worked. |
| eligibility_wage_ceiling | IN | new_code | 2025-11-21 → | ₹21,000 | [so_4711](https://egazette.gov.in/WriteReadData/2026/275747.pdf) paras 1 and 2 | primary confirmed | Confirm the eligibility ceiling and that the appropriate government for the company’s establishments (state) has notified the same amount. _Note: A central notification: for a private establishment the appropriate government is usually the State._ |
| calculation_ceiling | IN | new_code | 2025-11-21 → | ₹7,000 | [so_4710](https://egazette.gov.in/WriteReadData/2026/275741.pdf) paras 1 and 2 | primary confirmed | Confirm ₹7,000 or the applicable minimum wage, whichever higher (secondary sources differ on “Central Government’s” vs “applicable” minimum wage). _Note: A central notification: for a private establishment the appropriate government is usually the State._ |
| minimum_rate | IN | new_code | 2025-11-21 → | 8.33% | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.26(1) | primary confirmed | Confirm Code on Wages s.26: minimum 8.33% or ₹100. |
| maximum_rate | IN | new_code | 2025-11-21 → | 20% | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.26(3) | primary confirmed | Confirm maximum 20% (Code on Wages s.26). |
| minimum_amount | IN | new_code | 2025-11-21 → | ₹100 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.26(1) | primary confirmed | Confirm ₹100 minimum bonus (₹60 for employees under 15 not modelled). |
| minimum_days_worked | IN | new_code | 2025-11-21 → | 30 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.26(1) | primary confirmed | Confirm at least 30 working days in the accounting year. |
| payment_within_months | IN | new_code | 2025-11-21 → | 8 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.39(1) | primary confirmed | Confirm payment within 8 months of the accounting year end. |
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
| days_wages_per_year | IN | old_act | 2025-04-01 → | 15 | [gratuity_act_1972](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) s.4(2) | primary confirmed | Confirm 15 days’ wages per year of service. |
| days_divisor | IN | old_act | 2025-04-01 → | 26 | [gratuity_act_1972](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) s.4(2) | primary confirmed | Confirm 26 as the divisor for monthly-rated staff. |
| minimum_service_years | IN | old_act | 2025-04-01 → | 5 | [gratuity_act_1972](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) s.4(1) | primary confirmed | Confirm 5 years’ continuous service (not for death/disablement), incl. the 4 years 240 days reading. |
| fixed_term_minimum_service_years | IN | old_act | 2025-04-01 → | 5 | [gratuity_act_1972](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) s.4(1) | primary confirmed | Confirm fixed-term staff needed 5 years under the PG Act. |
| fixed_term_pro_rata | IN | old_act | 2025-04-01 → | no | model_knowledge | assumed from catalogue | Confirm no pro-rata gratuity before the Code. |
| part_year_months | IN | old_act | 2025-04-01 → | 6 | [gratuity_act_1972](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) s.4(2) | primary confirmed | Confirm a part year above 6 months counts as a full year. |
| ceiling | IN | old_act | 2025-04-01 → | ₹20,00,000 | [gratuity_ceiling](https://hellobanker.in/?p=87268) | secondary only | Confirm the ₹20 lakh ceiling (S.O. of 29 Mar 2018 under PG Act; MoLE letter 3 Aug 2026 reportedly says it continues under the SS Code). _Note: No fresh ceiling notification under SS Code s.53 found._ |
| payment_within_days | IN | old_act | 2025-04-01 → | 30 | [gratuity_act_1972](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) s.7(3) | primary confirmed | Confirm payment within 30 days of becoming payable. |
| amount | IN | old_act | 2025-04-01 → | components: service_years, eligible, countable_years, gratuity (see below) | catalogue | assumed from catalogue | Confirm formula: last wage × 15 / 26 × years counted, nearest rupee, capped; fixed-term staff counted by exact service under the Code. |
| days_wages_per_year | IN | new_code | 2025-11-21 → | 15 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.53(2) and Explanation 3 | primary confirmed | Confirm 15 days’ wages per year of service. |
| days_divisor | IN | new_code | 2025-11-21 → | 26 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.53(2) and Explanation 3 | primary confirmed | Confirm 26 as the divisor for monthly-rated staff. |
| minimum_service_years | IN | new_code | 2025-11-21 → | 5 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.53(1) | primary confirmed | Confirm 5 years’ continuous service (not for death/disablement), incl. the 4 years 240 days reading. |
| fixed_term_minimum_service_years | IN | new_code | 2025-11-21 → | 1 | [ir_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Industrial%20Relations%20Code,%202020.pdf) s.2(o)(c), [ss_central_rules](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) r.33(1)(a), second proviso | primary confirmed | Confirm fixed-term employees qualify after 1 year. |
| fixed_term_pro_rata | IN | new_code | 2025-11-21 → | yes | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.53(2), last proviso | primary confirmed | Confirm “pro rata” means exact service (years + months/12) rather than the >6-month round-up. _Note: The Act says pro rata; Central Rules r.33(1)(a) rounds a part year over six months up. To confirm._ |
| part_year_months | IN | new_code | 2025-11-21 → | 6 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.53(2) and Explanation 3 | primary confirmed | Confirm a part year above 6 months counts as a full year. |
| ceiling | IN | new_code | 2025-11-21 → | ₹20,00,000 | [gratuity_ceiling](https://hellobanker.in/?p=87268) | secondary only | Confirm the ₹20 lakh ceiling (S.O. of 29 Mar 2018 under PG Act; MoLE letter 3 Aug 2026 reportedly says it continues under the SS Code). _Note: No fresh ceiling notification under SS Code s.53 found._ |
| payment_within_days | IN | new_code | 2025-11-21 → | 30 | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.56(3) | primary confirmed | Confirm payment within 30 days of becoming payable. |
| amount | IN | new_code | 2025-11-21 → | components: service_years, eligible, countable_years, gratuity (see below) | [ss_code](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) s.53(2), last proviso, catalogue | assumed from catalogue | Confirm formula: last wage × 15 / 26 × years counted, nearest rupee, capped; fixed-term staff counted by exact service under the Code. _Note: DIFFERS: the formula rounds the years of a deceased employee; the Code pays a deceased employee pro rata._ |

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
| law | IN |  | 2025-04-01 → 2026-03-31 | “it_act_1961” | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm. |
| tax_year | IN |  | 2025-04-01 → 2026-03-31 | “2025-26” | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm. |
| new_regime_section | IN |  | 2025-04-01 → 2026-03-31 | “115BAC” | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm. |
| rebate_section | IN |  | 2025-04-01 → 2026-03-31 | “87A” | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm. |
| salary_tds_section | IN |  | 2025-04-01 → 2026-03-31 | “192” | [it_act_1961_s192](https://wm.incometaxindia.gov.in/w/section-192-65) s.192(1) | primary confirmed | Confirm. |
| new_slabs | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹4,00,000: 0%; ≤ ₹8,00,000: 5%; ≤ ₹12,00,000: 10%; ≤ ₹16,00,000: 15%; ≤ ₹20,00,000: 20%; ≤ ₹24,00,000: 25%; above: 30% [progressive] | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm new-regime slabs: nil to ₹4 lakh, then 5/10/15/20/25% per ₹4 lakh, 30% above ₹24 lakh. |
| old_slabs_below_60 | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹2,50,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm old-regime slabs below 60: nil to ₹2.5 lakh, 5% to ₹5 lakh, 20% to ₹10 lakh, 30% above. |
| old_slabs_60_to_79 | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹3,00,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm old-regime slabs 60–79: nil to ₹3 lakh. |
| old_slabs_80_plus | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹5,00,000: 0%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm old-regime slabs 80+: nil to ₹5 lakh. |
| new_standard_deduction | IN |  | 2025-04-01 → 2026-03-31 | ₹75,000 | [it_act_1961_s16](https://wm.incometaxindia.gov.in/w/section-16-64) s.16(ia) and (iii) | primary confirmed | Confirm standard deduction ₹75,000 (new regime) / ₹50,000 (old regime) under s.16(ia) for FY 2025-26. |
| old_standard_deduction | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | [it_act_1961_s16](https://wm.incometaxindia.gov.in/w/section-16-64) s.16(ia) and (iii) | primary confirmed | Confirm standard deduction ₹75,000 (new regime) / ₹50,000 (old regime) under s.16(ia) for FY 2025-26. |
| new_rebate_income_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹12,00,000 | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm rebate limit ₹12 lakh (new regime). |
| new_rebate_max | IN |  | 2025-04-01 → 2026-03-31 | ₹60,000 | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm rebate up to ₹60,000 (new regime). |
| new_rebate_marginal_relief | IN |  | 2025-04-01 → 2026-03-31 | yes | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm marginal relief: tax above the rebate limit never exceeds income above the limit (new regime). |
| old_rebate_income_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹5,00,000 | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm rebate limit ₹5 lakh (old regime). |
| old_rebate_max | IN |  | 2025-04-01 → 2026-03-31 | ₹12,500 | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm rebate up to ₹12,500 (old regime). |
| new_surcharge_rates | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; above: 25% | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm new-regime surcharge: 10% above ₹50 lakh, 15% above ₹1 crore, 25% above ₹2 crore (capped at 25%). |
| new_surcharge_floor | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; above: ₹2,00,00,000 | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Derived: lower threshold of each new-regime surcharge band (must match new_surcharge_rates). |
| old_surcharge_rates | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; ≤ ₹5,00,00,000: 25%; above: 37% | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm old-regime surcharge: 10% / 15% / 25% / 37% above ₹50 lakh / ₹1 crore / ₹2 crore / ₹5 crore. |
| old_surcharge_floor | IN |  | 2025-04-01 → 2026-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; ≤ ₹5,00,00,000: ₹2,00,00,000; above: ₹5,00,00,000 | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Derived: lower threshold of each old-regime surcharge band (must match old_surcharge_rates). |
| cess_rate | IN |  | 2025-04-01 → 2026-03-31 | 4% | [it_portal_salaried_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) AY 2026-27: slabs, rebate u/s 87A, surcharge and cess | primary confirmed | Confirm 4% health and education cess on tax plus surcharge. |
| income_rounding_step | IN |  | 2025-04-01 → 2026-03-31 | ₹10 | [it_act_1961_s288a](https://wm.incometaxindia.gov.in/w/section-288a-59) s.288A | primary confirmed | Confirm total income is rounded to the nearest ₹10 (s.288A of the 1961 Act / its 2025-Act equivalent). |
| tax_rounding_step | IN |  | 2025-04-01 → 2026-03-31 | ₹10 | [it_act_1961_s288b](https://wm.incometaxindia.gov.in/w/section-288b-59) s.288B | primary confirmed | Confirm tax payable is rounded to the nearest ₹10 (s.288B / 2025-Act equivalent). |
| computation | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, standard_deduction, taxable_income, base_tax, rebate_limit, rebate, tax_after_rebate, surcharge_rate, surcharge_floor, floor_rate, tax_at_floor, surcharge, cess, total_tax (see below) | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1), catalogue | assumed from catalogue | Confirm the order: standard deduction → total income (₹10) → slab tax → rebate (with marginal relief) → surcharge with marginal relief → 4% cess → ₹10 rounding; rebate for residents only. |
| tax_year_start | IN |  | 2025-04-01 → 2026-03-31 | 2025-04-01 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | secondary only | Confirm FY 2025-26 starts 1 Apr 2025. _Note: The e-filing page names AY 2026-27; the FY dates are the previous year under s.3._ |
| tax_year_end | IN |  | 2025-04-01 → 2026-03-31 | 2026-03-31 | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | secondary only | Confirm FY 2025-26 ends 31 Mar 2026. _Note: The e-filing page names AY 2026-27; the FY dates are the previous year under s.3._ |
| default_regime | IN |  | 2025-04-01 → 2026-03-31 | “new” | [it_act_1961_s115bac](https://wm.incometaxindia.gov.in/w/section-115bac-6) s.115BAC(1A), (2) and (6) | primary confirmed | Confirm the new regime (s.115BAC(1A)) applies for TDS unless the employee intimates the old regime. |
| regime_change_until_month | IN |  | 2025-04-01 → 2026-03-31 | 0 | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) | assumed from catalogue | Decide whether an employee may change the regime intimated for TDS during the year, and up to which month (1 = April). Seeded 0 = no change during the year. _Note: Circular 04/2023 asks for the intimation each year; the summaries read do not say whether it may be revised mid-year. Section 192(3) lets the employer adjust for excess or shortfall within the year._ |
| regime_reference | IN |  | 2025-04-01 → 2026-03-31 | “s.115BAC(1A) / (6); CBDT Circular 04/2023” | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) | secondary only | Confirm. |
| hra_section | IN |  | 2025-04-01 → 2026-03-31 | “10(13A), Rule 2A” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm. |
| standard_deduction_section | IN |  | 2025-04-01 → 2026-03-31 | “16(ia)” | [it_act_1961_s16](https://wm.incometaxindia.gov.in/w/section-16-64) s.16(ia) and (iii) | primary confirmed | Confirm. |
| professional_tax_section | IN |  | 2025-04-01 → 2026-03-31 | “16(iii)” | [it_act_1961_s16](https://wm.incometaxindia.gov.in/w/section-16-64) s.16(ia) and (iii), [it_act_1961_s115bac](https://wm.incometaxindia.gov.in/w/section-115bac-6) s.115BAC(1A), (2) and (6) | primary confirmed | Confirm. |
| perquisite_section | IN |  | 2025-04-01 → 2026-03-31 | “17(2)” | [it_section_map](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) | secondary only | Confirm. |
| allowance_exemption_section | IN |  | 2025-04-01 → 2026-03-31 | “10(14)(ii), Rule 2BB” | model_knowledge | assumed from catalogue | Confirm. |
| house_property_section | IN |  | 2025-04-01 → 2026-03-31 | “24(b), 71(3A)” | [it_act_1961_s24](https://wm.incometaxindia.gov.in/w/section-24-64) s.24(b), [it_act_1961_s71](https://wm.incometaxindia.gov.in/w/section-71-64) s.71(3A) | primary confirmed | Confirm (mapping lists 24 only). |
| arrears_relief_section | IN |  | 2025-04-01 → 2026-03-31 | “89” | [it_act_1961_s89](https://wm.incometaxindia.gov.in/w/section-89-64) s.89 | primary confirmed | Confirm. |
| deduction_sections | IN |  | 2025-04-01 → 2026-03-31 | investments: 80C; pension_fund: 80CCC; nps_employee: 80CCD(1); nps_additional: 80CCD(1B); nps_employer: 80CCD(2); health_self: 80D; health_parents: 80D; education_loan_interest: 80E; donations: 80G; deposit_interest: 80TTA / 80TTB | [it_act_1961_s80cce](https://wm.incometaxindia.gov.in/w/section-80cce-20) s.80CCE, [it_act_1961_s80ccd](https://wm.incometaxindia.gov.in/w/section-80ccd-21) s.80CCD(1), (1B) and (2), [it_act_1961_s80d](https://wm.incometaxindia.gov.in/w/section-80d-60) s.80D(2) | primary confirmed | Confirm the 1961 Chapter VI-A section for each head; combined limit under 80CCE. |
| salary_categories | IN |  | 2025-04-01 → 2026-03-31 | basic: basic_salary; da: basic_salary; hra: hra; default other | model_knowledge | assumed from catalogue | Confirm “salary” for the HRA and employer-NPS limits = basic + DA. DA counts only where the terms of employment make it part of retirement benefits, and turnover-based commission also counts; neither distinction is visible from the wage category. |
| hra_rent_excess_share | IN |  | 2025-04-01 → 2026-03-31 | 10% | model_knowledge | assumed from catalogue | Confirm HRA limb: rent paid less 10% of salary. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| hra_metro_share | IN |  | 2025-04-01 → 2026-03-31 | 50% | model_knowledge | assumed from catalogue | Confirm 50% of salary for the listed cities. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| hra_other_share | IN |  | 2025-04-01 → 2026-03-31 | 40% | model_knowledge | assumed from catalogue | Confirm 40% of salary elsewhere. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| hra_city_class | IN |  | 2025-04-01 → 2026-03-31 | delhi: metro; mumbai: metro; kolkata: metro; chennai: metro; default other | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm the 50% cities under Rule 2A for FY 2025-26: Delhi, Mumbai, Kolkata, Chennai only. _Note: KPMG on the 2026 Rules lists the four cities added from 1 Apr 2026, implying these four before._ |
| hra_exempt_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | [it_act_1961_s115bac](https://wm.incometaxindia.gov.in/w/section-115bac-6) s.115BAC(1A), (2) and (6) | primary confirmed | Confirm HRA is not exempt in the new (default) regime. |
| hra_exemption | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, allowed, city_share, limb_received, limb_rent_excess, limb_salary_share, exemption (see below) | [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf), model_knowledge | assumed from catalogue | Confirm HRA exemption = least of HRA received, rent − 10% of salary, 50%/40% of salary, for the months rent is paid, accommodation not owned. The calculator evaluates it per stretch of months with the same rent and city. |
| children_education_monthly | IN |  | 2025-04-01 → 2026-03-31 | ₹100 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹100 per child per month (Rule 2BB, FY 2025-26). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| hostel_monthly | IN |  | 2025-04-01 → 2026-03-31 | ₹300 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹300 per child per month (Rule 2BB, FY 2025-26). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| allowance_children_max | IN |  | 2025-04-01 → 2026-03-31 | 2 | model_knowledge | assumed from catalogue | Confirm children education / hostel allowance is for at most two children. _Note: Rule 2A / 2BB of the 1962 Rules not read in this session._ |
| allowance_exemptions_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm children education and hostel allowances are not exempt in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| allowance_exemptions | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, allowed, eligible_children, education_exempt, hostel_exempt, total (see below) | model_knowledge | assumed from catalogue | Confirm the allowance is exempt up to the monthly amount per child (at most two) for the months received, old regime only. |
| car_perquisite_values | IN |  | 2025-04-01 → 2026-03-31 | employer / up_to_1600cc: ₹1,800; employer / above_1600cc: ₹2,400; employee / up_to_1600cc: ₹600; employee / above_1600cc: ₹900 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm Rule 3 values for FY 2025-26: ₹1,800 / ₹2,400 a month when the employer meets running costs, ₹600 / ₹900 when the employee meets private-use costs. _Note: Values given by KPMG as the “old” 1962-Rules figures. Some secondary sources state ₹5,000 / ₹7,000 already for earlier years; resolve against Rule 3 as amended up to 31 Mar 2026._ |
| driver_perquisite_value | IN |  | 2025-04-01 → 2026-03-31 | ₹900 | [it_rules_2026_kpmg](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) | secondary only | Confirm ₹900 a month for a driver (FY 2025-26). _Note: Income-tax Rules 2026 not read; value from a KPMG summary of the notified Rules._ |
| motor_car_perquisite | IN |  | 2025-04-01 → 2026-03-31 | components: monthly, value (see below) | model_knowledge | assumed from catalogue | Confirm the flat monthly value for a car used partly for private purposes (by engine size and who bears running costs) plus the driver value. Cars used only for official or only for private purposes are not modelled (supply the value as a perquisite input). |
| professional_tax_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | [it_act_1961_s16](https://wm.incometaxindia.gov.in/w/section-16-64) s.16(ia) and (iii), [it_act_1961_s115bac](https://wm.incometaxindia.gov.in/w/section-115bac-6) s.115BAC(1A), (2) and (6) | primary confirmed | Confirm professional tax is not deductible from salary in the new regime. |
| salary_income | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, gross, exemptions, pt_allowed, net_salary (see below) | model_knowledge | assumed from catalogue | Confirm the order: gross salary (all employers) + perquisites − exempt allowances − professional tax (old regime) = salary before the standard deduction (applied in `computation`). |
| self_occupied_interest_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹2,00,000 | [it_act_1961_s24](https://wm.incometaxindia.gov.in/w/section-24-64) s.24(b) | primary confirmed | Confirm ₹2,00,000 limit on interest for self-occupied property. |
| self_occupied_interest_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | [it_act_1961_s115bac](https://wm.incometaxindia.gov.in/w/section-115bac-6) s.115BAC(1A), (2) and (6) | primary confirmed | Confirm no self-occupied interest deduction in the new regime. |
| house_property_loss_setoff_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹2,00,000 | [it_act_1961_s71](https://wm.incometaxindia.gov.in/w/section-71-64) s.71(3A) | primary confirmed | Confirm house-property loss set off against other heads up to ₹2,00,000. |
| house_property_loss_setoff_new_regime | IN |  | 2025-04-01 → 2026-03-31 | no | model_knowledge | assumed from catalogue | Confirm no set-off of house-property loss against other heads in the new regime. _Note: Not read in a 1961-Act source in this session; the 2025 Bill carries the same figure._ |
| house_property | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, interest_allowed, before_setoff, income (see below) | model_knowledge | assumed from catalogue | Confirm: self-occupied interest limited (old regime only); loss set off against other income only up to the limit and never in the new regime. Salary TDS may be reduced only for a house-property loss. |
| combined_investment_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹1,50,000 | [it_act_1961_s80cce](https://wm.incometaxindia.gov.in/w/section-80cce-20) s.80CCE | primary confirmed | Confirm combined ₹1,50,000 limit for investments, pension fund and own NPS contribution. |
| nps_additional_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | [it_act_1961_s80ccd](https://wm.incometaxindia.gov.in/w/section-80ccd-21) s.80CCD(1), (1B) and (2) | primary confirmed | Confirm additional ₹50,000 for own NPS contribution. |
| nps_employer_share_old | IN |  | 2025-04-01 → 2026-03-31 | 10% | [it_act_1961_s80ccd](https://wm.incometaxindia.gov.in/w/section-80ccd-21) s.80CCD(1), (1B) and (2) | primary confirmed | Confirm employer NPS limit 10% of salary (non-government employer, old regime). |
| nps_employer_share_new | IN |  | 2025-04-01 → 2026-03-31 | 14% | [it_act_1961_s80ccd](https://wm.incometaxindia.gov.in/w/section-80ccd-21) s.80CCD(1), (1B) and (2) | primary confirmed | Confirm employer NPS limit 14% of salary in the new regime. |
| health_insurance_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹25,000 | [it_act_1961_s80d](https://wm.incometaxindia.gov.in/w/section-80d-60) s.80D(2) | primary confirmed | Confirm ₹25,000 health insurance limit (self/family; parents separately). |
| health_insurance_senior_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | [it_act_1961_s80d](https://wm.incometaxindia.gov.in/w/section-80d-60) s.80D(2) | primary confirmed | Confirm ₹50,000 where the insured person is a senior citizen. |
| deposit_interest_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹10,000 | [it_act_1961_s80tta](https://wm.incometaxindia.gov.in/w/section-80tta-13) s.80TTA(1) | primary confirmed | Confirm ₹10,000 savings-account interest deduction (non-senior). |
| deposit_interest_senior_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹50,000 | [it_act_1961_s80ttb](https://wm.incometaxindia.gov.in/w/section-80ttb-7) s.80TTB(1) | primary confirmed | Confirm ₹50,000 deposit interest deduction for senior citizens. |
| new_regime_deduction_heads | IN |  | 2025-04-01 → 2026-03-31 | nps_employer: true; default false | [it_act_1961_s115bac](https://wm.incometaxindia.gov.in/w/section-115bac-6) s.115BAC(1A), (2) and (6) | primary confirmed | Confirm the only deduction head (of those modelled) allowed in the new regime is the employer NPS contribution. |
| deductions | IN |  | 2025-04-01 → 2026-03-31 | components: is_new, is_senior, eligible_investments, eligible_pension_fund, eligible_nps_employee, eligible_nps_additional, eligible_nps_employer, eligible_health_self, eligible_health_parents, eligible_education_loan_interest, eligible_donations, eligible_deposit_interest, combined_allowed, allowed_investments, allowed_pension_fund, allowed_nps_employee, allowed_nps_additional, nps_employer_limit, allowed_nps_employer, allowed_health_self, allowed_health_parents, allowed_education_loan_interest, allowed_donations, allowed_deposit_interest, total (see below) | [it_act_1961_s80ccd](https://wm.incometaxindia.gov.in/w/section-80ccd-21) s.80CCD(1), (1B) and (2), model_knowledge | assumed from catalogue | Confirm per-head and combined limits and that the employee claim, not the employer, decides the split inside the combined limit. Donations are taken at the qualifying amount declared (fund-wise limits and the 10% cap are not modelled); deposit interest is savings-account interest below 60 and all deposit interest from 60. _Note: DIFFERS: the formula has no 10 %-of-salary limit on the employee's own NPS contribution (s.80CCD(1) of 1961; Schedule XV para 1(y) of 2025)._ |
| tds_period_rounding | IN |  | 2025-04-01 → 2026-03-31 | formula (see below) | [it_act_1961_s288b](https://wm.incometaxindia.gov.in/w/section-288b-59) s.288B, model_knowledge | assumed from catalogue | Confirm each period’s TDS is rounded to the nearest rupee. _Note: s.288B rounds any amount payable to ₹10; the seeded rounding of one period’s TDS is ₹1._ |
| law | IN |  | 2026-04-01 → 2027-03-31 | “it_act_2025” | [it_act_2025_s1](https://wm.incometaxindia.gov.in/w/section-1-269) s.1(3) | primary confirmed | Confirm. |
| tax_year | IN |  | 2026-04-01 → 2027-03-31 | “2026-27” | [it_act_2025_s3](https://wm.incometaxindia.gov.in/w/section-3-258) s.3(1) | primary confirmed | Confirm. |
| new_regime_section | IN |  | 2026-04-01 → 2027-03-31 | “202” | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm s.202 is the default (new) regime section. |
| rebate_section | IN |  | 2026-04-01 → 2027-03-31 | “156” | [it_act_2025_s156](https://wm.incometaxindia.gov.in/w/section-156-84) s.156 | primary confirmed | Confirm the rebate section number in the 2025 Act. |
| salary_tds_section | IN |  | 2026-04-01 → 2027-03-31 | “392” | [it_act_2025_s392](https://wm.incometaxindia.gov.in/w/section-392-5) s.392(1) | primary confirmed | Confirm s.392 (salary TDS). |
| new_slabs | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹4,00,000: 0%; ≤ ₹8,00,000: 5%; ≤ ₹12,00,000: 10%; ≤ ₹16,00,000: 15%; ≤ ₹20,00,000: 20%; ≤ ₹24,00,000: 25%; above: 30% [progressive] | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202, [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) s.202 slabs | primary confirmed | Confirm new-regime slabs: nil to ₹4 lakh, then 5/10/15/20/25% per ₹4 lakh, 30% above ₹24 lakh. |
| old_slabs_below_60 | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹2,50,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Confirm old-regime slabs below 60: nil to ₹2.5 lakh, 5% to ₹5 lakh, 20% to ₹10 lakh, 30% above. |
| old_slabs_60_to_79 | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹3,00,000: 0%; ≤ ₹5,00,000: 5%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Confirm old-regime slabs 60–79: nil to ₹3 lakh. |
| old_slabs_80_plus | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹5,00,000: 0%; ≤ ₹10,00,000: 20%; above: 30% [progressive] | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Confirm old-regime slabs 80+: nil to ₹5 lakh. |
| new_standard_deduction | IN |  | 2026-04-01 → 2027-03-31 | ₹75,000 | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table | primary confirmed | Confirm standard deduction ₹75,000 where tax is computed under s.202(1), else ₹50,000. |
| old_standard_deduction | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table | primary confirmed | Confirm standard deduction ₹75,000 where tax is computed under s.202(1), else ₹50,000. |
| new_rebate_income_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹12,00,000 | [it_act_2025_s156](https://wm.incometaxindia.gov.in/w/section-156-84) s.156 | primary confirmed | Confirm rebate limit ₹12 lakh (new regime). |
| new_rebate_max | IN |  | 2026-04-01 → 2027-03-31 | ₹60,000 | [it_act_2025_s156](https://wm.incometaxindia.gov.in/w/section-156-84) s.156 | primary confirmed | Confirm rebate up to ₹60,000 (new regime). |
| new_rebate_marginal_relief | IN |  | 2026-04-01 → 2027-03-31 | yes | [it_act_2025_s156](https://wm.incometaxindia.gov.in/w/section-156-84) s.156 | primary confirmed | Confirm marginal relief: tax above the rebate limit never exceeds income above the limit (new regime). |
| old_rebate_income_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹5,00,000 | [it_act_2025_s156](https://wm.incometaxindia.gov.in/w/section-156-84) s.156 | primary confirmed | Confirm rebate limit ₹5 lakh (old regime). |
| old_rebate_max | IN |  | 2026-04-01 → 2027-03-31 | ₹12,500 | [it_act_2025_s156](https://wm.incometaxindia.gov.in/w/section-156-84) s.156 | primary confirmed | Confirm rebate up to ₹12,500 (old regime). |
| new_surcharge_rates | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; above: 25% | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Confirm new-regime surcharge: 10% above ₹50 lakh, 15% above ₹1 crore, 25% above ₹2 crore (capped at 25%). |
| new_surcharge_floor | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; above: ₹2,00,00,000 | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Derived: lower threshold of each new-regime surcharge band (must match new_surcharge_rates). |
| old_surcharge_rates | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: 0%; ≤ ₹1,00,00,000: 10%; ≤ ₹2,00,00,000: 15%; ≤ ₹5,00,00,000: 25%; above: 37% | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Confirm old-regime surcharge: 10% / 15% / 25% / 37% above ₹50 lakh / ₹1 crore / ₹2 crore / ₹5 crore. |
| old_surcharge_floor | IN |  | 2026-04-01 → 2027-03-31 | ≤ ₹50,00,000: ₹0; ≤ ₹1,00,00,000: ₹50,00,000; ≤ ₹2,00,00,000: ₹1,00,00,000; ≤ ₹5,00,00,000: ₹2,00,00,000; above: ₹5,00,00,000 | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Derived: lower threshold of each old-regime surcharge band (must match old_surcharge_rates). |
| cess_rate | IN |  | 2026-04-01 → 2027-03-31 | 4% | [it_dept_rates_2026](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) slabs, surcharge, marginal relief and cess | primary confirmed | Confirm 4% health and education cess on tax plus surcharge. |
| income_rounding_step | IN |  | 2026-04-01 → 2027-03-31 | ₹10 | [it_act_2025_s516](https://wm.incometaxindia.gov.in/w/section-516-1) s.516 | primary confirmed | Confirm total income is rounded to the nearest ₹10 (s.288A of the 1961 Act / its 2025-Act equivalent). |
| tax_rounding_step | IN |  | 2026-04-01 → 2027-03-31 | ₹10 | [it_act_2025_s516](https://wm.incometaxindia.gov.in/w/section-516-1) s.516 | primary confirmed | Confirm tax payable is rounded to the nearest ₹10 (s.288B / 2025-Act equivalent). |
| computation | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, standard_deduction, taxable_income, base_tax, rebate_limit, rebate, tax_after_rebate, surcharge_rate, surcharge_floor, floor_rate, tax_at_floor, surcharge, cess, total_tax (see below) | [it_portal_ay2627](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1), catalogue | assumed from catalogue | Confirm the order: standard deduction → total income (₹10) → slab tax → rebate (with marginal relief) → surcharge with marginal relief → 4% cess → ₹10 rounding; rebate for residents only. |
| tax_year_start | IN |  | 2026-04-01 → 2027-03-31 | 2026-04-01 | [it_act_2025_s3](https://wm.incometaxindia.gov.in/w/section-3-258) s.3(1) | primary confirmed | Confirm tax year 2026-27 starts 1 Apr 2026 (s.3). |
| tax_year_end | IN |  | 2026-04-01 → 2027-03-31 | 2027-03-31 | [it_act_2025_s3](https://wm.incometaxindia.gov.in/w/section-3-258) s.3(1) | primary confirmed | Confirm tax year 2026-27 ends 31 Mar 2027 (s.3). |
| default_regime | IN |  | 2026-04-01 → 2027-03-31 | “new” | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm s.202(1) applies unless the option under s.202(4) is exercised. |
| regime_change_until_month | IN |  | 2026-04-01 → 2027-03-31 | 0 | [it_circular_04_2023](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt), [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Decide whether a change of regime for TDS is accepted during the year and up to which month (1 = April). Seeded 0 = no change. _Note: No 2025-Act circular on employee intimation located; Circular 04/2023 was issued under the 1961 Act. s.392(5)(c) lets the employer adjust for excess or shortfall within the year._ |
| regime_reference | IN |  | 2026-04-01 → 2027-03-31 | “s.202(1) / 202(4)” | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm, and name the CBDT instruction on intimation under the 2025 Act if any. |
| hra_section | IN |  | 2026-04-01 → 2027-03-31 | “Schedule III Sl. No. 11 (s.11)” | [it_act_2025_sch3](https://wm.incometaxindia.gov.in/w/schedule-iii-6) Schedule III, Table Sl. No. 11 and 13 | primary confirmed | Confirm, and the rule that prescribes the limits (secondary sources: rule 279). |
| standard_deduction_section | IN |  | 2026-04-01 → 2027-03-31 | “19(1) Table Sl. No. 2” | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table | primary confirmed | Confirm. |
| professional_tax_section | IN |  | 2026-04-01 → 2027-03-31 | “19(1) Table Sl. No. 1” | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table | primary confirmed | Confirm. |
| perquisite_section | IN |  | 2026-04-01 → 2027-03-31 | “17” | [it_act_2025_s17](https://wm.incometaxindia.gov.in/w/section-17-218) s.17(1) | primary confirmed | Confirm. |
| allowance_exemption_section | IN |  | 2026-04-01 → 2027-03-31 | “Schedule III Sl. No. 13 (s.11)” | [it_act_2025_sch3](https://wm.incometaxindia.gov.in/w/schedule-iii-6) Schedule III, Table Sl. No. 11 and 13 | primary confirmed | Confirm children education / hostel allowance falls under Sl. No. 13 (allowances for personal expenses, as prescribed). |
| house_property_section | IN |  | 2026-04-01 → 2027-03-31 | “22(2), 109(1)(b)” | [it_act_2025_s22](https://wm.incometaxindia.gov.in/w/section-22-211) s.22(2), [it_act_2025_s109](https://wm.incometaxindia.gov.in/w/section-109-98) s.109(1)(b) | primary confirmed | Confirm. |
| arrears_relief_section | IN |  | 2026-04-01 → 2027-03-31 | “157” | [it_act_2025_s157](https://wm.incometaxindia.gov.in/w/section-157-85) s.157(1) | primary confirmed | Confirm. |
| deduction_sections | IN |  | 2026-04-01 → 2027-03-31 | investments: 123 (Schedule XV); pension_fund: 123 (Schedule XV); nps_employee: 123 (Schedule XV); nps_additional: 124(3); nps_employer: 124(1)–(2); health_self: 126; health_parents: 126; education_loan_interest: 129; donations: 133; deposit_interest: 153 | [it_act_2025_s123](https://wm.incometaxindia.gov.in/w/section-123-92) s.123, [it_act_2025_s124](https://wm.incometaxindia.gov.in/w/section-124-94) s.124, [it_act_2025_schxv](https://wm.incometaxindia.gov.in/w/schedule-xv-3) Schedule XV para 1(x) and (y) | primary confirmed | Confirm each head’s 2025-Act section. |
| salary_categories | IN |  | 2026-04-01 → 2027-03-31 | basic: basic_salary; da: basic_salary; hra: hra; default other | model_knowledge | assumed from catalogue | Confirm “salary” for the HRA and employer-NPS limits = basic + DA. DA counts only where the terms of employment make it part of retirement benefits, and turnover-based commission also counts; neither distinction is visible from the wage category. |
| hra_rent_excess_share | IN |  | 2026-04-01 → 2027-03-31 | 10% | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.279 | primary confirmed | Confirm HRA limb: rent paid less 10% of salary. |
| hra_metro_share | IN |  | 2026-04-01 → 2027-03-31 | 50% | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.279 | primary confirmed | Confirm 50% of salary for the listed cities. |
| hra_other_share | IN |  | 2026-04-01 → 2027-03-31 | 40% | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.279 | primary confirmed | Confirm 40% of salary elsewhere. |
| hra_city_class | IN |  | 2026-04-01 → 2027-03-31 | ahmedabad: metro; bengaluru: metro; chennai: metro; delhi: metro; hyderabad: metro; kolkata: metro; mumbai: metro; pune: metro; default other | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.279 | primary confirmed | Confirm the 50% cities from 1 Apr 2026: Delhi, Mumbai, Kolkata, Chennai, Ahmedabad, Bengaluru, Hyderabad, Pune; and whether “Delhi” means NCT of Delhi or the city only. |
| hra_exempt_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm HRA is not exempt in the new (default) regime. |
| hra_exemption | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, allowed, city_share, limb_received, limb_rent_excess, limb_salary_share, exemption (see below) | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.279(1), [it_act_2025_sch3](https://wm.incometaxindia.gov.in/w/schedule-iii-6) Schedule III, Table Sl. No. 11 and 13 | primary confirmed | Confirm HRA exemption = least of HRA received, rent − 10% of salary, 50%/40% of salary, for the months rent is paid, accommodation not owned. The calculator evaluates it per stretch of months with the same rent and city. |
| children_education_monthly | IN |  | 2026-04-01 → 2027-03-31 | ₹3,000 | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.280(2), Table | primary confirmed | Confirm ₹3,000 per child per month from 1 Apr 2026. |
| hostel_monthly | IN |  | 2026-04-01 → 2027-03-31 | ₹9,000 | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.280(2), Table | primary confirmed | Confirm ₹9,000 per child per month. |
| allowance_children_max | IN |  | 2026-04-01 → 2027-03-31 | 2 | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.280(2), Table | primary confirmed | Confirm children education / hostel allowance is for at most two children. |
| allowance_exemptions_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202, [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.280(3), [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | secondary only | Confirm children education and hostel allowances are not exempt in the new regime. _Note: r.280(3), read literally, limits the allowances of those who opted OUT under s.202(4), which would deny old-regime staff the child allowances. To confirm._ |
| allowance_exemptions | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, allowed, eligible_children, education_exempt, hostel_exempt, total (see below) | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.280(2), Table, [it_act_2025_sch3](https://wm.incometaxindia.gov.in/w/schedule-iii-6) Schedule III, Table Sl. No. 11 and 13 | primary confirmed | Confirm the allowance is exempt up to the monthly amount per child (at most two) for the months received, old regime only. |
| car_perquisite_values | IN |  | 2026-04-01 → 2027-03-31 | employer / up_to_1600cc: ₹5,000; employer / above_1600cc: ₹7,000; employee / up_to_1600cc: ₹2,000; employee / above_1600cc: ₹3,000 | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.15(3), Table II | primary confirmed | Confirm ₹5,000 / ₹7,000 a month (employer meets running costs; electric cars in the lower band) and ₹2,000 / ₹3,000 (employee meets private-use costs). |
| driver_perquisite_value | IN |  | 2026-04-01 → 2027-03-31 | ₹3,000 | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.15(3), Table II | primary confirmed | Confirm ₹3,000 a month for a driver. |
| motor_car_perquisite | IN |  | 2026-04-01 → 2027-03-31 | components: monthly, value (see below) | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.15(3), Table II | primary confirmed | Confirm the flat monthly value for a car used partly for private purposes (by engine size and who bears running costs) plus the driver value. Cars used only for official or only for private purposes are not modelled (supply the value as a perquisite input). _Note: Covers only a car used partly for private purposes; the other cases of Table II are not modelled._ |
| professional_tax_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm professional tax is not deductible from salary in the new regime. |
| salary_income | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, gross, exemptions, pt_allowed, net_salary (see below) | model_knowledge | assumed from catalogue | Confirm the order: gross salary (all employers) + perquisites − exempt allowances − professional tax (old regime) = salary before the standard deduction (applied in `computation`). |
| self_occupied_interest_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹2,00,000 | [it_act_2025_s22](https://wm.incometaxindia.gov.in/w/section-22-211) s.22(2)(a) | primary confirmed | Confirm ₹2,00,000 limit on interest for self-occupied property. |
| self_occupied_interest_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm no self-occupied interest deduction in the new regime. |
| house_property_loss_setoff_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹2,00,000 | [it_act_2025_s109](https://wm.incometaxindia.gov.in/w/section-109-98) s.109(1)(b) | primary confirmed | Confirm house-property loss set off against other heads up to ₹2,00,000. |
| house_property_loss_setoff_new_regime | IN |  | 2026-04-01 → 2027-03-31 | no | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm no set-off of house-property loss against other heads in the new regime. |
| house_property | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, interest_allowed, before_setoff, income (see below) | model_knowledge | assumed from catalogue | Confirm: self-occupied interest limited (old regime only); loss set off against other income only up to the limit and never in the new regime. Salary TDS may be reduced only for a house-property loss. |
| combined_investment_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹1,50,000 | [it_act_2025_s123](https://wm.incometaxindia.gov.in/w/section-123-92) s.123 | primary confirmed | Confirm combined ₹1,50,000 limit for investments, pension fund and own NPS contribution. |
| nps_additional_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_act_2025_s124](https://wm.incometaxindia.gov.in/w/section-124-94) s.124(1)-(3) | primary confirmed | Confirm additional ₹50,000 for own NPS contribution. |
| nps_employer_share_old | IN |  | 2026-04-01 → 2027-03-31 | 10% | [it_act_2025_s124](https://wm.incometaxindia.gov.in/w/section-124-94) s.124(1)-(3) | primary confirmed | Confirm employer NPS limit 10% of salary (non-government employer, old regime). |
| nps_employer_share_new | IN |  | 2026-04-01 → 2027-03-31 | 14% | [it_act_2025_s124](https://wm.incometaxindia.gov.in/w/section-124-94) s.124(1)-(3) | primary confirmed | Confirm employer NPS limit 14% of salary in the new regime. |
| health_insurance_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹25,000 | [it_act_2025_s126](https://wm.incometaxindia.gov.in/w/section-126-92) s.126(2) and (8) | primary confirmed | Confirm ₹25,000 health insurance limit (self/family; parents separately). |
| health_insurance_senior_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_act_2025_s126](https://wm.incometaxindia.gov.in/w/section-126-92) s.126(2) and (8) | primary confirmed | Confirm ₹50,000 where the insured person is a senior citizen. |
| deposit_interest_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹10,000 | [it_act_2025_s153](https://wm.incometaxindia.gov.in/w/section-153-86) s.153(2) | primary confirmed | Confirm ₹10,000 savings-account interest deduction (non-senior). |
| deposit_interest_senior_limit | IN |  | 2026-04-01 → 2027-03-31 | ₹50,000 | [it_act_2025_s153](https://wm.incometaxindia.gov.in/w/section-153-86) s.153(2) | primary confirmed | Confirm ₹50,000 deposit interest deduction for senior citizens. |
| new_regime_deduction_heads | IN |  | 2026-04-01 → 2027-03-31 | nps_employer: true; default false | [it_act_2025_s202](https://wm.incometaxindia.gov.in/w/section-202-76) s.202 | primary confirmed | Confirm the only deduction head (of those modelled) allowed in the new regime is the employer NPS contribution. |
| deductions | IN |  | 2026-04-01 → 2027-03-31 | components: is_new, is_senior, eligible_investments, eligible_pension_fund, eligible_nps_employee, eligible_nps_additional, eligible_nps_employer, eligible_health_self, eligible_health_parents, eligible_education_loan_interest, eligible_donations, eligible_deposit_interest, combined_allowed, allowed_investments, allowed_pension_fund, allowed_nps_employee, allowed_nps_additional, nps_employer_limit, allowed_nps_employer, allowed_health_self, allowed_health_parents, allowed_education_loan_interest, allowed_donations, allowed_deposit_interest, total (see below) | [it_act_2025_schxv](https://wm.incometaxindia.gov.in/w/schedule-xv-3) Schedule XV para 1(y), model_knowledge | assumed from catalogue | Confirm per-head and combined limits and that the employee claim, not the employer, decides the split inside the combined limit. Donations are taken at the qualifying amount declared (fund-wise limits and the 10% cap are not modelled); deposit interest is savings-account interest below 60 and all deposit interest from 60. _Note: DIFFERS: the formula has no 10 %-of-salary limit on the employee's own NPS contribution (s.80CCD(1) of 1961; Schedule XV para 1(y) of 2025)._ |
| tds_period_rounding | IN |  | 2026-04-01 → 2027-03-31 | formula (see below) | [it_act_2025_s516](https://wm.incometaxindia.gov.in/w/section-516-1) s.516, model_knowledge | assumed from catalogue | Confirm each period’s TDS is rounded to the nearest rupee. _Note: s.516 rounds any amount payable to ₹10; the seeded rounding of one period’s TDS is ₹1._ |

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
| law | IN |  | 2026-04-01 → | “it_act_2025” | [it_act_2025_s1](https://wm.incometaxindia.gov.in/w/section-1-269) s.1(3) | primary confirmed | Confirm. |
| annual_certificate_form | IN |  | 2026-04-01 → | “Form 130” | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.215(1), Table | primary confirmed | Confirm Form 130 (r.215 Income-tax Rules 2026) replaces Form 16 from tax year 2026-27. |
| quarterly_statement_form | IN |  | 2026-04-01 → | “Form 138” | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.219(1), Table | primary confirmed | Confirm Form 138 (r.219) replaces Form 24Q. |
| declaration_form | IN |  | 2026-04-01 → | (empty) | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.205(1), [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Name the Income-tax Rules 2026 form for claims under s.392(5)(b) (replacing Form 12BB). _Note: DIFFERS: seeded blank; the Rules name Form No. 124._ |
| previous_employer_form | IN |  | 2026-04-01 → | (empty) | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) r.204(1), [it_bill_2025_passed](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) | assumed from catalogue | Name the Income-tax Rules 2026 form for particulars under s.392(4)(a)(i) (replacing Form 12B). _Note: DIFFERS: seeded blank; the Rules name Form No. 122._ |
| due | IN |  | 2026-04-01 → | deposit: day 7 +1m (Mar: day 30 +1m); quarterly_statement [Jun, Sep, Dec, Mar]: day 31 +1m (Mar: day 31 +2m); annual_certificate [Mar]: day 15 +3m | [it_rules_2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) rr.215, 218(2) and 219(4) | primary confirmed | Confirm the 2026 Rules keep the same dates (quarterly dates seen in a secondary table; the 7th-of-month deposit only in a payroll vendor flowchart). |

### `statutory_calendar` — Statutory due dates (PF, ESI, bonus)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| due | IN |  | 2025-04-01 → | pf_payment: day 15 +1m; pf_return: day 15 +1m; esi_payment: day 15 +1m; bonus_payment [Mar]: day 30 +8m | [epf_scheme_2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) para 28(3), [esi_regulations_2026](https://egazette.gov.in/WriteReadData/2026/278125.pdf) reg. 19, [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.39(1), bonus | primary confirmed | Confirm PF/ECR and ESI by the 15th of the next month under the SS Code schemes and rules, and bonus by 30 November for a March year end. _Note: Within 15 days of the month end for PF and ESI, 8 months for bonus; the 1952 Scheme, the Bonus Act (s.19) and ESIC’s page give the same before these._ |

### `wage_payment` — Payment of wages (regime-aware)

| Field | Scope | Regime | Effective | Seeded value | Source | Confidence | Reviewer must confirm |
|---|---|---|---|---|---|---|---|
| pay_by_day | IN | old_act | 2025-04-01 → | 7 | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.5(1) | primary confirmed | Confirm s.5(1): before the 7th day (fewer than 1,000 persons). |
| large_establishment_threshold | IN | old_act | 2025-04-01 → | 1000 | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.5(1) | primary confirmed | Confirm 1,000 persons threshold. |
| large_establishment_pay_by_day | IN | old_act | 2025-04-01 → | 10 | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.5(1) | primary confirmed | Confirm before the 10th day for 1,000+ persons. |
| final_settlement_working_days | IN | old_act | 2025-04-01 → | 2 | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.5(2) | primary confirmed | Confirm s.5(2): on termination by the employer, before the end of the second working day. |
| final_settlement_on_resignation | IN | old_act | 2025-04-01 → | no | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.5(2) | primary confirmed | Confirm the PW Act deadline did not cover resignation (state S&E Acts may set one — not modelled). |
| deduction_cap_share | IN | old_act | 2025-04-01 → | 50% | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.7(3) | primary confirmed | Confirm total deductions ≤ 50% of wages (s.7(3)). |
| deduction_cap_share_with_cooperative | IN | old_act | 2025-04-01 → | 75% | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.7(3) | primary confirmed | Confirm 75% where deductions include co-operative society payments. |
| coverage_wage_ceiling | IN | old_act | 2025-04-01 → | ₹24,000 | [wages_act_1936](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) s.1(6) | primary confirmed | Confirm the PW Act applied to wages up to ₹24,000 a month (2017 notification). |
| max_deductions | IN | old_act | 2025-04-01 → | formula (see below) | catalogue | assumed from catalogue | Formula only: wages × cap share, rounded down to the rupee (rounding is a WP-31 choice). |
| pay_by_day | IN | new_code | 2025-11-21 → | 7 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.17(1)(iv) | primary confirmed | Confirm s.17(1)(iii): monthly wages before the 7th day of the next month. |
| large_establishment_threshold | IN | new_code | 2025-11-21 → | 0 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.17(1)(iv) | primary confirmed | Confirm the Code has no larger-establishment exception. |
| large_establishment_pay_by_day | IN | new_code | 2025-11-21 → | 7 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.17(1)(iv) | primary confirmed | Unused (no exception). |
| final_settlement_working_days | IN | new_code | 2025-11-21 → | 2 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.17(2) | primary confirmed | Confirm s.17(2): within two working days of removal, dismissal, retrenchment, resignation or closure. |
| final_settlement_on_resignation | IN | new_code | 2025-11-21 → | yes | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.17(2) | primary confirmed | Confirm resignation is covered and whether state rules can extend the period (one report says so). |
| deduction_cap_share | IN | new_code | 2025-11-21 → | 50% | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.18(3) | primary confirmed | Confirm s.18(2): deductions ≤ 50% of wages. |
| deduction_cap_share_with_cooperative | IN | new_code | 2025-11-21 → | 50% | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.18(3) | primary confirmed | Confirm the Code has no higher co-operative cap. |
| coverage_wage_ceiling | IN | new_code | 2025-11-21 → | ₹0 | [code_on_wages](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) s.17(1), all employees | primary confirmed | Confirm wage payment provisions cover all employees (no wage ceiling). |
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
| gratuity_section | IN |  | 2025-04-01 → 2026-03-31 | “10(10)(iii)” | [it_act_1961_s10](https://wm.incometaxindia.gov.in/w/section-10-65) s.10(10)(iii) and s.10(10AA)(ii) | primary confirmed | Confirm the section reference. |
| gratuity_exempt_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹20,00,000 | catalogue | assumed from catalogue | Confirm ₹20 lakh (Notification 8 Mar 2019 under s.10(10)(iii)) and its carry-over to the 2025 Act; the limit is per working life, so gratuity exempted earlier (another employer) reduces it. _Note: Earlier exemptions with other employers are not recorded: the whole limit is applied._ |
| leave_encashment_section | IN |  | 2025-04-01 → 2026-03-31 | “10(10AA)(ii)” | [it_act_1961_s10](https://wm.incometaxindia.gov.in/w/section-10-65) s.10(10)(iii) and s.10(10AA)(ii) | primary confirmed | Confirm the section reference. |
| leave_encashment_exempt_limit | IN |  | 2025-04-01 → 2026-03-31 | ₹25,00,000 | catalogue | assumed from catalogue | Confirm ₹25 lakh (Notification 31/2023, from 1 Apr 2023) and its carry-over to the 2025 Act; a per-life limit. |
| leave_encashment_salary_months | IN |  | 2025-04-01 → 2026-03-31 | 10 | [it_act_1961_s10](https://wm.incometaxindia.gov.in/w/section-10-65) s.10(10)(iii) and s.10(10AA)(ii) | primary confirmed | Confirm ten months’ average salary. |
| leave_days_per_year | IN |  | 2025-04-01 → 2026-03-31 | 30 | [it_act_1961_s10](https://wm.incometaxindia.gov.in/w/section-10-65) s.10(10)(iii) and s.10(10AA)(ii) | primary confirmed | Confirm 30 days per completed year, and whether leave taken during service must be subtracted. |
| heirs_payments_exempt | IN |  | 2025-04-01 → 2026-03-31 | yes | catalogue | assumed from catalogue | Confirm that gratuity, leave encashment and other dues paid to legal heirs after a death are not salary of the deceased, so no TDS is deducted from them. |
| gratuity_exemption | IN |  | 2025-04-01 → 2026-03-31 | components: exempt (see below) | catalogue | assumed from catalogue | Confirm: exempt = least of gratuity received, 15 days’ wages per completed year (the statutory amount) and the limit. |
| leave_encashment_exemption | IN |  | 2025-04-01 → 2026-03-31 | components: salary_cap, days_counted, cash_value, exempt (see below) | catalogue | assumed from catalogue | Confirm the four-way test; the cash value here uses the days encashed (capped at 30 per completed year) and a 30-day month, and the average salary is the last full month’s basic + DA. _Note: Average salary is defined over the ten months before retirement; the settlement passes the last month._ |
| gratuity_section | IN |  | 2026-04-01 → | (empty) | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table, catalogue | assumed from catalogue | Enter the 2025-Act reference for exempt gratuity (not found in the WP-37 session). _Note: DIFFERS: seeded blank; the exemption is s.19(1) Table Sl. No. 5 and 6._ |
| gratuity_exempt_limit | IN |  | 2026-04-01 → | ₹20,00,000 | catalogue | assumed from catalogue | Confirm ₹20 lakh (Notification 8 Mar 2019 under s.10(10)(iii)) and its carry-over to the 2025 Act; the limit is per working life, so gratuity exempted earlier (another employer) reduces it. _Note: Earlier exemptions with other employers are not recorded: the whole limit is applied._ |
| leave_encashment_section | IN |  | 2026-04-01 → | (empty) | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table, catalogue | assumed from catalogue | Enter the 2025-Act reference for exempt leave encashment (not found in the WP-37 session). _Note: DIFFERS: seeded blank; the exemption is s.19(1) Table Sl. No. 14._ |
| leave_encashment_exempt_limit | IN |  | 2026-04-01 → | ₹25,00,000 | catalogue | assumed from catalogue | Confirm ₹25 lakh (Notification 31/2023, from 1 Apr 2023) and its carry-over to the 2025 Act; a per-life limit. |
| leave_encashment_salary_months | IN |  | 2026-04-01 → | 10 | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table Sl. No. 14 | primary confirmed | Confirm ten months’ average salary. |
| leave_days_per_year | IN |  | 2026-04-01 → | 30 | [it_act_2025_s19](https://wm.incometaxindia.gov.in/w/section-19-199) s.19(1) Table Sl. No. 14 | primary confirmed | Confirm 30 days per completed year, and whether leave taken during service must be subtracted. |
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
| missing_pan_section | IN |  | 2025-04-01 → 2026-03-31 | “206AA” | [it_act_1961_s206aa](https://wm.incometaxindia.gov.in/w/section-206aa-17) s.206AA(1) | primary confirmed | Confirm the section reference. |
| missing_pan_rate | IN |  | 2025-04-01 → 2026-03-31 | 20% | [it_act_1961_s206aa](https://wm.incometaxindia.gov.in/w/section-206aa-17) s.206AA(1) | primary confirmed | Confirm the lowest rate when the payee has no PAN (20 % under s.206AA of the 1961 Act) and its 2025-Act counterpart. |
| missing_pan_tds | IN |  | 2025-04-01 → 2026-03-31 | formula (see below) | model_knowledge | assumed from catalogue | Confirm: with no PAN, tax is deducted at the higher of the worked-out tax and the rate on the taxable payment, but nothing when the year’s income is below the taxable limit (no tax for the year); rounded to the rupee. ASSUMPTION to decide: the rate applies even when the year’s tax was already deducted in full, so it can take more than the tax due, and payroll has no refund path for the excess. _Note: For salary the instruction speaks of the average rate of tax for the year or 20 %, whichever is higher; on a single payment after exit the worked-out tax is that payment’s tax. No source was reached in the WP-39 session._ |
| pf_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide whether PF contributions are due on an amount paid after the member left (for the months it relates to, as arrears usually are), and on which wages: under the Code a statutory bonus paid on its own exceeds the 50 % exclusion cap, so the add-back would make half of it PF wages. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| esi_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide whether ESI contributions are due on an amount paid after the employee left, and for which contribution period. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| professional_tax_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide, per state, whether professional tax is deducted from an amount paid to a former employee in a month they were not employed. _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| lwf_applies | IN |  | 2026-04-01 → | no | model_knowledge | assumed from catalogue | Decide, per state, whether the labour welfare fund is deducted from an amount paid to a former employee (states deduct from employees on the register on the deduction date). _Note: Demo value (assumed): not applied, because the payment falls in a month after the last day of employment, for which no contribution or deduction month exists._ |
| missing_pan_section | IN |  | 2026-04-01 → | (empty) | [it_act_2025_s397](https://wm.incometaxindia.gov.in/w/section-397-6) s.397(2)(b)(i), model_knowledge | assumed from catalogue | Enter the 2025-Act reference for deducting tax from a payee with no PAN (not found in the WP-39 session). _Note: DIFFERS: seeded blank; it is s.397(2)._ |
| missing_pan_rate | IN |  | 2026-04-01 → | 20% | [it_act_2025_s397](https://wm.incometaxindia.gov.in/w/section-397-6) s.397(2)(b)(i) | primary confirmed | Confirm the lowest rate when the payee has no PAN (20 % under s.206AA of the 1961 Act) and its 2025-Act counterpart. |
| missing_pan_tds | IN |  | 2026-04-01 → | formula (see below) | model_knowledge | assumed from catalogue | Confirm: with no PAN, tax is deducted at the higher of the worked-out tax and the rate on the taxable payment, but nothing when the year’s income is below the taxable limit (no tax for the year); rounded to the rupee. ASSUMPTION to decide: the rate applies even when the year’s tax was already deducted in full, so it can take more than the tax due, and payroll has no refund path for the excess. _Note: For salary the instruction speaks of the average rate of tax for the year or 20 %, whichever is higher; on a single payment after exit the worked-out tax is that payment’s tax. No source was reached in the WP-39 session._ |

Formula — missing_pan_tds: IN 2025-04-01 → 2026-03-31; missing_pan_tds: IN 2026-04-01 →:

```
if(annual_tax <= ₹0, computed_tds, max(computed_tds, round_rupee(taxable_payment * after_exit_payments.missing_pan_rate)))
```

## Sources

| Id | Document | Issued by | Number | Dated | Kind | Accessed |
|---|---|---|---|---|---|---|
| bonus_act_1965 | [Payment of Bonus Act, 1965 (Maharashtra Labour Department copy)](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_bonus_act_1965_0.pdf) | Parliament of India | 21 of 1965 | 1965-09-25 | primary | 2026-12-25 |
| bonus_notifications | [SCC Online: Centre notifies bonus eligibility (₹21,000) and calculation (₹7,000 or minimum wage) under Code on Wages s.26, 25 Aug 2026, retrospective from 21 Nov 2025](https://www.scconline.com/blog/post/2026/08/26/bonus-rules-under-code-on-wages-eligibility-calculation/) |  |  |  | secondary | 2026-11-19 |
| catalogue | docs/COMPLIANCE.md rule catalogue (unverified seed hints, Nov 2026) |  |  |  | catalogue |  |
| code_on_wages | [Code on Wages, 2019](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf) | Parliament of India | 29 of 2019 | 2019-08-08 | primary | 2026-12-25 |
| codes_commencement | [LiveLaw: Centre brings four Labour Codes into operation w.e.f. 21 Nov 2025 (S.O. 5319(E)–5322(E))](https://www.livelaw.in/top-stories/centre-brings-four-labour-codes-into-operation-with-effect-from-november-21-310772) |  |  |  | secondary | 2026-11-19 |
| constitution_60th_amendment | [Constitution (Sixtieth Amendment) Act, 1988](https://cdnbbsr.s3waas.gov.in/s380537a945c7aaa788ccfcdf1b99b5d8f/uploads/2023/03/2023030222-1.pdf) | Parliament of India | Sixtieth Amendment | 1988-12-20 | primary | 2026-12-25 |
| dl_lwf_act | [Bombay Labour Welfare Fund Act, 1953, as extended to Delhi](https://dlwb.delhi.gov.in/dlwb/resignation-office-member-and-filling-casual-vacancies-power-appoint-committees-unpaid) | Delhi Labour Welfare Board | Bombay Act XL of 1953 | 2026-12-21 | primary | 2026-12-25 |
| dl_shops_act | [Delhi Shops and Establishments Act, 1954 (India Code)](https://indiacode.gov.in/server/api/core/bitstreams/956ac45e-8b35-4a9e-8934-28ceb1f8ae8e/content) | Delhi Legislature | Delhi Act 7 of 1954 | 1954-06-19 | primary | 2026-12-25 |
| edli_scheme_2026 | [Employees' Deposit-Linked Insurance Scheme, 2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/edli-scheme-2026.pdf) | Ministry of Labour and Employment | G.S.R. 526(E) | 2026-06-29 | primary | 2026-12-25 |
| epf_act_1952 | [Employees' Provident Funds Act, 1952 (EPFO's consolidated page)](https://www.epfo.gov.in/epf-mp-act-1952/) | Employees' Provident Fund Organisation | 19 of 1952 | 2026-12-24 | primary | 2026-12-25 |
| epf_scheme_1952 | [Employees' Provident Funds Scheme, 1952 (EPFO's consolidated page)](https://www.epfo.gov.in/employees-provident-funds-scheme/) | Employees' Provident Fund Organisation | Scheme under Act 19 of 1952 | 2026-12-24 | primary | 2026-12-25 |
| epf_scheme_2026 | [Employees' Provident Funds Scheme, 2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/epf-scheme-2026.pdf) | Ministry of Labour and Employment | G.S.R. 525(E) | 2026-06-29 | primary | 2026-12-25 |
| eps_scheme_2026 | [Employees' Pension Scheme, 2026](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/schemes-2026/eps-scheme-2026.pdf) | Ministry of Labour and Employment | G.S.R. 527(E) | 2026-06-29 | primary | 2026-12-25 |
| esi_regulations_1950 | [Employees' State Insurance (General) Regulations, 1950](https://esic.gov.in/Tender/ESIReg1950.pdf) | Employees' State Insurance Corporation | RS/5/48 | 1950-10-17 | primary | 2026-12-25 |
| esi_regulations_2026 | [Employees' State Insurance (General) Regulations, 2026](https://egazette.gov.in/WriteReadData/2026/278125.pdf) | Employees' State Insurance Corporation | N-12011/1/2026-P&D | 2026-11-20 | primary | 2026-12-25 |
| esi_rule_19 | [TaxClue: Rule 19 SS (Central) Rules 2026 — ESI 3.25% employer, 0.75% employee, each rounded to the next higher rupee; employer-share relief for disabled employees up to 3 years](https://taxclue.in/blog/rule-19-20-social-security-central-rules-2026-rate-of-contributions-and-administrative-expenses/) |  |  |  | secondary | 2026-11-19 |
| esi_rules_1950 | [Employees' State Insurance (Central) Rules, 1950, as on 26 Apr 2024](https://esic.gov.in/attachments/actfile/35df0691b900c1d011c6ceb7913eb1d6.pdf) | Ministry of Labour and Employment | S.R.O. 212 | 2024-04-26 | primary | 2026-12-25 |
| esi_status | [Lakshmikumaran & Sridharan (via Legal500): Status of ESI compliance under the SS Code — r.19 SS (Central) Rules 2026, ₹21,000 ceiling per MoLE FAQ 16 Mar 2026, ESI rules saved to 20 Nov 2026](https://www.legal500.com/intelligence/india/employment-and-hr/status-of-esi-compliance-under-the-code-on-social-security-2020-an-analytical-review) |  |  |  | secondary | 2026-11-19 |
| esic_contribution_page | [ESIC: Contribution](https://esic.gov.in/contribution) | Employees' State Insurance Corporation | Contribution page | 2025-04-04 | primary | 2026-12-25 |
| gcc_pt_release | [Deduction and remittance of profession tax by employers](https://chennaicorporation.gov.in/gcc/pdf/PT_Press_Release.pdf) | Greater Chennai Corporation | R.D. PT C.No/3555/2026 | 2026-08-04 | primary | 2026-12-25 |
| gj_lwf_gazette | [Gujarat Government Gazette: labour welfare fund contributions](https://glwb.gujarat.gov.in/images/glwb/pdf/lwf.pdf) | Labour and Employment Department, Gujarat | Extra No. 634 | 2016-11-15 | primary | 2026-12-25 |
| gj_pt_rates | [Rate of profession tax (State Government designated authority)](https://commercialtax.gujarat.gov.in/vatwebsite/download/schedule/Rate_of_Profession_Tax.pdf) | Commercial Tax Department, Gujarat | Rate sheet | 2022-04-01 | primary | 2026-12-25 |
| gj_shops_act | [Gujarat Shops and Establishments Act, 2019](https://col.gujarat.gov.in/images/lc/17-The-guja-shops-and-Act-2019.pdf) | Gujarat State Legislature | Gujarat Act 4 of 2019 | 2019-03-07 | primary | 2026-12-25 |
| gj_shops_act_2026 | [Gujarat Shops and Establishments (Amendment) Act, 2026, in force 16 Dec 2025](https://col.gujarat.gov.in/Portal/Document/3_3276_1_actrules25092026.pdf) | Gujarat State Legislature | Gujarat Act 1 of 2026 | 2026-02-27 | primary | 2026-12-25 |
| gratuity_act_1972 | [Payment of Gratuity Act, 1972 (India Code)](https://indiacode.gov.in/pdf-viewer/acd525ad-bc2b-4e1f-a06e-69aed502430e/f78a6644-f8c6-4353-9d16-9e728c8eaad5) | Parliament of India | 39 of 1972 | 1972-08-21 | primary | 2026-12-25 |
| gratuity_ceiling | [HelloBanker: MoLE letter of 3 Aug 2026 — gratuity ceiling remains ₹20 lakh under the SS Code](https://hellobanker.in/?p=87268) |  |  |  | secondary | 2026-11-19 |
| ir_code | [Industrial Relations Code, 2020](https://prsindia.org/files/bills_acts/acts_parliament/2020/Industrial%20Relations%20Code,%202020.pdf) | Parliament of India | 35 of 2020 | 2020-09-28 | primary | 2026-12-25 |
| it_act_1961_s10 | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-10-65) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s115bac | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-115bac-6) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s16 | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-16-64) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s192 | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-192-65) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s206aa | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-206aa-17) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s24 | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-24-64) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s288a | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-288a-59) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s288b | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-288b-59) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s71 | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-71-64) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s80ccd | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-80ccd-21) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s80cce | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-80cce-20) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s80d | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-80d-60) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s80tta | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-80tta-13) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s80ttb | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-80ttb-7) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_1961_s89 | [Income-tax Act, 1961](https://wm.incometaxindia.gov.in/w/section-89-64) | Parliament of India | 43 of 1961 | 1961-09-13 | primary | 2026-12-25 |
| it_act_2025_s1 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-1-269) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s109 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-109-98) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s123 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-123-92) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s124 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-124-94) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s126 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-126-92) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s153 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-153-86) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s156 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-156-84) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s157 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-157-85) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s17 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-17-218) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s19 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-19-199) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s202 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-202-76) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s22 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-22-211) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s3 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-3-258) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s392 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-392-5) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s397 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-397-6) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_s516 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/section-516-1) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_sch3 | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/schedule-iii-6) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_act_2025_schxv | [Income-tax Act, 2025, as amended by the Finance Act, 2026](https://wm.incometaxindia.gov.in/w/schedule-xv-3) | Parliament of India | 30 of 2025 | 2025-08-21 | primary | 2026-12-25 |
| it_bill_2025_passed | [The Income-tax Bill, 2025 (Bill No. 104-C of 2025) as passed by Lok Sabha, 11 Aug 2025 (PRS copy; the Bill text, not the enacted Act as amended by the Finance Act 2026) — ss.17, 19, 22, 109, 123, 124, 126, 153, 156, 157, 202, 392, Schedule III](https://prsindia.org/files/bills_acts/bills_parliament/2025/Bill_as_passed_by_LS_Income_Tax_(No.2)_Bill.pdf) |  |  |  | primary | 2026-11-19 |
| it_circular_04_2023 | [Taxmann: CBDT Circular No. 04/2023 (5 Apr 2023) — employer seeks each employee’s intended regime for TDS each year; without intimation, TDS under the default (new) regime](https://taxmann.com/post/blog/employer-to-deduct-tax-as-per-new-tax-regime-if-employee-didnt-intimate-about-opting-of-old-regime-cbdt) |  |  |  | secondary | 2026-11-19 |
| it_dept_rates_2026 | [Tax rates, tax year 2026-27](https://wm.incometaxindia.gov.in/w/%E2%80%8Btax-rates-2) | Income Tax Department | Tax rates page | 2026-10-26 | primary | 2026-12-25 |
| it_forms_2025 | [Zoho Payroll Academy: New Income Tax Act — s.392 salary TDS, Form 130 (Rule 215), Form 138 (Rule 219), quarterly due dates](https://www.zoho.com/in/payroll/academy/taxes-and-compliance/new-income-tax-act-2025.html) |  |  |  | secondary | 2026-11-19 |
| it_portal_ay2627 | [Income Tax Department e-filing portal: Salaried individuals for AY 2026-27 (slabs, 87A rebate, surcharge, cess)](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) |  |  |  | primary | 2026-11-19 |
| it_portal_salaried_ay2627 | [Salaried individuals for AY 2026-27](https://www.incometax.gov.in/iec/foportal/help/individual/return-applicable-1) | Income Tax Department | e-filing portal help page | 2026-07-09 | primary | 2026-12-25 |
| it_rules_2026 | [Income-tax Rules, 2026](https://www.incometax.gov.in/iec/foportal/sites/default/files/2026-03/En-Notified-IT-Rules-2026-20-03-2026.pdf) | Central Board of Direct Taxes | G.S.R. 198(E) | 2026-03-20 | primary | 2026-12-25 |
| it_rules_2026_kpmg | [KPMG GMS Flash Alert 2026-081: Income-tax Rules 2026 notified 20 Mar 2026 — HRA 50% cities, children education / hostel allowance, motor car perquisite (old and new values)](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-081.html) |  |  |  | secondary | 2026-11-19 |
| it_section_map | [TaxGuru: Income-tax Act 2025 vs 1961 section mapping cheat sheet (secondary concordance)](https://taxguru.in/income-tax/income-tax-act-2025-1961-section-mapping-cheat-sheet-sections-day.html) |  |  |  | secondary | 2026-11-19 |
| ka_holidays_act | [Karnataka Industrial Establishments (National and Festival Holidays) Act, 1963](https://indiacode.gov.in/server/api/core/bitstreams/bf38288d-0969-4752-81e3-977ec73d0e16/content) | Karnataka State Legislature | Karnataka Act 24 of 1963 | 1997-09-30 | primary | 2026-12-25 |
| ka_lwf_amendment | [Contribution note for 2026, enclosing the Labour Welfare Fund (Amendment) Act, 2024](https://klwb.karnataka.gov.in/uploads/ilovepdf_merged%20%283%29_1797762369.pdf) | Karnataka Labour Welfare Board | Karnataka Act 05 of 2025 | 2025-01-10 | primary | 2026-12-25 |
| ka_pt_act_14_2023 | [Karnataka Tax on Professions (Amendment) Act, 2023](https://dpal.karnataka.gov.in/storage/pdf-files/14of2023(E)Taxprofession.pdf) | Karnataka State Legislature | Karnataka Act 14 of 2023 | 2023-03-14 | primary | 2026-12-25 |
| ka_pt_act_33_2025 | [Karnataka Tax on Professions (Amendment) Act, 2025](https://dpal.karnataka.gov.in/uploads/media_to_upload1751017993.pdf) | Karnataka State Legislature | Karnataka Act 33 of 2025 | 2025-04-15 | primary | 2026-12-25 |
| ka_shops_act | [Karnataka Shops and Commercial Establishments Act, 1961 (India Code, amended to 2021)](https://indiacode.gov.in/server/api/core/bitstreams/81bcd49c-81d1-483f-9cb3-5476653fc368/content) | Karnataka State Legislature | Karnataka Act 8 of 1962 | 2021-02-19 | primary | 2026-12-25 |
| lwf_states | [CalcGuru: Labour Welfare Fund India 2026 — every state rate](https://calcguru.in/?p=8381) |  |  |  | secondary | 2026-11-19 |
| mh_lwf_act | [Maharashtra Labour Welfare Fund Act, 1953 (Board copy, amended 18 Mar 2024)](https://mlwb.in/react-static-files/pdf/homepage/Quick-Links/MLWB-Fund-Act-and-Rules-english-version.pdf) | Maharashtra State Legislature | Bombay Act XL of 1953 | 2024-03-18 | primary | 2026-12-25 |
| mh_pt_schedule | [Rate schedules under the Professions Tax Act, 1975](https://www.mahagst.gov.in/public/uploads/mvatservices/1761635767Rate%20Schedules%20under%20the%20Professions%20Tax%20Act,%201975%201.pdf) | Maharashtra Goods and Services Tax Department | Schedule I | 2023-04-01 | primary | 2026-12-25 |
| mh_shops_act | [Maharashtra Shops and Establishments Act, 2017, text as on 31 Dec 2025](https://indiacode.gov.in/server/api/core/bitstreams/bf72e948-a3d1-4c8e-803a-61541ea161dc/content) | Maharashtra State Legislature | Mah. LXI of 2017 | 2025-12-31 | primary | 2026-12-25 |
| mh_shops_ordinance_2025 | [Maharashtra Shops and Establishments (Amendment) Ordinance, 2025](https://portal.mcgm.gov.in/irj/go/km/docs/documents/Services/Shops%20&%20Establishments/SHOP%20ACT/Maharashtra%20Shops%20Amendment%20Ordinance%202025%2001.10.2025.pdf) | Governor of Maharashtra | Ordinance VIII of 2025 | 2025-10-01 | primary | 2026-12-25 |
| model_knowledge | General knowledge of the Act text; no source reached in the WP-31 session |  |  |  | catalogue |  |
| mw_dl_2023_order | [Order on dearness allowance from 1 Apr 2023](https://labour.delhi.gov.in/sites/default/files/Labour/generic_multiple_files/minimum_wages_current.pdf) | Office of the Labour Commissioner, Delhi | F.No.(142)/02/MW/VIII/Part file/429-443 | 2023-04-20 | primary | 2026-11-19 |
| nfh_ka | [greytHR wiki: Karnataka Industrial Establishments (National and Festival Holidays) Act 1963 — 10 holidays (amended s.3); s.5(2) twice wages or wages plus substituted holiday](https://www.greythr.com/wiki/acts/karnataka-industrial-establishments-national-and-festival-holidays-act-1963/) |  |  |  | secondary | 2026-11-19 |
| osh_central_rules | [Occupational Safety, Health and Working Conditions (Central) Rules, 2026](https://prsindia.org/files/bills_acts/bills_parliament/2026/Occupational_Safety_Rules,%202026.pdf) | Ministry of Labour and Employment | G.S.R. 345(E) | 2026-05-08 | primary | 2026-12-25 |
| osh_code | [Occupational Safety, Health and Working Conditions Code, 2020](https://prsindia.org/files/bills_acts/acts_parliament/2020/Occupational%20Safety,%20Health%20And%20Working%20Conditions%20Code,%202020.pdf) | Parliament of India | 37 of 2020 | 2020-09-28 | primary | 2026-12-25 |
| pf_faq_kpmg | [KPMG Tax Flash (26 Sep 2026) summarising EPFO FAQs on the ₹25,000 wage ceiling (12% / 8.33% EPS / 3.67% EPF; Sept 2026 apportioned)](https://assets.kpmg.com/content/dam/kpmgsites/in/pdf/2026/09/KPMG-Flash-News-FAQs-on-EPFO-Wage-Ceiling-Limit.pdf) |  |  |  | secondary | 2026-11-19 |
| policy | Company policy default proposed by WP-31 (no statute sets this value) |  |  |  | catalogue |  |
| pt_gj | [ClearTax: Professional tax Gujarat (nil up to ₹12,000; ₹200 above)](https://cleartax.in/s/professional-tax-gujarat) |  |  |  | secondary | 2026-11-19 |
| pt_tn | [DT Next: Chennai Corporation resolution to raise half-yearly professional tax by 35% for ₹21,001–₹60,000 (2024)](https://www.dtnext.in/news/chennai/chennai-corporation-passes-resolution-to-hike-professional-tax-by-35-percent-for-those-earning-between-rs-21001-rs-60000-797436) |  |  |  | secondary | 2026-11-19 |
| rj_shops_act | [Rajasthan Shops and Commercial Establishments Act, 1958 (India Code)](https://indiacode.gov.in/server/api/core/bitstreams/dfca6482-b787-4e70-9708-063b911bdbc4/content) | Rajasthan Legislature | Act 31 of 1958 | 1958-07-24 | primary | 2026-12-25 |
| so_2702 | [Wage ceiling for Chapter III](https://egazette.gov.in/WriteReadData/2026/273002.pdf) | Ministry of Labour and Employment | S.O. 2702(E) | 2026-05-29 | primary | 2026-12-25 |
| so_4710 | [Bonus calculation wage, deemed in force 21 Nov 2025](https://egazette.gov.in/WriteReadData/2026/275741.pdf) | Ministry of Labour and Employment | S.O. 4710(E) | 2026-08-25 | primary | 2026-12-25 |
| so_4711 | [Bonus eligibility wage, deemed in force 21 Nov 2025](https://egazette.gov.in/WriteReadData/2026/275747.pdf) | Ministry of Labour and Employment | S.O. 4711(E) | 2026-08-25 | primary | 2026-12-25 |
| so_5109 | [Wage ceiling for Chapter III (copy sent with EPFO circular of 25 Sep 2026)](https://pmvbry-cdn.epfindia.gov.in/wp-content/uploads/2026/09/Wage-Ceiling-Circular-28.09.2026.pdf) | Ministry of Labour and Employment | S.O. 5109(E) | 2026-09-17 | primary | 2026-12-25 |
| so_6338 | [Exempted employee for Chapter IV (ESI), in force 21 Nov 2026](https://egazette.gov.in/WriteReadData/2026/278111.pdf) | Ministry of Labour and Employment | S.O. 6338(E) | 2026-11-20 | primary | 2026-12-25 |
| so_6339 | [Wage ceiling for Chapter IV (ESI), in force 21 Nov 2026](https://egazette.gov.in/WriteReadData/2026/278112.pdf) | Ministry of Labour and Employment | S.O. 6339(E) | 2026-11-20 | primary | 2026-12-25 |
| ss_central_rules | [Social Security (Central) Rules, 2026](https://prsindia.org/files/bills_acts/bills_parliament/2026/Social_Security_(Central)_Rules_2026.pdf) | Ministry of Labour and Employment | G.S.R. 344(E) | 2026-05-08 | primary | 2026-12-25 |
| ss_code | [Code on Social Security, 2020](https://prsindia.org/files/bills_acts/acts_parliament/2020/Code%20On%20Social%20Security,%202020.pdf) | Parliament of India | 36 of 2020 | 2020-09-28 | primary | 2026-12-25 |
| tn_shops_act | [Tamil Nadu Shops and Establishments Act, 1947 (India Code)](https://indiacode.gov.in/server/api/core/bitstreams/ef2b6faa-0ad1-4136-a305-69d55fae0598/content) | Tamil Nadu Legislature | Act XXXVI of 1947 | 1948-02-02 | primary | 2026-12-25 |
| wages_act_1936 | [Payment of Wages Act, 1936 (Maharashtra Labour Department copy)](https://labour.maharashtra.gov.in/sites/default/files/2025-11/the_payment_of_wages_act-1936-english.pdf) | Parliament of India | 4 of 1936 | 1936-04-23 | primary | 2026-12-25 |
