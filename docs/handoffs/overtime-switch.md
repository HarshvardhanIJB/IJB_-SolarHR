# Overtime switched off: one company setting

Branch `claude/overtime-switch`, from `main` efeeda67. Settings › Company › Overtime.

- **Where it is stored:** `orgs.overtime_not_used` and a `setting` subject of company changes (migration 0058: no existing settings column held it). One user proposes, another approves; audited. The database refuses any other write. The migration and its snapshot were written by hand: `pnpm db:generate` should find nothing to do.
- **While on:** no overtime is worked out or approved, no `overtime_policy` version can be sent or approved, no overtime tab (the direct address says it is switched off), no overtime close check, no register column.
- **Switching on is refused** while a line awaits a decision, or an approved one is in a period no pay run has locked.
- **Pay:** no new code. No new overtime can exist after the switch, so no new pay line can; locked periods and reruns of them keep theirs. The register shows the column for a period that has hours.
- **Not overtime, so left alone:** holiday work claimed as extra pay (the company gives comp off by policy).
- **The calculation stays** (the law gives covered workers twice the rate; who is covered is for the CA). Its tests and the period-close browser test run with the setting off.
- **Demo:** switched off in the `time` chapter; a second Sunday worked earns comp off. An earlier demo with overtime open switches off on a later release, once it is paid.
