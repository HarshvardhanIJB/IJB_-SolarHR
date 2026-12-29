# Overtime for eligible staff, part B

## What changes when HR classes someone eligible

- **Only overtime approved beforehand is paid to them.**
- **It is paid even where their grade's policy says the grade gets no overtime.** The class is HR's decision about that person, made by two people, and the approval rule is the company's own.

Both are part A, already on `main`. **Part B, with every setting off, changes nobody's pay against `main`** and refuses nothing: an eligible person is paid by their grade's formula on the company's count (tests: `extras.test.ts`).

With everything off, these still differ from `main` for an eligible person; all intended, none changes pay or refuses anything:

- The quarterly flag HR sees counts statutory hours against the lower of the central and the state figure.
- The close keeps their statutory figures and the month's overtime register.
- A settlement whose figures do not hold approved extra work, or with a request undecided, cannot be sent until HR chooses: wait, or settle now and owe it (see Leaving).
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
- **Weekly offs and holidays:** where the company pays the larger, holiday-work pay comes off only the overtime its own week's days off added.
- **A rejected month** is paid by neither count and says so in the register, the comparison and the export. Only a person reverses it: a change that alters what it would pay sends it back to be decided.
- **A closed month's register** is as the close kept it, except rest days, which show as they stand today.
- **Periods closed out of order:** where holiday work is netted against overtime (a statutory figure binds and the company pays the larger), a month holds its close while holiday work of an earlier open month counts against it.

## Leaving (new: HR chooses; nothing waits by itself)

- While the leaving month is open (with approved work, or only a week's extra running into it), or a request or a proposal is undecided, the settlement says so and cannot be sent until HR picks **Close the month first** or **Settle now**.
- **Settle now:** the settlement goes on without that month's extra work, says so on the screen and on its statement (hours, days, month), and records it as **owed**. Loss of pay of a month not yet closed is not in the figures either (as on `main`): where there is some, the leaving month's run differs from what was approved, will not lock, and the settlement is computed again once the month is closed. Nothing is lost.
- Every attendance month after the one the settlement reads, up to the last day (the days after the 25th), is recorded as owed without asking, so a request raised later is paid too. On `main` no run pays it.
- **Owed work** is listed on every month's close until paid. Once its month is closed, payroll adds the person to a supplementary run as a former employee; that run pays it, once. The leaving month's own run leaves it out.
- A week that ends after the last working day is paid with the leaving month.
- **Undecided work** is recorded as owed by its month with no hours: approved afterwards it is paid after exit, and a month that closes with nothing to pay owes nothing.
- **A request raised after approval, in the month the settlement reads, where nothing was open:** no owed row is made. The leaving month's run then differs from the approved figures, will not lock, and the settlement must be reopened and computed again. Nothing is lost. The settlement says that work has been asked for since it was approved.
- **A payment after exit that is held** counts as paid once its run locks: the release pays that same result.
- **Taken on again:** the new job's pay is never touched, and no payment after exit ever pays what was owed, even after they leave again. The month's close lists it as "rehired"; HR checks what their pay already included (a rehire in the same attendance month is paid that month's hours whole), settles the rest by an adjustment, and closes the month on the settlement as **settled by adjustment**.
- **Closing an owed month by hand takes a second person:** someone who may approve settlements and did not prepare, check or approve this one, and is not the person. Only once the month is closed, so there is something to settle (the dialog shows its hours, days and amount). They give a note and what paid it (an adjustment's id or a pay-run month; approved adjustments are offered, none is required). It then leaves every list, and shows as settled by adjustment on the settlement's history (with the closed month's hours and days, for whoever may open the settlement), in its warnings, on its statement (drawn again), in the register, its export and the comparison. The amount the closed month came to is sealed, and shown only with the settlement's figures (behind the same reason and audit entry). **A company needs a fourth person who may approve settlements** (admin, HR admin or director by default), or the owner's decision to relax the rule; without either, such a month cannot be closed.
- **No wage to price it** (the floor binds and the pay has no statutory wage): the settlement does not go ahead until the pay structure is put right.
- Recording, replacing, removing and paying what is owed are each audited (person and month, no amount).
- **A settlement with nothing payable** stays approved until a run of the leaving month carries it and its payment is recorded. Between those two, owed work alone may go past it (anything else is refused, and the run warns where money is due, also once the settlement is paid and the balance is not recorded as recovered). Approved after the month's regular run was locked without the person, a supplementary run of that month carries it, with nothing to pay, and recording its payment marks it paid (`nothing-payable.int.test.ts`); HR does nothing else.
- **Where no pay run can be made for the month they left** (the pay group is not active, has no settings for that month, or they are in none), the settlement cannot be paid and nothing can be paid to them after leaving until that is put right. This is as on `main`; the refusal and the former-employee picker now name the month and the cause.
- A run locked before the settlement existed counts as carrying it: it has recorded the last salary, which is what the tax on a later payment depends on.
- A month on record with no hours is removed when the run that read it is locked and there was nothing to pay: until then the month can be reopened and a late request approved.
- The run leaves a month out by the job the settlement ended, so correcting its end date afterwards does not pay the month twice.
- **A person who cannot be added yet** (settlement not paid) is listed in the former-employee picker, greyed, with the reason; the month's close names the run to wait for.
- A row is marked paid only where the run paid money for it; a month priced at nothing stays listed.
- A month closed again with more after it was paid is listed as a difference, to be settled by an adjustment and then closed on the settlement the same way, with its figure.
- The register, its export and the comparison say "paid after exit" where the month's run paid nothing for it (never after a death); a run says, for each owed month it has no money for, that the month waits to close or cannot be priced.
- **Settling now does not by itself pay anyone sooner.** A settlement is paid by the leaving month's pay run, and a run computes only once its attendance month has closed (as on `main`). See question 5.
- After a death nothing is paid after exit through payroll: the owed work stays listed, to be paid to whoever is entitled outside it.
- **A leaving month already paid in full before any settlement existed** cannot be settled here (as on `main`). From reading, not tested: a draft of it can never be approved, so nothing refuses a payment after exit, its owed months stay listed and no run pays them. HR pays those by an adjustment and cancels the draft.

## Statutory values (none signed off)

| Value | Source | Status |
| --- | --- | --- |
| 8 hours a day, 6 days a week, week from Saturday midnight, twice the wages | OSH Code ss.25, 26, 2(1)(zzk), 27 | read in the official copy |
| 48 hours a week, ÷26, 144 hours a quarter, rounding, 2 rest days a week | Central Rules 2026 rr.69, 68 | read; state rules to confirm |
| Rest day within two following months; supervisor wage ₹18,000 | ss.26(3), 2(1)(zzl) | assumed |

The 144-hour proviso sits under the sub-rule for dock, mine and construction work. Where the state's quarterly figure is lower (Maharashtra 125), the lower is used.

## For the owner, first

- **This changes when a month can close, for everyone, with every setting off.** The close now waits while anyone has an approved day with time over that is not in that month's overtime figures (never worked out, worked after it was, or worked longer since). Overtime is worked out again, under Overtime, and the close goes on. It does not wait for a rejected request, a class that is not paid overtime, or a day with no time over. On `main` such a month closes and that day is paid to nobody, with nothing said.
- **Settling now does not pay sooner.** A settlement is paid by the leaving month's pay run, and that run computes only once the month is closed, as on `main`.
- **The deadline is two working days.** Code on Wages, 2019, s.17(2): wages are paid within two working days of removal, dismissal, retrenchment or resignation (read in the [PDUNASS copy](https://pdunass.epfo.gov.in/wp-content/uploads/pdunass-documents/research/e-resources/labour-codes/code-on-wages-2019.pdf)); s.17(3) lets the appropriate government set another limit. So a mid-month leaver is normally paid late. How should this be handled? This branch does not try to.
- **Owed extra work is paid in full, not set against money due from the person.** A settlement with a recoverable balance records both; the after-exit run nets nothing. Should it be set off? This branch does not.
- **Nothing is paid after leaving before the last salary, because tax depends on the order.** A payment after exit is taxed on what has been recorded by then, and the leaving month's run never counts a later month's payment. Paid the other way round, the tax on that payment is deducted by neither run, with nothing refusing or warning (measured: ₹6,290 on ₹27,303 at a high salary). So a person with an approved settlement not yet paid is refused as a former employee, with words saying to pay the leaving month's run first. The one exception, for a settlement with nothing payable, opens only once the locked run that carries it exists. **Still open on `main`, from reading the code:** a settlement not yet approved does not refuse a bonus after exit, so the same tax can be missed there. No case was found where owed extra work must be paid before the last salary; where a settlement is held (clearance, dispute), the owed work waits with it.
- **A gap on `main`:** a leaver's extra work after the 25th (after the attendance month their last pay reads) is paid by no run. This branch records it as owed and pays it after exit.

## For HR, and their adviser if they want one

1. Which law governs each site and office: the OSH Code with state rules, or the state's Shops Act? So 8 or 9 hours a day, and 125 or 144 hours a quarter? The comparison uses 8.
2. Company policy says unapproved hours earn nothing. Weeks past 48 with such hours are marked on the unapproved list.
3. Is FORM XV or a state form the register?
4. Work on a public holiday follows the weekly-off choice (the larger of holiday pay and overtime, or both). Is that right for holidays?

## Screens not yet on the new design

These are new on this branch and use cards and lists, as their neighbours do. None has had a screen-by-screen pass on the "Drawing office" design (`docs/DESIGN.md`), and none has been looked at in a browser:

- the overtime register and the statutory comparison (Attendance → Overtime);
- the overtime rules card (Company → Overtime);
- rest days and proposing work (Attendance → Extra work);
- the extra-work choice on a settlement.

## Judgement calls

- Where a week straddles two periods and the earlier one paid the company's figure, not the statutory one, its holiday pay is not fully set against the later top-up: the employee is paid more, never less.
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
