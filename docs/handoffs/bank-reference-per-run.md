# Bank payment references per run (payroll-outputs)

- **Defect:** the run ordinal in a payment reference was "runs of the kind and month with `created_at <= run.createdAt`", floored at 1, with `createdAt` read back into JavaScript (milliseconds). The run's own row (microseconds) was not counted, so the first two runs of a month both got 01. A second pay group's bank file then met `payroll_payments_ref_uq` as a raw 23505, every time.
- **Now:** `runOrdinal` in `bank.ts` is one SQL statement. If the run has payments, the ordinal is read back from its first one (`REFERENCE_ORDINAL_AT` in `pure/reference.ts`), so it never changes once a file exists. Otherwise it is `row_number() over (order by created_at, id)` among the organisation's runs of the same kind and month, every pay group and every status included.
- **Cancelled runs count:** runs are never deleted, and cancelling keeps a run's place, so cancelling moves nobody's ordinal. Only a draft can be cancelled, so a cancelled run has no references.
- **Widths:** the format and length (15) are unchanged. They fit both demo layouts (delimited `maxLength` 20, fixed `width` 16), and a unit test checks this. An ordinal or batch over 99, or more than 9,999 rows, is refused (`tooManyRuns`, `tooManyFiles`, `tooManyRows`) before anything is made.
- **Clear refusal:** a 23505 on `payroll_payments_ref_uq`, `payroll_bank_files_batch_uq` or `payroll_payments_attempt_uq` becomes `errors.payrollOutputs.referenceTaken`, matched by constraint name in `guardReference`. `isReferenceTaken` is exported. Nothing was added to payroll-run's `guardRelease`.
- **Tests:** `bank-references.int.test.ts` covers two pay groups in one organisation:
  - August with the second group's file first, and September with the first group's first;
  - supplementary runs beside the regular ones, opened in the same instant;
  - a reissue after release that keeps the run's ordinal after its `created_at` is moved;
  - a taken reference refused in words.
- **Same class elsewhere (not changed):**
  - Expense claim serials, letters, and position, employment, requisition and application numbers use core `nextNumber`, an atomic upsert: no collision.
  - Expense bill `lineNo` is max+1 under the claim's `FOR UPDATE` lock and a unique key: no collision (`expenses/src/claims.ts:366`).
  - Payslips carry no number (`payroll-outputs/src/payslips.ts:321`).
  - Challan references are typed by the user (`statutory/src/challans.ts:249`).
  - Adjustment line codes count in `created_at, id` order (`payroll-run/src/gather.ts:376`, `adjustments.ts:305`).
  - The settlement statement reference is the first 6 hex digits of the settlement's id plus the month (`settlements/src/settlements.ts:769`). It is not a count, but nothing makes it unique, so two settlements in a month can print the same reference (about 1 in 16.7 million per pair).
