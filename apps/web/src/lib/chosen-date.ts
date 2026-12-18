/**
 * The date a form starts with and then keeps. A field that defaults to "today" cannot copy the
 * organisation's date into its state when the page first renders: the server's clock has usually
 * not answered yet, so the field would start empty and stay empty. The state holds only what the
 * person picked (`undefined` until they do, `null` for a cleared field); until then the field shows
 * the organisation's today, whenever that arrives.
 */
export function chosenDate(
  picked: string | null | undefined,
  today: string | null | undefined,
): string | null {
  return picked === undefined ? (today ?? null) : picked;
}
