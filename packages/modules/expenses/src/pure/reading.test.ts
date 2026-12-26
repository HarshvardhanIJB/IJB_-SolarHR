import { describe, expect, it } from 'vitest';
import { cleanReading, corrections, offered } from './reading';

const context = { categories: new Set(['MEALS', 'LODGING']), today: '2026-09-28' };
const sure = (value: string, confidence = 0.95) => ({ value, confidence });

describe('what a reader proposes', () => {
  it('turns rupees into paise without floating point', () => {
    const out = cleanReading(
      { amount: sure('₹1,23,456.7'), cgst: sure('Rs. 90'), taxableValue: sure('1000.00') },
      context,
    );
    expect(out.amountPaise!.value).toBe('12345670');
    expect(out.cgstPaise!.value).toBe('9000');
    expect(out.taxableValuePaise!.value).toBe('100000');
  });

  it('drops what cannot be right', () => {
    const out = cleanReading(
      {
        amount: sure('about 500'),
        billDate: sure('2026-04-31'),
        gstin: sure('NOT-A-GSTIN'),
        categoryCode: sure('YACHTS'),
        vendor: sure('A'),
      },
      context,
    );
    expect(out).toEqual({});
    expect(cleanReading({ billDate: sure('2026-09-29') }, context)).toEqual({});
    expect(cleanReading({ amount: sure('0') }, context)).toEqual({});
  });

  it('offers no tax figure when they add up to more than the bill', () => {
    const out = cleanReading(
      { amount: sure('100'), taxableValue: sure('100'), cgst: sure('9') },
      context,
    );
    expect(Object.keys(out)).toEqual(['amountPaise']);
  });

  it('fills no amount from a bill that is not in rupees, and says which currency it is', () => {
    const out = cleanReading(
      {
        currency: sure('usd'),
        amount: sure('20.00'),
        cgst: sure('1.00'),
        vendor: sure('Demo Inc'),
      },
      context,
    );
    expect(out.currency!.value).toBe('USD');
    expect(offered(out)).toEqual({ vendor: 'Demo Inc' });
    for (const rupees of ['INR', 'Rs.', '₹']) {
      const home = cleanReading({ currency: sure(rupees), amount: sure('20.00') }, context);
      expect(offered(home)).toEqual({ amountPaise: '2000' });
    }
  });

  it('leaves a doubtful field empty, but keeps what was proposed', () => {
    const out = cleanReading({ vendor: sure('Demo Cafe'), billNumber: sure('118', 0.4) }, context);
    expect(out.billNumber).toEqual({ value: '118', confidence: 0.4 });
    expect(offered(out)).toEqual({ vendor: 'Demo Cafe' });
  });

  it('names what was changed from what was filled in', () => {
    const out = cleanReading(
      { vendor: sure('Demo Travles'), amount: sure('840'), billNumber: sure('118', 0.4) },
      context,
    );
    expect(
      corrections(out, { vendor: 'Demo Travels', amountPaise: '84000', billNumber: '' }),
    ).toEqual([{ field: 'vendor', proposed: 'Demo Travles', confirmed: 'Demo Travels' }]);
    // A record with no such field changed nothing of it.
    expect(corrections(out, { vendor: 'Demo Travles' })).toEqual([]);
  });
});
