# Message delivery and calendar feeds (INT-03)

**Who can read what (needs the owner's word before landing):**
- A person's calendar address opens, with no sign-in and no site password, their approved leave dates, holidays, interview role titles and booked training. Anyone holding the address can read it.
- Administrators with `notifications.template.manage` see who was messaged, part of the address or number, and why one failed, not what it was about; messages of confidential cases are left out.
- With SMTP set (once a mail library is added), a new account's invitation link is e-mailed to the person instead of shown to the administrator.

**Shared table changed (approved):** migration 0072 adds a trigger on `users`: disabling a login deletes its calendar address, nothing else.
**Change in behaviour (accepted):** a real site with no settings keeps messages waiting 3 days (count shown on the screen), then marks them not sent; before, they failed within minutes.
**Exists:** SMTP composition and failure rules (**no mail library yet, so no e-mail leaves**), generic HTTPS SMS/WhatsApp sender, template ids per message, screen Settings › Company › Message delivery (pause, failures by reason, send again), calendar feed on the Security page, tables `notification_channel_templates`, `notification_delivery_extras`, `notification_channel_pauses`, `calendar_feeds`.
**Rules:** sent only on a positive reply (`…_GATEWAY_SUCCESS`). Setup failure: channel paused until a test gets through, messages wait 3 days. Outage: waits. Bad recipient or content: failed. No answer: one more try, then "not confirmed". Feed dies on renew/off, disabled login, recovery, sign-out-everywhere or end of employment.
**Owner sets (web and worker):** `SMTP_HOST/PORT/USER/PASSWORD/FROM`, `SMS_GATEWAY_URL/AUTH_HEADER/AUTH_VALUE/BODY`, `WHATSAPP_GATEWAY_…` (docs/DEPLOY.md).
**Company to answer:** which mail, SMS and WhatsApp providers; DLT and WhatsApp template ids; how WhatsApp consent is taken and recorded (none added).
**Left open:** `nodemailer` and its transport (the owner has been asked); phone sign-in codes are not wired to the SMS gateway; hand-written candidate SMS stay refused on a real site (no template). Interview e-mails carry a calendar file; training and joining send no mail, so they have none.
**Not checked:** pictures of the company settings screens (one new tab) and the Security page (new section) will differ and need a laptop run.
**Weak:** gateway replies are unproven against a real provider; signing out other devices or resetting your own password does not stop the feed; "send again" uses the address the message had; a feed revives on rehire if never asked in between; feed addresses appear in host request logs.
