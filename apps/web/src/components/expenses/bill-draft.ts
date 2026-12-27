/*
 * A bill being typed or checked, and what of it is on the screen. The rule for a bill read from its
 * photo: no value that was read is saved unless the screen showed it. So the GST section, which is
 * folded away on a bill typed by hand, is open whenever any of its figures holds something.
 */

export interface BillDraft {
  billDate: string;
  categoryCode: string;
  vendor: string;
  billNumber: string;
  description: string;
  amount: bigint | null;
  projectCode: string;
  costCentreCode: string;
  gstin: string;
  taxableValue: bigint | null;
  cgst: bigint | null;
  sgst: bigint | null;
  igst: bigint | null;
  cess: bigint | null;
}

/** The fields that sit in the folded GST section. */
export const GST_FIELDS = ['gstin', 'taxableValue', 'cgst', 'sgst', 'igst', 'cess'] as const;

export const gstHasValues = (draft: BillDraft): boolean =>
  GST_FIELDS.some((field) => draft[field] !== null && draft[field] !== '');

const paiseOrNull = (value: string | undefined) => (value ? BigInt(value) : null);

/** A category the form does not list is not carried unseen: the person picks one. */
export const onlyListed = (
  draft: BillDraft,
  listed: readonly string[],
  otherwise: string,
): BillDraft =>
  listed.length === 0 || listed.includes(draft.categoryCode)
    ? draft
    : { ...draft, categoryCode: otherwise };

/** The form of a bill read from its photo: what was sure is filled in, the rest is empty. */
export const draftFromPhoto = (offered: Readonly<Record<string, string>>): BillDraft => ({
  billDate: offered.billDate ?? '',
  categoryCode: offered.categoryCode ?? '',
  vendor: offered.vendor ?? '',
  billNumber: offered.billNumber ?? '',
  description: '',
  amount: paiseOrNull(offered.amountPaise),
  projectCode: '',
  costCentreCode: '',
  gstin: offered.gstin ?? '',
  taxableValue: paiseOrNull(offered.taxableValuePaise),
  cgst: paiseOrNull(offered.cgstPaise),
  sgst: paiseOrNull(offered.sgstPaise),
  igst: paiseOrNull(offered.igstPaise),
  cess: paiseOrNull(offered.cessPaise),
});

/**
 * What the form of a saved line opens with. What was just typed comes first: the line's file may
 * have failed with the connection, and the screen may not hold the saved line yet. Null: neither is
 * here, and no form may open, since saving a blank one would wipe the line.
 */
export const savedLineDraft = (
  billId: string,
  typed: { billId: string; draft: BillDraft } | null,
  held: BillDraft | null,
): BillDraft | null => (typed?.billId === billId ? typed.draft : held);
