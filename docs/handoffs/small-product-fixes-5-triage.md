# Small product fixes 5: every item of the two board rows

Rows "Small fixes 3" and "Found in passing, not placed", checked against `main` at `bb103608` by reading code. **Fixed** is on `claude/small-fixes-5-66f39c`, **pay** on `claude/small-fixes-5-pay`.

## Small fixes 3

| Item | Outcome |
| --- | --- |
| Native date and month inputs | Already fixed (`small-product-fixes-3.md`; a `type="date"` left in onboarding draws the shared picker) |
| Shift and pattern sheets with an empty "Effective from" | Already fixed (`small-product-fixes-3.md`) |
| Replacement requisition says a moved holder left | Already fixed (`previous-holder.ts`) |
| Loaded lists hidden by a failed refresh; lists with no error or retry; untitled load error | Already fixed (`small-product-fixes-3.md`, `refresh-failure.test.ts`) |
| Weekday names west of UTC; "Sep" and "Sept" on screens | Already fixed; the run's approval titles fixed here. Printed settlement statements keep "Sep" |
| Payment dialog date; bank-file dialog with no failed state | Already fixed (`small-product-fixes-3.md`) |
| Org chart speed tests fail at exactly 100 ms | Fixed: the median of three passes is judged, same limit |
| Joining browser tests rely on the attendance clock of other groups | Fixed: pinned and restored in `joining/flow.spec.ts` |
| Period close confirmer, settlement references, queued run cancel, seat-move letter, bank ordinal, bonus lock order, late asset clearance, held pay after access ends, second hold, release slips, missing item after exit, contract ends, knock-out rules, company page round trip | Already fixed (`small-product-fixes-3-pay.md`) |
| Refusal texts on interviews, assessments and offers; "Closed by HR"; menu shortcut contrast; "Submit application" at 360 px | Already fixed (`small-product-fixes-3.md`) |
| Shell pictures' 0.5 % tolerance hides a new navigation entry | Left: a pin of each role's entries would break packages still adding them |
| `owners.int.test.ts` builds its sample PDF twice | Already fixed (`core/src/documents/test-files.ts`) |
| Navigation access runs queries at once | Already fixed (`32a79908`) |
| Rule packs browser tests sometimes fail at their date check | Left: cause not found by reading, not reproduced |
| Browser tests' database clients give up after 3 seconds | Fixed: 13 support files use the test client |
| Nothing says who is covered by ESIC before a payroll | Left: a feature |
| Query watch: a thrown query, and cursors | Fixed for a thrown query; no cursor is used, left |
| Pictures may differ by 0.5 %; assert the words | Left: guidance, not a fault |
| Yearly tax declaration | Already fixed (the tax package landed) |
| Pay from another entity as an earlier employer | Left: CA |
| Later groups run on earlier groups' clocks | Left: how Playwright orders teardowns; the joining flow now sets its own |
| Contrast scans measure rows while they fade in (headcount, showcase, any table) | Fixed: one shared wait, no spec keeps its own |
| Seeding in every test file is slow | Left: a package of its own |
| Approvals never routed to the HR executive | Left: owner |
| "Issue employee code" covers the heading at 360 px | Fixed |
| A run left `running` by a dead worker | Fixed: queued again once after 10 minutes if no compute holds it; failed, with words, if left again |
| Reading periods creates past months | Left: needs a decision on the first month |
| Upgrade test for the demo story | Left: nightly test infrastructure |
| Saved pictures within tolerance are stale | Left: needs one regeneration |
| Attendance sign-off loads the period twice | Left: speed only; the second read follows the write |
| Demo story has no travel, loans, revisions, increments, goals | Left: a package of its own |
| Demo story test near its 180 s limit | Already fixed (`bdfdaeaa`) |
| Settlement does not read loan balances or unsettled advances | Left: still so (it takes only what that month's pay run would); recovering the whole balance at exit is a pay rule for the owner |
| Database pool of 10 and ten bank files at once | Left: needs ten makers for one month |
| Candidate timeline silent when its refresh fails | Fixed |
| Loans list test's 15 s on a cold page | Fixed: routes warmed in the setup |
| Rules browser reset leaves "No rule" in a picture | Left: needs a picture |
| Invented PANs and accounts collide between stories | Fixed: from a hash of the whole prefix |

## Found in passing, not placed

| Item | Outcome |
| --- | --- |
| Statutory leave register's opening equals its closing | Fixed |
| Wizard swaps steps without moving page or focus | Focus already fixed (`e6188e5b`); scroll fixed |
| A stored rule pack cannot gain a field | Left: design change |
| Administrator reads everyone's pay | Left: owner |
| DataTable fade fails accessibility scans | Fixed: shared wait |
| Scan hangs inside a `sandbox=''` frame | Left: the specs that meet one load it with scripts for the scan |
| Timesheets: set-aside hours, lock order, lost note, typed minutes | Fixed |
| Learning: id order, coming rule cancels a mover, credit window | Fixed |
| Learning: own-assignment block on system cancellations | Fixed (pay: it is an access rule) |
| Pay run and recompute query counts | Left: speed only |
| All loss of pay month pays flat components | Left: owner and CA |
| Leaver before go-live cannot be settled by a run | Left: owner |
| Settlement screen has no words for engine issues | Already fixed (`fc58c60f`) |
| Company column headings in two muster tests | Already fixed (`1c5cd2c4`) |
| Browser groups that cannot run on a built app | Left: owner |
| Sandwiched day off on the statutory muster; overtime cover; ESI ceiling; primary-text values; ESI part month | Left: owner and CA |
| Late exit and loss of pay; overtime off; demo sweep line | Left: own branches (the demo banner is gone since `2a3f3330`) |
| Loan instalment missing from the supplementary run | Fixed (pay) |
| Vault purge screen, kit checklist lines | Left: features |
| 15 px root font makes 44 px targets 41 px | Left: changes every picture |
| `real` group on the development server; two branches in one push; web type check near the memory limit | Left: CI work |
| Tax test searching a string with random ids | Already fixed |
| Settlement takes the first pay group by code | Fixed (pay) |
| Exit rejection needs a comment on the server | Fixed |
| Supplementary run takes in every unpaid member | Fixed (pay): listed as left out until HR includes them |

## Added by the master session

| Item | Outcome |
| --- | --- |
| Demo sweep findings of 25 December | Four commits brought over; the offers approval reference is pay |
| Travel recovery, expenses and leave encashment not in supplementary runs | See `small-product-fixes-5-pay.md` |
| Anything assuming an online signature | Not wanted (owner, 28 December); nothing on these rows was built for one |
