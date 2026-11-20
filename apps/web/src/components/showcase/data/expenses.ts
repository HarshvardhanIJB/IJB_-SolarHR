/** Showcase expense capture sample: what extraction "reads" from a receipt photo. Invented. */
export const extractedReceipt = {
  merchant: 'Highway Dhaba & Lodge',
  date: '2026-11-17',
  amount: 186_500n, // ₹1,865.00 in paise
  tax: 8_881n,
  category: 'meals',
  project: 'Jodhpur 40 MW — Phase 2',
  gstin: '08ABCDE1234F1Z5',
};

export const recentExpenses = [
  {
    id: 'x1',
    merchant: 'Rajdhani Travels',
    category: 'travel',
    amount: 412_000n,
    date: '2026-11-14',
    status: 'approved' as const,
  },
  {
    id: 'x2',
    merchant: 'Hotel Sunset Residency',
    category: 'lodging',
    amount: 548_000n,
    date: '2026-11-12',
    status: 'pending' as const,
  },
  {
    id: 'x3',
    merchant: 'Fuel station, NH 62',
    category: 'fuel',
    amount: 300_000n,
    date: '2026-11-11',
    status: 'approved' as const,
  },
];
