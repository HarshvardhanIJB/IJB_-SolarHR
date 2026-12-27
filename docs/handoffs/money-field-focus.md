# Money fields pulled the keyboard focus back (claude/offers-date-focus)

**Fault.** The shared money field (`packages/ui/src/components/money-input.tsx`) selected its text one
frame after taking the focus, and in Chromium `select()` also takes the focus. Tab through two money
fields within one frame (a busy page, a held key) and they took it from each other on every frame.
Seen as a keyboard user unable to get past the offer builder's two date pickers, now and then.
It was there since the design system first landed.

**Fix.** The field selects only if it still has the focus, and drops the pending frame on blur and on
unmount. No screen changed.

**Where to look.** Every screen with two or more money fields had this, for example: the offer
builder (annual pay, current pay), the expense bill form (taxable value, CGST, SGST, IGST, cess) and
the requisition wizard (budget from, budget to).

**Tests.** Both move through two money fields and on between two frames, then expect the focus to
stay where it went: `apps/web/e2e/showcase/keyboard.spec.ts` (the shared component, on the inputs
showcase page) and `apps/web/e2e/offers/keyboard.spec.ts` (the screen where it was found). There is
no component test: the repo has no DOM test environment, and jsdom's `select()` moves no focus.
