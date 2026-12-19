/**
 * The key, in `pipeline.errors`, of the reason the message service refused to message a candidate.
 * Refusals arrive as the error's code ("errors.pipeline.message.consentWithdrawn"), never as text.
 * Null for a code that is not one of that service's.
 */
export function refusalKey(code: string | null | undefined): string | null {
  const match = /^errors\.pipeline\.(message\.[A-Za-z]+)$/.exec(code ?? '');
  return match ? match[1]! : null;
}
