# Overtime for eligible staff, part B

## What changes when HR classes someone eligible

- **Only overtime approved beforehand is paid to them.**
- **It is paid even where their grade's policy says the grade gets no overtime.** The class is HR's decision about that person, made by two people, and the approval rule is the company's own.

Both are part A, already on `main`. **Part B, with every setting off, changes nobody's pay against `main`** and refuses nothing: an eligible person is paid by their grade's formula on the company's count (tests: `extras.test.ts`).

With everything off, these still differ from `main` for an eligible person; all intended, none changes pay or refuses anything:

- The quarterly flag HR sees counts statutory hours against the lower of the central and the state figure.
- The close keeps their statutory figures and the month's overtime register.
- A settlement waits while approved extra work sits in an unclosed month, or a request is undecided.
- A request records consent, and HR sees weeks past 48 hours marked on the unapproved list.

Branch `claude/overtime-eligible`, migration 0068. **Pay: the owner approves before it lands.** The law supplies the default figures and the comparison; HR decides what binds.

For information: with the floor off, today's formula in Maharashtra gives about ₹2,222 against a statutory ₹2,500 for 10 hours on wages of ₹26,000.

## Company choices (Company → Overtime; two people; approved changes are audited)

A choice applies from the first pay period that starts on or after the day it is approved, never to a period already begun. The card says from which month.

| Choice | Default | Off | On |
| --- | --- | --- | --- |
| Pay at least the statutory figure | off | priced as today | larger of the company figure and twice the hourly wage on statutory hours |
| Count hours the statutory way | off | the company's count against the shift | the company formula on hours past 8 a day or 48 a week; can pay more or less |
| Refuse past the quarterly limit | off | approver sees it, HR has it listed | approval refused |
| Hold the close for an overdue rest day | off | recorded and shown | the month cannot close |
| Hold the close for an unverified register | off | verification optional | the month cannot close |
| Rest day for a public holiday too | off | weekly offs only | holidays also |
| Weekly-off and public holiday pay | the larger | (arises only with one of the first two on) | or both |
| Multiple of wages | 2 | (used only by the floor; never under 2) | |

## What is shown whatever the choices

- **Both figures:** the register and its export give the hours counted and the statutory hours. HR with pay access sees, per person, what was paid, what the statutory rule would give and the difference. It is on no payslip and warns no employee.
- **Statutory working:** each week (from midnight Saturday) on a daily and a weekly basis, the larger taken, up to the minutes approved; a part hour of 15 to 30 minutes is half an hour, over 30 an hour. A week across two periods pays its weekly extra where it ends.
- **Consent:** asking is consent. A manager's proposal counts only once the worker accepts; refusal is recorded and has no consequence.
- **Rest days:** owed for each approved weekly off worked, due by the end of the second month after; HR records the day given.
- **Register:** HR verifies it, never someone in it or who approved anything in it. If it changes afterwards (a late device log, a recomputed day, a rest day given) it says who verified it, when, and that it has changed; it is verified again the same way. The export says the same.
- **Proposals not answered:** listed at the month close, hold nothing, and lapse with it; both people are told.
- **Daily and weekly hours:** 8 and 48 are where overtime begins, not ceilings. The approver sees them; nothing is refused for crossing them.
- **Leaving:** a settlement waits while approved overtime sits in an unclosed month (the month of the day, and where a statutory figure binds, the month its week's extra falls in) and while a request is still waiting for a decision. A week that ends after the last working day is paid with the leaving month.

## Statutory values (none signed off)

| Value | Source | Status |
| --- | --- | --- |
| 8 hours a day, 6 days a week, week from Saturday midnight, twice the wages | OSH Code ss.25, 26, 2(1)(zzk), 27 | read in the official copy |
| 48 hours a week, ÷26, 144 hours a quarter, rounding, 2 rest days a week | Central Rules 2026 rr.69, 68 | read; state rules to confirm |
| Rest day within two following months; supervisor wage ₹18,000 | ss.26(3), 2(1)(zzl) | assumed |

The 144-hour proviso sits under the sub-rule for dock, mine and construction work. Where the state's quarterly figure is lower (Maharashtra 125), the lower is used.

## For HR, and their adviser if they want one

1. Which law governs each site and office: the OSH Code with state rules, or the state's Shops Act? So 8 or 9 hours a day, and 125 or 144 hours a quarter? The comparison uses 8.
2. Company policy says unapproved hours earn nothing. Weeks past 48 with such hours are marked on the unapproved list.
3. Is FORM XV or a state form the register?
4. Work on a public holiday follows the weekly-off choice (the larger of holiday pay and overtime, or both). Is that right for holidays?

## Judgement calls

- **One case not covered:** a month already closed before an exit is recorded, with the last working day on its last day and a week running into the next month: that week's extra is not picked up.

- A proposal nobody has answered does not block the close.
- The quarterly figure counts overtime worked plus what is approved ahead, each in full.
- The register's amounts per day are the month's figures shared by hours.
- A public holiday that falls on a weekly off counts as a holiday.
- **For HR:** someone eligible whose grade gives comp off for a weekly off gets both the comp off and the statutory rest day. They are separate balances; say if one should stand for the other.
- What was verified is kept on the verification itself; there is no separate table of entries.

## The demo company

The pay floor is on, dated from the story's first month (the one raw insert; the set-up service dates a change from its approval). Eligible: the interviewer and IT support logins. Exempt: the office administrator and the payroll executive. Joiners default to exempt. Two Sundays' rest days are owed or overdue and one is given; a week past 48 hours and long weekdays are paid; comp off is earned, taken, lapsed and about to lapse; a request stands in each state; each closed month's register is verified. **Written, not run.** Without the story it is not known that every step is accepted.

The demo's holiday-work policy was not changed: it pays L7 to L9, which in the demo cast are the junior grades, while the part B brief says it pays the seniors.
