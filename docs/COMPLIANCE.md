# SolarHR — Compliance Rule Catalogue

Purpose: list every statutory rule the platform must model for salaried staff, and what must be configurable. Rules specific to contract, migrant and construction labour are out of scope (version 0.2).
**Status of every number here: unverified seed value.** They come from general knowledge and secondary sources as of Nov 2026. None may go live until checked against official notifications and signed off by your CA / labour consultant. The platform stores all of them as effective-dated rule-pack rows (RULE-01), never in code.

## 1. What changed recently (why configurability is not optional)

| Change | Status found | Effect on design |
|---|---|---|
| Four Labour Codes (Wages; Social Security; Industrial Relations; OSH & Working Conditions) | Notified in force 21 Nov 2025. Central rules notified during 2026 (Code on Wages Central Rules reported 8 May 2026). State rules uneven; some states still pending as of mid-2026. Current state-by-state status not confirmed. | Old-Act / new-Code switch per rule per state (RULE-07) |
| Uniform "wages" definition | Basic + DA + retaining allowance must be ≥ 50% of total remuneration; excess exclusions are added back to wages | Validator on every structure (CMP-06); PF/gratuity/bonus base computed from a `wages` formula |
| Income-tax Act 2025 + Rules 2026 | In force 1 Apr 2026. Salary TDS reported under Section 392 (was 192). Form 16 / 24Q reported replaced (Form 130 / Form 138 named in one source — verify). Law applied by payment date. | Tax law version is a rule-pack dimension (TAX-07); form templates are data |
| Tax slabs FY 2026-27 | Not confirmed in research | Seed only after verification |

## 2. Rule packs to build

Each row = one rule-pack table. "Scope" is the level at which values differ.

| Pack | Scope | Inputs → outputs | Seed values to verify |
|---|---|---|---|
| `wages_definition` | Country | Components → wage base per purpose (PF, ESI, bonus, gratuity, OT) | 50% rule; list of excluded components |
| `pf` | Country | PF wage → employee, employer EPF, EPS, EDLI, admin | Employee 12%; employer 12% split 8.33% EPS (on ceiling) + 3.67% EPF; EDLI 0.5%; admin 0.5% (min ₹500); wage ceiling ₹15,000; rounding to nearest rupee |
| `esi` | Country | Gross → employee, employer | Employee 0.75%; employer 3.25%; ceiling ₹21,000 (₹25,000 disability); rounding up; periods Apr–Sep, Oct–Mar (employee stays covered to period end) |
| `professional_tax` | State | Monthly gross slab → amount; special months | Slabs per state; annual cap ₹2,500; states with no PT |
| `lwf` | State | Employee, employer amounts; frequency; months | Per state |
| `minimum_wage` | State × skill | Floor check on junior-grade salaries | Per state; revised usually Apr and Oct |
| `working_hours` | State | Daily/weekly hours; overtime multiplier where applicable | 8 h/day, 48 h/week; overtime at 2× |
| `leave_statutory` | State | Days worked → earned leave; eligibility | 1 day per 20 days worked after 180 days (Code); carry-forward cap |
| `holiday_work` | State / policy | Work on holiday/weekly off → comp-off or wage multiplier | Policy choice |
| `bonus` | Country | Eligibility, calc ceiling, min/max % | Eligible up to ₹21,000 wage; calc on ₹7,000 or minimum wage, whichever higher; 8.33%–20%; ≥ 30 days worked |
| `gratuity` | Country | Service, last wage → amount | 15/26 × last wage × years; 5 years (1 year pro-rata for fixed-term under the Code); cap ₹20 lakh |
| `income_tax` | Country × tax year × regime | Taxable income → tax, rebate, surcharge, cess | Slabs, standard deduction, rebate limit, cess 4%, surcharge bands |
| `tds_calendar` | Country | Due dates | Deposit by 7th of next month (30 Apr for March); quarterly returns |
| `statutory_calendar` | Country / state | Due dates for PF, ESI, PT, LWF, returns | PF and ESI by 15th of next month |
| `wage_payment` | Country | Pay-by dates; F&F deadline; deduction cap | Monthly wages by 7th; F&F within 2 working days of exit (Code); total deductions cap 50% of wages |

## 3. Outputs the platform must produce

| Output | Module | Note |
|---|---|---|
| PF ECR text file | STAT-01 | Format versioned as a template |
| ESI monthly contribution Excel | STAT-02 | |
| PT return data per state | STAT-03 | |
| LWF statement | STAT-04 | |
| Bonus register and payment record | STAT-05 | |
| Wage register, attendance register, advances/deductions register, leave register | STAT-07 | Formats differ between old state rules and new Code rules — store as templates per state |
| Annual tax certificate per employee; quarterly TDS return data | TAX-05/06 | Form numbers per tax-law version |
| Payslip | PAY-08 | Itself a statutory document |

## 4. Data protection (DPDP Act 2023 and Rules)

- Record consent and purpose when collecting personal data; allow correction requests.
- Aadhaar: collect only where needed, store encrypted, display last 4 digits, log each full reveal. Prefer offline verification over storing copies where possible.
- Retention schedule per document type; purge after the retention period.
- Data stays in India-region infrastructure.
- Breach response procedure and access review each quarter.

## 5. Verification workflow before go-live

1. WP-31 seeds each pack with values marked `verified = false`, each with a source link.
2. Your consultant reviews pack by pack in the Rules studio and marks them verified (maker-checker).
3. Payroll cannot be locked for a state while any pack it uses is unverified.
4. Two months of parallel run against your current payroll; differences explained per employee.
