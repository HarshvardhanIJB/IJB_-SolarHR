# UI WP-D: careers and candidate portal

**What exists.** Careers, the candidate portal and candidate sign-in in the personal register. UI only: no query, input, permission or link target changed.

- **Careers:** `/careers` opens with the company's name and the count and places of open roles, then one list of rows (`openings-list.tsx`). `opening-detail.tsx` shows the facts as label and value pairs; HR's preview of an opening uses it too. "Apply now" sits on a strip that stays in view.
- **`components/careers/back-link.tsx`:** the 44 px back link of every career and candidate page.
- **Formalities:** the overview runs joining date, "{done} of {total} done", one button, numbered steps, company forms. In candidate mode `SectionCard` is a flat part of the page; HR's assisted mode keeps the card.
- **Company forms:** `needsOf` in `kit-candidate.tsx` gathers what the forms wait for into one list of links. Settled forms are one line. Boxes signed by hand use `SignedDocumentCard`; on-screen signing is as before.
- **New optional props:** `StatusBadge own`, `KitStatusBadge own`, `SlotRow own`, `QuestionFields byRow`. Without them HR's screens draw as before.
- **Welcome page** (candidate and staff side share it): where and when, report, tasks and policies, then what to bring, plan, people.
- **Offer:** pay, terms and letter, then the answer in the page instead of a floating bar.

**Deviations.** The scan upload is not offered on a form whose joiner boxes are signed only online: the server never counts a scan for those. `progress-percent` stays in the page as a hidden element because `e2e/onboarding/flow.spec.ts` reads it; remove both together.

**Open.** Not type-checked, not seen in a browser, saved pictures need new baselines. A company description needs a field of its own. The sign-in frame shows the product's name: `(auth)/layout.tsx` does not load the company's. `offers/breakdown-table.tsx` still has the old amber box and its own money format.
