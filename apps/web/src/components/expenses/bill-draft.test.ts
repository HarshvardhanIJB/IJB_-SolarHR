import { describe, expect, it } from 'vitest';
import { draftFromPhoto, gstHasValues, onlyListed, savedLineDraft } from './bill-draft';

/** Every name a reading can offer, and where the form holds it. */
const HELD = {
  billDate: 'billDate',
  categoryCode: 'categoryCode',
  vendor: 'vendor',
  billNumber: 'billNumber',
  amountPaise: 'amount',
  gstin: 'gstin',
  taxableValuePaise: 'taxableValue',
  cgstPaise: 'cgst',
  sgstPaise: 'sgst',
  igstPaise: 'igst',
  cessPaise: 'cess',
} as const;
const ALWAYS_SHOWN = ['billDate', 'categoryCode', 'vendor', 'billNumber', 'amount'];

describe('a bill read from its photo', () => {
  it.each(Object.entries(HELD))('shows %s whenever it was read, on its own', (offered, field) => {
    const value = offered.endsWith('Paise') ? '4500' : 'DEMO';
    const draft = draftFromPhoto({ [offered]: value });
    expect(draft[field]).toBeTruthy();
    expect(ALWAYS_SHOWN.includes(field) || gstHasValues(draft)).toBe(true);
  });

  it('does not carry a category the form cannot show', () => {
    const read = draftFromPhoto({ categoryCode: 'LODGING' });
    expect(onlyListed(read, ['FARE'], '').categoryCode).toBe('');
    expect(onlyListed(read, ['LODGING', 'FARE'], '').categoryCode).toBe('LODGING');
  });

  it('opens the GST section for tax figures read without a GSTIN', () => {
    expect(gstHasValues(draftFromPhoto({ cgstPaise: '4500', sgstPaise: '4500' }))).toBe(true);
    expect(gstHasValues(draftFromPhoto({ vendor: 'Demo Cafe', amountPaise: '100' }))).toBe(false);
  });
});

describe('the form of a saved line whose file did not go up', () => {
  const typed = draftFromPhoto({ billNumber: 'DEMO-7', cgstPaise: '4500' });
  const held = draftFromPhoto({ billNumber: 'DEMO-7' });

  it('keeps what was typed while the screen does not hold the line, and after it does', () => {
    const kept = { billId: 'line-1', draft: typed };
    expect(savedLineDraft('line-1', kept, null)).toBe(typed);
    expect(savedLineDraft('line-1', kept, held)).toBe(typed);
  });

  it('is what the screen holds for any other line, and never a blank one', () => {
    expect(savedLineDraft('line-2', { billId: 'line-1', draft: typed }, held)).toBe(held);
    expect(savedLineDraft('line-2', null, null)).toBeNull();
  });
});
