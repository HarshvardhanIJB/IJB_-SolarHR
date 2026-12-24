# Tax first year: handoff

**What changed (engine, `packages/payroll/src/tax/`):** `slots()` makes every month of the tax year with this employer before the period a slot (a stored record, else `inferred` with HRA and basic unknown), whether or not any record exists, so the first and later runs count the same months for the car perquisite and the children allowances. Rent stretches skip inferred months. `TAX_HISTORY_INCOMPLETE` is **blocking** when rent counts for an inferred month (params `months`, `rentMonths`); with claims or rent but no rent in such a month it stays a warning. Still pure; no input or output type changed.
**Example** (invented, frozen book, old regime, basic ₹50,000 + HRA ₹20,000, rent ₹12,000 a month all year, car and allowance declared, first run Feb 2027): before, February ₹35,000 HRA exemption (12 months' rent against 2 months' HRA), car ₹24,000, allowance ₹4,800, a warning; March ₹16,000, car ₹4,000, allowance ₹800, no warning. After, February and March both ₹16,000, car ₹24,000, allowance ₹4,800, and both block until April–January are on record; with them on record ₹96,000 and no block. Tests: `__tests__/tax-first-year.test.ts`.
**One existing test touched:** the `tax-integration.test.ts` fixture was completed with April and May month records for its June runs because it declared rent for months it gave no pay records for, which the old engine wrongly accepted; its assertion is unchanged, and a new test there checks the same employees without those records block. No golden figure changed.
**Effect at go-live:** any person with rent declared from before go-live now blocks until opening months are supplied, which is the intended stop before Part 2 lands.

## For Part 2 (opening figures at go-live; not started)
**Gap:** `assemble.ts` builds `ytdTaxableSalary`, `ytdTds`, `ytd.professionalTax` and `details.months` only from this product's locked results, and passes no rent; `taxFactsOf` reads only the joining declaration of the joining year. A site going live in month N therefore computes the year's tax on months N–12 only.
**Opening figures to import** (per person per tax year, staged with a second person's approval like `leave.opening`, merged into `assemble.ts`): taxable pay to date; TDS deducted to date, by quarter (to reconcile with the 24Q already filed under the same TAN); professional tax to date; the regime applied so far; for each earlier month the HRA received and basic salary (or the HRA exemption already allowed), as `TaxMonthRecord`s. Rent and the regime for staff outside their joining year come from yearly declarations.
**For the CA to confirm:**
1. The old system's pay and TDS up to go-live, under the same TAN, are the opening figures.
2. A large catch-up in the remaining one or two months is acceptable under s.392(5)(c).
3. Whether HRA may be tested on the year's totals rather than month by month.
4. The regime intimated to the old system carries on for the rest of the year.
5. Whether opening figures need proof.
