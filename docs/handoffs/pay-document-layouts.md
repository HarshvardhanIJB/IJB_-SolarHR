# Pay document layouts: handoff

**Table** `payroll_document_layouts` (document, entity or company-wide, effective date, proposed → decided by a second person, guarded on insert, never edited or deleted); `payroll_payslips.document_layout_id`, `settlements.statement_layout_id`. One migration; its hand-written block is marked.
**Layouts** `payroll-outputs/src/pure/layout-model.ts`. Defaults are the earlier papers (payslip proven against the frozen copy in `pure/__legacy__`). Approval `payroll.document_layout_change`: payroll proposes, HR administrator approves.
**Payslip** standard or boxed: header fields by source, rows → pay line codes, "other" row, 0/2 decimals with a warning where rows would not add up (`pure/rounding.ts`), word styles, leave strip, section switches.
**Frozen at generation** titles, days present, weekly offs, holidays (over the attendance period the run used), arrear days and leave are read once and stored on the register row and the slip; reprints and held-pay slips use them.
**Sources to swap** `registerLeaveBalanceSource` (now one query on the leave ledger; register `periodBalances` there), `registerTitleSource` (nothing registered: names print alone), `registerFigureSource` (gratuity, insurance; blank until then).
**Register** company columns, Excel and PDF, summary box; splits a column only when lines carry `parts` (nothing does yet). **Statement** `settlements/src/pure/statement-sheet.ts`.
**Full identifiers** off by default. Stored PDFs are always masked. `fullPayslip` / `fullStatement` draw a copy on request as a page the browser prints or saves as PDF (the web service has no PDF browser), kept nowhere, audited, with the reader's own reveal right (their own paper excepted).
**Logo and letterhead** `proposeBrandingChange` / `getBranding` (core company), a tab on the legal entity; printed on every paper that reads them.
**Screens** `/staff/payroll/settings/documents`; procedures `payDocuments.*`, `payrollOutputs.slips.fullCopy`, `settlements.statement.fullCopy`.
**Limits** the spreadsheet has no logo or title rows; a statement is redrawn only when asked; days are blank where the run used no attendance period.
