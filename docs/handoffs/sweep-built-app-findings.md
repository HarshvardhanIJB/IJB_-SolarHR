# Demo sweep on a built app: the lines the allow-list does not name

From the proving run of `claude/sweep-built-app` at `5be164f` on GitHub, 25 Dec 2026: all 18 lanes, the demo story untouched, the sweep opening a built app ([sweep-built-app.md](sweep-built-app.md)). For the demo session: each line needs either data in the demo or a line in `apps/web/e2e/demo/sweep-allowed.ts` with its reason. Nothing here has been acted on and the allow-list was not touched.

- **60 lines over 7 sign-ins; 16 different lines.** 14 are empty messages on record pages, 1 is a screen that refuses the sign-in, 1 is a request the server answers "not found".
- **Every line appeared at both dates** (the release day and six weeks on), so none depends on the date.
- **Sign-ins with no line:** employee, interviewer, itsupport, officeadmin, former, candidate.
- **Record** is the heading of the record page the sweep opened: the first record of that kind it found a link or a row for. "Tab" is the tab or option that was open; "none" means the page as first shown.

## The different lines, and who sees each

| # | Route | Tab | Message | Sign-ins (record) |
| --- | --- | --- | --- | --- |
| 1 | `/staff/hiring/candidates/[id]` | Checks | No assessment has been sent. | admin, hradmin, hrexec, manager (Hema Demo-Iyengar) |
| 2 | `/staff/hiring/candidates/[id]` | Checks | No background check has been started. | admin, hradmin, hrexec (Hema Demo-Iyengar) |
| 3 | `/staff/hiring/candidates/[id]` | Interviews | No decision has been proposed yet. | admin, hradmin, hrexec, manager (Hema Demo-Iyengar) |
| 4 | `/staff/hiring/candidates/[id]` | Interviews | No interviews yet | admin, hradmin, hrexec, manager (Hema Demo-Iyengar) |
| 5 | `/staff/hiring/candidates/[id]` | Notes | No notes yet. | admin, hradmin, hrexec, manager (Hema Demo-Iyengar) |
| 6 | `/staff/hiring/candidates/[id]` | Checks | No references recorded. | admin, hradmin, hrexec (Hema Demo-Iyengar) |
| 7 | `/staff/hiring/candidates/[id]` | Overview | Nothing confirmed yet. Review the resume suggestions or type the details. | admin, hradmin, hrexec, manager (Hema Demo-Iyengar) |
| 8 | `/staff/hiring/offers/[applicationId]` | Summary, Versions1, History | Nobody assigned yet | admin, director, hradmin, hrexec (Gaurav Demo-Bhatt) |
| 9 | `/staff/hiring/onboarding/[caseId]` | none | No document goes with this item. | admin, hradmin (Nikhil Demo-Verma) |
| 10 | `/staff/hiring/openings/[id]` | Links | No tracking links yet. | admin, director, hradmin (Junior Site Engineer (Solar, Rajasthan)) |
| 11 | `/staff/organisation/positions/[id]` | History | No changes have been proposed. | admin, director, hradmin, hrexec, payroll, payrollexec (Chief Executive Officer); manager (Head of Engineering) |
| 12 | `/staff/organisation/positions/[id]` | Job description | No job description yet | admin, director, hradmin, hrexec, payroll, payrollexec (Chief Executive Officer) |
| 13 | `/staff/people/probation/[employmentId]` | none | No letter yet. | admin, hradmin (Mahesh Demo-Prajapati); hrexec (Swati Demo-Deshpande); manager (Neeraj Demo-Kulkarni) |
| 14 | `/staff/people/probation/[employmentId]` | none | No review has been recorded yet. | admin, hradmin (Mahesh Demo-Prajapati); hrexec (Swati Demo-Deshpande); manager (Neeraj Demo-Kulkarni) |
| 15 | `/staff/hiring/openings/[id]` | Applications | You don't have access to this | director (linked from first row of /staff/hiring/openings) |
| 16 | `/staff/hiring/offers/[applicationId]` | none | `approvals.request.get` answered NOT_FOUND errors.core.notFound | manager, payroll, payrollexec |

Lines 1 to 14 are empty messages. Line 15 is a refusal: the director is shown the "Applications" tab of an opening and may not open it. Line 16 is a failed request: the offer page asks for an approval request these sign-ins may not open, and the server answers "not found" (`errors.core.notFound`). The sweep already expects that answer on `/staff/people` (`EXPECTED_NOT_FOUND` in `sweep.spec.ts`), not on this page.

## What the allow-list holds for these screens today

- `/staff/hiring/candidates/[id]`: two entries, both for the record Gaurav Demo-Bhatt, tab Checks ("No assessment has been sent.", "No background check has been started."). The built app opens Hema Demo-Iyengar as the first candidate.
- `/staff/hiring/offers/[applicationId]`, `/staff/hiring/onboarding/[caseId]`, `/staff/hiring/openings/[id]`, `/staff/organisation/positions/[id]`, `/staff/people/probation/[employmentId]`: no entry at all. The sweep on a dev server never reported an empty message on these record pages; the handoff says why that is likely.

## By sign-in

### admin (14)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No assessment has been sent. |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No background check has been started. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No decision has been proposed yet. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No interviews yet |
| `/staff/hiring/candidates/[id]` | Notes | Hema Demo-Iyengar | No notes yet. |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No references recorded. |
| `/staff/hiring/candidates/[id]` | Overview | Hema Demo-Iyengar | Nothing confirmed yet. Review the resume suggestions or type the details. |
| `/staff/hiring/offers/[applicationId]` | Summary, Versions1, History | Gaurav Demo-Bhatt | Nobody assigned yet |
| `/staff/hiring/onboarding/[caseId]` | none | Nikhil Demo-Verma | No document goes with this item. |
| `/staff/hiring/openings/[id]` | Links | Junior Site Engineer (Solar, Rajasthan) | No tracking links yet. |
| `/staff/organisation/positions/[id]` | History | Chief Executive Officer | No changes have been proposed. |
| `/staff/organisation/positions/[id]` | Job description | Chief Executive Officer | No job description yet |
| `/staff/people/probation/[employmentId]` | none | Mahesh Demo-Prajapati | No letter yet. |
| `/staff/people/probation/[employmentId]` | none | Mahesh Demo-Prajapati | No review has been recorded yet. |

### director (5)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/hiring/offers/[applicationId]` | Summary, Versions1, History | Gaurav Demo-Bhatt | Nobody assigned yet |
| `/staff/hiring/openings/[id]` | Links | Junior Site Engineer (Solar, Rajasthan) | No tracking links yet. |
| `/staff/hiring/openings/[id]` | Applications | (linked from first row of /staff/hiring/openings) | You don't have access to this |
| `/staff/organisation/positions/[id]` | History | Chief Executive Officer | No changes have been proposed. |
| `/staff/organisation/positions/[id]` | Job description | Chief Executive Officer | No job description yet |

### hradmin (14)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No assessment has been sent. |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No background check has been started. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No decision has been proposed yet. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No interviews yet |
| `/staff/hiring/candidates/[id]` | Notes | Hema Demo-Iyengar | No notes yet. |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No references recorded. |
| `/staff/hiring/candidates/[id]` | Overview | Hema Demo-Iyengar | Nothing confirmed yet. Review the resume suggestions or type the details. |
| `/staff/hiring/offers/[applicationId]` | Summary, Versions1, History | Gaurav Demo-Bhatt | Nobody assigned yet |
| `/staff/hiring/onboarding/[caseId]` | none | Nikhil Demo-Verma | No document goes with this item. |
| `/staff/hiring/openings/[id]` | Links | Junior Site Engineer (Solar, Rajasthan) | No tracking links yet. |
| `/staff/organisation/positions/[id]` | History | Chief Executive Officer | No changes have been proposed. |
| `/staff/organisation/positions/[id]` | Job description | Chief Executive Officer | No job description yet |
| `/staff/people/probation/[employmentId]` | none | Mahesh Demo-Prajapati | No letter yet. |
| `/staff/people/probation/[employmentId]` | none | Mahesh Demo-Prajapati | No review has been recorded yet. |

### hrexec (12)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No assessment has been sent. |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No background check has been started. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No decision has been proposed yet. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No interviews yet |
| `/staff/hiring/candidates/[id]` | Notes | Hema Demo-Iyengar | No notes yet. |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No references recorded. |
| `/staff/hiring/candidates/[id]` | Overview | Hema Demo-Iyengar | Nothing confirmed yet. Review the resume suggestions or type the details. |
| `/staff/hiring/offers/[applicationId]` | Summary, Versions1, History | Gaurav Demo-Bhatt | Nobody assigned yet |
| `/staff/organisation/positions/[id]` | History | Chief Executive Officer | No changes have been proposed. |
| `/staff/organisation/positions/[id]` | Job description | Chief Executive Officer | No job description yet |
| `/staff/people/probation/[employmentId]` | none | Swati Demo-Deshpande | No letter yet. |
| `/staff/people/probation/[employmentId]` | none | Swati Demo-Deshpande | No review has been recorded yet. |

### manager (9)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/hiring/candidates/[id]` | Checks | Hema Demo-Iyengar | No assessment has been sent. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No decision has been proposed yet. |
| `/staff/hiring/candidates/[id]` | Interviews | Hema Demo-Iyengar | No interviews yet |
| `/staff/hiring/candidates/[id]` | Notes | Hema Demo-Iyengar | No notes yet. |
| `/staff/hiring/candidates/[id]` | Overview | Hema Demo-Iyengar | Nothing confirmed yet. Review the resume suggestions or type the details. |
| `/staff/organisation/positions/[id]` | History | Head of Engineering | No changes have been proposed. |
| `/staff/people/probation/[employmentId]` | none | Neeraj Demo-Kulkarni | No letter yet. |
| `/staff/people/probation/[employmentId]` | none | Neeraj Demo-Kulkarni | No review has been recorded yet. |
| `/staff/hiring/offers/[applicationId]` | none | none | `approvals.request.get` answered NOT_FOUND errors.core.notFound |

### payroll (3)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/organisation/positions/[id]` | History | Chief Executive Officer | No changes have been proposed. |
| `/staff/organisation/positions/[id]` | Job description | Chief Executive Officer | No job description yet |
| `/staff/hiring/offers/[applicationId]` | none | none | `approvals.request.get` answered NOT_FOUND errors.core.notFound |

### payrollexec (3)

| Route | Tab | Record | Message |
| --- | --- | --- | --- |
| `/staff/organisation/positions/[id]` | History | Chief Executive Officer | No changes have been proposed. |
| `/staff/organisation/positions/[id]` | Job description | Chief Executive Officer | No job description yet |
| `/staff/hiring/offers/[applicationId]` | none | none | `approvals.request.get` answered NOT_FOUND errors.core.notFound |
