import { formatCents, parseDollarsToCents } from './money';

describe('money', () => {
  it('formats cents', () => {
    expect(formatCents(0)).toBe('$0.00');
    expect(formatCents(5)).toBe('$0.05');
    expect(formatCents(123456)).toBe('$1,234.56');
  });

  it('parses dollar input to integer cents without float errors', () => {
    expect(parseDollarsToCents('12')).toBe(1200);
    expect(parseDollarsToCents('12.5')).toBe(1250);
    expect(parseDollarsToCents('$1,234.56')).toBe(123456);
    expect(parseDollarsToCents('0.29')).toBe(29); // 0.29 * 100 = 28.999… in floating point
    expect(parseDollarsToCents('1.234')).toBeNull();
    expect(parseDollarsToCents('0')).toBeNull();
    expect(parseDollarsToCents('abc')).toBeNull();
  });
});
