# Pay document layouts: handoff

**Table** `payroll_document_layouts` (document, entity or company-wide, effective date, pending → approved/rejected/withdrawn; never edited or deleted), and `payroll_payslips.document_layout_id`. One migration; its hand-written block is marked.
**Layouts** `payroll-outputs/src/pure/layout-model.ts` (zod). Defaults are the earlier papers: payslip proven against a frozen copy (`pure/__legacy__`), register and statement run the unchanged code. Approval `payroll.document_layout_change`: payroll proposes, HR administrator approves. `layoutInForce(s, document, entity, date)`.
**Payslip** standard or boxed: header fields by source, rows → pay line codes (arrears without month), "other" row, 0/2 decimals, word styles, leave strip from the leave ledger, section switches. Facts read at lock and sealed with the slip; older slips print them blank.
**Register** company columns (Excel and PDF from one table), summary box; redrawn by the sweep when its layout changes. **Statement** company sheet in `settlements/src/pure/statement-sheet.ts`.
**Full identifiers** (PAN, UAN, ESIC, bank) off by default; revealed, audited, only while drawing a payslip or statement. Files already drawn keep them until regenerated after a change back.
**Logo and letterhead** `proposeBrandingChange` / `getBranding` (core company), a tab on the legal entity; printed on payslip, register, statement, statutory registers and letters.
**Screens** `/staff/payroll/settings/documents`; procedures `payDocuments.*`.
**Not held by the product** salutation (the layout maps gender); gratuity provision, insurance cost and so cost to company (`registerFigureSource` in `figure-sources.ts`); per-part figures of a rule change mid-month (the engine sums them: a split column needs `StoredLine.parts`).
**Limits** the spreadsheet has no logo or title rows (core's export kit); a settlement statement is redrawn only when asked (`requestStatement`); days present come from attendance records, blank where there are none.
