# Message delivery and calendar feeds (INT-03)

**Who can read what (needs the owner's word before landing):**
- A person's calendar address opens, with no sign-in and no site password, their approved leave dates, holidays, interview role titles and booked training. Anyone holding the address can read it.
- Administrators with `notifications.template.manage` see who was messaged, part of the address or number, why one failed, and **for waiting ones what kind of notice it is** (never its text); messages of confidential cases are left out.
- With SMTP set (once a mail library is added), a new account's invitation link is e-mailed to the person instead of shown to the administrator.

**Sign-in files touched (for the third review):** `packages/core/src/auth/{auth,provision}.ts`, `auth/admin/{shared,changes,invitations}.ts`; tests `auth/{auth,exit-access}.int.test.ts`, `auth/admin/access-admin.int.test.ts`.
**Shared table changed (approved):** migration 0072 adds a trigger on `users`: disabling a login ends its calendar address (marks it, so the person can be told), nothing else.
**Change in behaviour (accepted):** a real site with no settings keeps messages waiting 3 days (count shown on the screen), then marks them not sent; before, they failed within minutes.
**Exists:** SMTP composition and failure rules (**no mail library yet, so no e-mail leaves**), generic HTTPS SMS/WhatsApp sender, template ids per message, screen Settings › Company › Message delivery (waiting rows, pause, failures by reason, send again), calendar feed on the Security page, tables `notification_channel_templates`, `notification_delivery_extras`, `notification_channel_states`, `calendar_feeds`.
**Rules:** sent only on a positive reply (`…_GATEWAY_SUCCESS`). One message never pauses a channel: two different recipients in a row, or a failed test. Nothing over 3 days old goes out. Bad recipient or content: failed. No answer: one more try, then "not confirmed". Whatever ends a person's other sessions ends their feed, audited; making one tells the person in the app.
**Owner sets (web and worker):** `SMTP_HOST/PORT/USER/PASSWORD/FROM`, `SMS_GATEWAY_URL/AUTH_HEADER/AUTH_VALUE/BODY`, `WHATSAPP_GATEWAY_…` (docs/DEPLOY.md).
**Company to answer:** which mail, SMS and WhatsApp providers; DLT and WhatsApp template ids; how WhatsApp consent is taken and recorded (none added).
**Left open:** `nodemailer` and its transport (the owner has been asked); phone sign-in codes are not wired to the SMS gateway; hand-written candidate SMS stay refused on a real site (no template). Interview e-mails carry a calendar file; training and joining send no mail, so they have none.
**Not checked:** pictures of the company settings screens and the Security page need a laptop run. SMTP's TLS has no code until the mail library is in: review it then.
**Landing:** regenerate migration 0072 last, after 0067–0071, so no earlier number carries a later `when`; re-append the trigger.
**Weak:** gateway replies are unproven against a real provider; "send again" uses the address the message had; a feed revives on rehire if never asked in between; feed addresses appear in host request logs. The go-live checklist lists import steps only, so nothing there says that no channel is set up or that nobody holds `notifications.template.manage`. A feed survives a sign-out only if the database refuses the record, the mark and the delete alike.
