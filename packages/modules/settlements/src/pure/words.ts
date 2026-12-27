/*
 * Words for the payroll run's calculation sheet (the run shows a source item's label as is). The
 * settlement's own screens use the message catalogue; these are the run's plain labels.
 */
interface ItemLike {
  label: string;
  labelParams?: Readonly<Record<string, string>>;
}

const PART: Record<string, string> = { exempt: ' (exempt)', taxable: ' (taxable part)', all: '' };
export const WAGE: Record<string, string> = {
  basic: 'basic pay',
  da: 'dearness allowance',
  hra: 'house rent allowance',
};

export function itemWords(item: ItemLike): string {
  const q = item.labelParams ?? {};
  const part = q['part'] ? (PART[q['part']] ?? '') : '';
  switch (item.label) {
    case 'settlement.item.encashment':
      return `Leave encashment: ${q['leave'] ?? ''}, ${q['days'] ?? ''} days${part}`;
    case 'settlement.item.noticePay':
      return `Notice pay: ${q['days'] ?? ''} days`;
    case 'settlement.item.noticeRecovery':
      return `Notice not served: ${q['days'] ?? ''} days`;
    case 'settlement.item.gratuity':
      return `Gratuity: ${q['years'] ?? ''} years${part}`;
    case 'settlement.item.bonus':
      return `Statutory bonus (pro rata) at ${q['rate'] ?? ''}%`;
    case 'settlement.item.exGratia':
      return 'Ex-gratia (company policy)';
    case 'settlement.item.paidAfterLeaving':
      return 'Already paid for days after leaving';
    case 'settlement.item.shortPaidBefore':
      return 'Owed from the month already paid';
    case 'settlement.item.leftOut':
      return `Days worked, pay month ${q['month'] ?? ''}, not paid before: ${WAGE[q['wage'] ?? ''] ?? 'allowances'}`;
    case 'settlement.item.recovery':
      return `Recovery: ${q['what'] ?? ''}`;
    default:
      return item.label;
  }
}
