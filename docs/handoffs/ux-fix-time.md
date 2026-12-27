# UI fixes: time, expenses, performance (b08d62da plus uncommitted review fixes)

Behaviour changes (beyond looks)
- Now ask first: timesheet line with hours/notes, drop correction; travel and claim bill remove; discard voucher draft; withdraw petty-cash change, benefit enrolment, peer nomination, certificate/skill record.
- Also ask first: cancel training session, cancel a booking, remove training content; survey "eNPS pulse" over typed questions, remove a typed survey question.
- Closing these dialogs returns focus to the opener, if it still exists (`components/use-ask.ts`).
- Survey scales: one Tab stop; arrows, Home and End move and select. Each new question heading takes focus.
- Go-live file upload and training video upload use `FileUploader` (drag and drop; wrong file types refused; no second upload while one runs).
- Trip, claim and enrolment wizards say why the main button is disabled.
- Still "browse" to a screen reader inside a labelled group: needs a label prop on the shared `FileUploader`.

Saved pictures (judged from code and specs; none opened or run; check desktop and phone)
- Will differ: `golive` go-live; `learning` matrix.
- May differ with seed state: `learning` training set-up (video item); `petty-cash` float (receive buttons now secondary); `expenses` wizard-bills, `travel` wizard-route and wizard-review, `benefits` enrol (hint shows only when disabled).

Not run: tsc, Vitest, browser tests.
