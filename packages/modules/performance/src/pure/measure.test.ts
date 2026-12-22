import { describe, expect, it } from 'vitest';
import { editableGoalValue, formatGoalValue, groupIndian, parseGoalValue } from './measure';

describe('goal measures', () => {
  it('types whole numbers for percent and count, rupees for an amount', () => {
    expect(parseGoalValue('percent', ' 42 ')).toBe('42');
    expect(parseGoalValue('count', '1,200')).toBe('1200');
    expect(parseGoalValue('count', '1.5')).toBeNull();
    expect(parseGoalValue('amount', '1200.5')).toBe('120050');
    expect(parseGoalValue('amount', '12,00,000')).toBe('120000000');
    expect(parseGoalValue('amount', '-3')).toBe('-300');
    expect(parseGoalValue('amount', '1.234')).toBeNull();
    expect(parseGoalValue('amount', 'abc')).toBeNull();
  });

  it('shows paise as rupees again when editing', () => {
    expect(editableGoalValue('amount', '120050')).toBe('1200.50');
    expect(editableGoalValue('amount', '120000')).toBe('1200');
    expect(editableGoalValue('count', '12')).toBe('12');
    expect(editableGoalValue('amount', '-5')).toBe('-0.05');
  });

  it('groups digits the Indian way', () => {
    expect(groupIndian('123')).toBe('123');
    expect(groupIndian('1234567')).toBe('12,34,567');
    expect(groupIndian('-1234')).toBe('-1,234');
  });

  it('formats for display', () => {
    expect(formatGoalValue('percent', '24')).toBe('24%');
    expect(formatGoalValue('count', '120000')).toBe('1,20,000');
    expect(formatGoalValue('amount', '120050')).toBe('₹1,200.50');
    expect(formatGoalValue('amount', '500000000')).toBe('₹50,00,000');
  });
});
