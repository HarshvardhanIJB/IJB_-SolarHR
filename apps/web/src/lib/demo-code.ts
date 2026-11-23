/**
 * In demo mode the server answers a code request with `demoCode` (nothing is sent). With demo mode
 * off the field never exists, so this returns null and the screens show nothing extra.
 */
export function demoCodeOf(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const code = (data as { demoCode?: unknown }).demoCode;
  return typeof code === 'string' && /^\d{4,10}$/.test(code) ? code : null;
}
