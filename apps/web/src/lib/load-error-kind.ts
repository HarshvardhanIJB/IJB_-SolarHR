/**
 * What a failed request means for the person looking at the screen: they may not see this
 * (FORBIDDEN, and NOT_FOUND, which the server uses to hide what a person may not know exists),
 * their sign-in has ended (UNAUTHORIZED), or something went wrong and trying again may help.
 * Read from the tRPC error code, never from the message text.
 */
export type LoadErrorKind = 'noAccess' | 'signedOut' | 'failed';

export function loadErrorKind(error: unknown): LoadErrorKind {
  const code = (error as { data?: { code?: unknown } } | null | undefined)?.data?.code;
  if (code === 'FORBIDDEN' || code === 'NOT_FOUND') return 'noAccess';
  if (code === 'UNAUTHORIZED') return 'signedOut';
  return 'failed';
}

/**
 * A first load that failed for a reason that may pass: the page says so with a retry instead of
 * "not found" or "no access". Not so for FORBIDDEN and NOT_FOUND, nor for BAD_REQUEST, which is
 * an address that names nothing.
 */
export function failedToLoad(query: { isLoadingError: boolean; error?: unknown }): boolean {
  if (!query.isLoadingError || loadErrorKind(query.error) === 'noAccess') return false;
  return (query.error as { data?: { code?: unknown } } | null)?.data?.code !== 'BAD_REQUEST';
}
