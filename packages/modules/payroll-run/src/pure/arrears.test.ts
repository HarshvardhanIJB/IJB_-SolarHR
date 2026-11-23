import { describe, expect, it } from 'vitest';
import { ARREARS_SECTION, arrearsCauseOf, arrearsPeriodOf } from './arrears';
import { lineWords } from './names';

const month = (d: string) => (d === '2026-08-01' ? 'August 2026' : d);

describe('why an arrears line exists', () => {
  it('reads the period an arrears line corrects from its code', () => {
    expect(arrearsPeriodOf('arrears.2026-08-01.earning.basic')).toBe('2026-08-01');
    expect(arrearsPeriodOf('earning.basic')).toBeNull();
  });

  it('calls late loss of pay by its own name, and keeps the word arrears for a pay revision', () => {
    const none = { lateLop: [], reversals: [] };
    expect(arrearsCauseOf('2026-08-01', { lateLop: ['2026-08-01'], reversals: [] }, -100n)).toBe(
      'late_lop',
    );
    expect(arrearsCauseOf('2026-08-01', { lateLop: [], reversals: ['2026-08-01'] }, 100n)).toBe(
      'reversal',
    );
    expect(arrearsCauseOf('2026-08-01', none, 500n)).toBe('revision');
    expect(arrearsCauseOf(null, none, 500n)).toBe('revision');
    // Both for one period: the sign of the line says which way it went.
    const both = { lateLop: ['2026-08-01'], reversals: ['2026-08-01'] };
    expect(arrearsCauseOf('2026-08-01', both, -1n)).toBe('late_lop');
    expect(arrearsCauseOf('2026-08-01', both, 1n)).toBe('reversal');
    expect(ARREARS_SECTION).toEqual({
      late_lop: 'late_loss_of_pay',
      reversal: 'loss_of_pay_taken_back',
      revision: 'arrears',
    });
  });

  it('words the line by its cause', () => {
    const line = {
      code: 'arrears.2026-08-01.earning.basic',
      labelKey: 'payroll.line.arrears',
      labelParams: { line: 'Basic', period: '2026-08-01' },
    };
    expect(lineWords(line, month, 'late_lop')).toBe('Late loss of pay for August 2026: Basic');
    expect(lineWords(line, month, 'reversal')).toBe(
      'Loss of pay taken back for August 2026: Basic',
    );
    expect(lineWords(line, month, 'revision')).toBe('Arrears for August 2026: Basic');
    expect(lineWords(line, month)).toBe('Arrears for August 2026: Basic');
  });
});
