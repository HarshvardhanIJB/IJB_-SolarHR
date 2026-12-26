# UI fixes: home, sign-in, setup, candidate entry

Behaviour changes, not just presentation:

- Setup form: the client requires every field but the phone; email and phone input types changed.
- Home punch ignores presses and shows loading for the whole press (location, request, refresh).
- Revoking a session (one or all others) now shows error toasts.
- Phone suggestion rows gain a swipe action that marks a suggestion noted (a mutation).
- OTP boxes are read-only, not disabled, while a request runs.

`(staff)/loading.tsx` streams, so these now answer 200 where they answered "not found". None looks up
a record, so nothing about existence leaks, and no spec relies on the status:

- `/staff/hiring/analytics/[unknown measure]`
- `/staff/payroll/opening/batches/[non-uuid]`, `/staff/payroll/opening/people/[non-uuid]`
- `/staff/tax/declarations/[non-uuid]`
- `/staff/settings/suggestions` with demo off
- `/staff/organisation/chart/stress` in production

Saved screenshots will differ (home, front page, auth screens): sessions do not update pictures.
