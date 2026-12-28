# Overtime for eligible staff, part B

Branch `claude/overtime-eligible`, migration 0067. **Pay: the owner approves before it lands.**

The law supplies the default figures and the comparison. HR decides what binds.

## Nothing statutory binds until HR switches it on

With the defaults, part B changes nobody's pay and refuses nothing. An eligible person is paid as on `main`, by their grade's formula on the company's count (tests: `extras.test.ts`).

Part A, already on `main`, still applies to someone classed eligible: only overtime approved beforehand counts, and it counts even where their grade is not overtime-eligible. So classing an unclassed person can change their pay; part B adds nothing to that.

For information: with the floor off, today's formula in Maharashtra gives about ₹2,222 against a statutory ₹2,500 for 10 hours on wages of ₹26,000.

## Company choices (Company → Overtime; two people; approved changes are audited)

| Choice | Default | Off | On |
| --- | --- | --- | --- |
| Pay at least the statutory figure | off | priced as today | larger of the company figure and twice the hourly wage on statutory hours |
| Count hours the statutory way | off | the company's count against the shift | the company formula on hours past 8 a day or 48 a week; can pay more or less |
| Refuse past the quarterly limit | off | approver sees it, HR has it listed | approval refused |
| Refuse past the daily limit | off | shown | no extra work past 8 hours in a day, which rules out most overtime after a full shift |
| Refuse past the weekly limit | off | shown | no extra work taking the week past 48 hours |
| Hold the close for an overdue rest day | off | recorded and shown | the month cannot close |
| Hold the close for an unverified register | off | verification optional | the month cannot close |
| Rest day for a public holiday too | off | weekly offs only | holidays also |
| Weekly-off pay | the larger | (arises only with one of the first two on) | or both |
| Multiple of wages | 2 | (used only by the floor; never under 2) | |

## What is shown whatever the choices

- **Both figures:** the register and its export give the hours counted and the statutory hours. HR with pay access sees, per person, what was paid, what the statutory rule would give and the difference. It is on no payslip and warns no employee.
- **Statutory working:** each week (from midnight Saturday) on a daily and a weekly basis, the larger taken, up to the minutes approved; a part hour of 15 to 30 minutes is half an hour, over 30 an hour. A week across two periods pays its weekly extra where it ends.
- **Consent:** asking is consent. A manager's proposal counts only once the worker accepts; refusal is recorded and has no consequence.
- **Rest days:** owed for each approved weekly off worked, due by the end of the second month after; HR records the day given.
- **Register:** HR verifies it, never someone in it or who approved anything in it.
- **Leaving:** a settlement waits while approved overtime sits in an unclosed month, and names the month.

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

## Judgement calls

- A proposal nobody has answered does not block the close.
- The limits count overtime and hours worked plus what is approved ahead; future rostered days not yet worked are not counted in the week.
- The register's amounts per day are the month's figures shared by hours.
- A public holiday that falls on a weekly off counts as a holiday.
- What was verified is kept on the verification itself; there is no separate table of entries.

## Not done

The demo company: classes, requests in each state, the floor switched on with a paid example on both bases, rest days owed and overdue, a verified register, comp off history. The demo's holiday-work policy was not changed: it pays L7 to L9, which in the demo cast are the junior grades, while the part B brief says it pays the seniors.
