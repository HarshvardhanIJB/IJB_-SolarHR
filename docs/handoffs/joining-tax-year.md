# Joining tax declaration by tax year (payroll-run, onboarding)

- **Defect:** `taxFactsOf` (payroll-run `gather.ts`) used the joining declaration in every run, whatever the tax year. An earlier employer's pay and tax were counted again every year, and the declared heads and regime were assumed for ever.
- **Now:**
  - `joiningTaxDeclaration` (onboarding `exports.ts`) also returns `joiningDate` (the case's) and `taxYear`: the income-tax pack's year in force on that date (`taxYearAt` in `sections-misc.ts`), never a typed date.
  - `taxFactsOf` uses the declaration only when that year is the run's (`declaredForYear`, comparing start and end). Otherwise the run gets the pack's default regime and nothing declared.
  - In the joining year nothing changes.
  - The payroll run is the only reader of the declaration (plus onboarding's own test).
- **Checks:** a new warning `old_tax_declaration` ("No tax declaration for this tax year") names everyone in the run whose declaration is for another year, with that year beside the name. It reads only the year (`joiningDeclarationYears`, no amount, so nothing is revealed or audited) and never blocks the run.
- **Regime not carried:** the new regime is the law's default; the old one is a choice the employee tells the employer each year. A choice made at joining says nothing about a later year.
- **Product gap (for the list):** there is no yearly declaration. Nothing after onboarding lets a person declare heads, an earlier employer or a regime, so from their second tax year everyone is on the default regime with nothing declared until one is built.
- **Which joining date:** the onboarding case's. A person has one case (`onboarding_cases_person_uq`), so a rehire or a move between legal entities keeps the first joining date. A rehire in a later tax year gets the default; a rehire within the first joining's year keeps that year's declaration.
  - Open, for the list: a move to another legal entity in the same year makes the first entity an earlier employer for tax (a different TAN). Nothing here handles that.
- **Tests:** `payroll-run/src/joining-tax-year.int.test.ts`:
  - the same person in 2025-26 and 2026-27;
  - a joiner of the run's own year, unchanged;
  - a rehire decided by the case's date;
  - the check, with its years.

  The onboarding test now checks `joiningDate`, `taxYear` and the year-only read.
- **Meets WP-39:** only `taxFactsOf` (its body and a doc comment) and the new `declaredForYear` just below it in `gather.ts`.
