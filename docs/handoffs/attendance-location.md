# Attendance location: where punches and check-ins were made

**For the owner:** punch selfies no longer appear in the document lists or downloads; HR opens one only with "View selfie" on the day sheet, which is logged.

**Stored.** `attendance_positions` (coordinates, accuracy, the fence judged against), only when the grade's location check is not off, the punch is office or on duty (never work from home) and the person accepted the notice. Inside/outside/unavailable rules are unchanged. Older punches, regularised and automatic ones show "not recorded".
**Tables** (one migration): `attendance_positions`, `attendance_check_ins` (append-only), `attendance_location_settings` (retention days; reference data ships an invented 90), `attendance_location_notices` (append-only).
**Migration** 0061 (regenerate if another lands first): the statements after the generated SQL are hand-written guards; keep them word for word.
**Delete guard.** A position is never updated; delete needs the transaction flag `solarhr.location_sweep` AND a row older than the period by the database clock. Code that set the flag itself could delete only rows already past the period.
**Permission.** `attendance.location.view`: hr_admin, hr_executive, hiring_manager (team). Retention: `attendance.location.manage`; a shorter period waits for a second HR administrator (approval `attendance.location_retention`, decided on the settings page). Own locations need none.
**Functions** (module-attendance): `recordCheckIn`, `viewDayLocations`, `viewSiteDay`, `viewCheckInPhoto`, `noticePending`, `acceptLocationNotice`, `saveLocationRetention`, `runLocationRetentionSweep` (worker queue `attendance.location-retention`). Routes `attendance.places.*`, `me.checkIn`, `me.acceptNotice`; page `/staff/attendance/locations`.
**Views** are audited per other person shown (site view: with site and date). SVG from stored shapes; no map service; no export.
**Field day**: an on-duty punch today, or an approved on-duty correction. Check-in photos are JPEG, metadata stripped on the server, purged by the sweep (their only clock). Their document type asks for `sealed.checkin_photo`, which no role holds, so core's lists and downloads never offer them.
**Notice** is default wording, to be replaced by a lawyer (`attendance.locationNotice`); changing it needs `LOCATION_NOTICE_VERSION` raised (a test pins it). A new retention period asks everyone again.
**Behaviour change for the owner**: the home card's punch-out now sends a position, as the attendance page always did for in and out. Under "flag" a home punch-out used to be recorded "location unavailable" and is now judged inside or outside. Under "refuse" a home punch-out was refused before (no position); it now goes through at the site and is refused away from it.
**Limits.** Database backups keep swept coordinates until they expire. A check-in's place name or note can itself say where, and is kept. A purged photo leaves its document row and a `document.purge` audit row. With location check off a check-in keeps place and time only.
**Saved pictures** of the settings screen and HR's attendance tabs differ since this landed.
**Selfies** stored twice by a double submit before the per-press lock stay until their retention date marks them due.
**No test** covers the sweep carrying on when writing its photo count fails: nothing found that makes that one write fail.
**Since landing:** the attendance punch and check-in cards say when no location was recorded, and a press waits at most 20 seconds for the device (the home card too, in the same words, and for each refusal it now gives the attendance card's reason). A location-checked person now sees the location notice before the selfie notice.
