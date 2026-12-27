/** What of a bill's reading the voucher form takes: only what was read with confidence. */
export interface VoucherValues {
  amountPaise?: string | undefined;
  vendor?: string | undefined;
  billNumber?: string | undefined;
  billDate?: string | undefined;
  categoryCode?: string | undefined;
}

/**
 * Null when there is nothing the form would fill: the bill counts as not read, and nothing can be
 * marked as taken from it.
 */
export function voucherValues(
  offered: Readonly<Record<string, string>>,
  /** The categories the form lists: another one is not taken. */
  categories: readonly string[],
): VoucherValues | null {
  const { amountPaise, vendor, billNumber, billDate, categoryCode } = offered;
  const values: VoucherValues = {
    amountPaise,
    vendor,
    billNumber,
    billDate,
    categoryCode: categoryCode && categories.includes(categoryCode) ? categoryCode : undefined,
  };
  return Object.values(values).some(Boolean) ? values : null;
}
