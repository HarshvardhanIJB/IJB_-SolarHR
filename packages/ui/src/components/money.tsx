import { cn } from '../lib/cn';
import { formatMoney, type FormatMoneyOptions, type Paise } from '../lib/format';

export interface MoneyProps {
  /** Integer paise, as the server sent it. */
  value: Paise | number;
  /**
   * Two decimals always (default), never, or only when there are paise. Keep the default wherever an
   * amount in the same column or group can carry paise: one format per view.
   */
  paise?: FormatMoneyOptions['paise'];
  /** The rupee sign. Default true. */
  symbol?: boolean;
  /** Set within a sentence instead of right-aligned on its own line. */
  inline?: boolean;
  className?: string | undefined;
}

/** An amount in the shared format: tabular figures, right-aligned, two decimals. It never rounds. */
export function Money({
  value,
  paise = 'always',
  symbol = true,
  inline = false,
  className,
}: MoneyProps) {
  return (
    <span className={cn('num whitespace-nowrap', !inline && 'block text-right', className)}>
      {formatMoney(value, { paise, symbol })}
    </span>
  );
}
