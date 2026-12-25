# Attendance location: where punches and check-ins were made

**Stored.** `attendance_positions` (coordinates, accuracy, the fence judged against), only when the grade's location check is not off, the punch is office or on duty (never work from home) and the person accepted the notice. Inside/outside/unavailable rules are unchanged. Older punches, regularised and automatic ones show "not recorded".
**Tables** (one migration): `attendance_positions`, `attendance_check_ins` (append-only), `attendance_location_settings` (retention days; reference data ships an invented 90), `attendance_location_notices` (append-only).
**Migration** (renumbered at landing): the statements after the generated SQL are hand-written guards; keep them word for word.
**Delete guard.** A position is never updated; delete needs the transaction flag `solarhr.location_sweep` AND a row older than the period by the database clock. Code that set the flag itself could delete only rows already past the period.
**Permission.** `attendance.location.view`: hr_admin, hr_executive, hiring_manager (team). Retention: `attendance.location.manage`. Own locations need none.
**Functions** (module-attendance): `recordCheckIn`, `viewDayLocations`, `viewSiteDay`, `viewCheckInPhoto`, `noticePending`, `acceptLocationNotice`, `saveLocationRetention`, `runLocationRetentionSweep` (worker queue `attendance.location-retention`). Routes `attendance.places.*`, `me.checkIn`, `me.acceptNotice`; page `/staff/attendance/locations`.
**Views** are audited per other person shown (site view: with site and date). SVG from stored shapes; no map service; no export.
**Field day**: an on-duty punch today, or an approved on-duty correction. Check-in photos are JPEG, metadata stripped on the server, purged by the sweep.
**Notice** is default wording, to be replaced by a lawyer (`attendance.locationNotice`); changing it needs `LOCATION_NOTICE_VERSION` raised (a test pins it). A new retention period asks everyone again.
**Also fixed**: the home card sent no position on punch-out.
**Limits.** Database backups keep swept coordinates until they expire. A check-in's place name or note can itself say where, and is kept. A purged photo leaves its document row and a `document.purge` audit row. With location check off a check-in keeps place and time only.
