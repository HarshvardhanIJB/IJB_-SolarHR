# UX fixes: packages/ui
Not run: type check, unit tests, browser tests. Behaviour changes for existing callers:
- A loading Button refuses clicks and keys, and its accessible name gains "Working…".
- Error toasts and toasts with an action last 10 s (others 5 s).
- Plain-key hotkeys are ignored in dialogs (`allowInDialogs` opts out).
- Month calendar: Home/End go to the week's ends; the focused day's entries and "+N more" are tab stops.
- Dropped files are filtered by `accept`, with a message for the refused ones.
- Kanban: mouse and touch sensors (touch lifts after 250 ms); a rejected `onMove` promise puts the card back.
- Notifications without a link are no longer links. Sign-out asks first if a guarded form is dirty.
- ConfirmDialog returns focus to where it was. The org chart canvas is `role="group"`.
No screen adopts `useUnsavedChangesGuard` or `confirmLoading` here; the 33 `<ConfirmDialog>` uses in apps/web confirm and close as before.
The guard does not hold browser Back/Forward, and does not cover the portal's own sign-out button.
Saved pictures will differ (not updated): home, showcase, shell, screens with switches, calendars, sortable and
editable tables, phone tab bar, small avatars, vacant org seats, placeholders.
Left open: sticky table header, row virtualisation, kanban card nesting, touch-target sizes, input autocomplete.
- Shell: after a palette or shell-navigation page change, the next Tab starts at "Skip to content". Calendar entries are 24 px tall.
