/**
 * Leave the current screen after the session changed (signed in, signed out, two-step enrolled).
 * A full navigation, not `router.replace` + `router.refresh`: the server layouts decide where a
 * person may be, so the page must be rendered fresh with the new cookies and the client router
 * cache must not serve an older answer.
 */
export function goTo(path: string): void {
  window.location.replace(path);
}
