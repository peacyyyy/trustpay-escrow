import { describe, it, expect } from 'vitest';
import {
  parseUnitsToStroops,
  formatStroopsToUnits,
  sumAmountsExact,
  amountsEqualExact,
  formatStroopsForDisplay,
} from './stroops';

describe('parseUnitsToStroops', () => {
  it('converts decimal strings to exact BigInt stroops', () => {
    expect(parseUnitsToStroops('0.1')).toBe(1_000_000n);
    expect(parseUnitsToStroops('0.2')).toBe(2_000_000n);
    expect(parseUnitsToStroops('1')).toBe(10_000_000n);
    expect(parseUnitsToStroops('19.99')).toBe(199_900_000n);
    expect(parseUnitsToStroops('12345678.1234567')).toBe(123_456_781_234_567n);
  });

  it('converts numbers to exact stroops without float multiplication', () => {
    expect(parseUnitsToStroops(0.1)).toBe(1_000_000n);
    expect(parseUnitsToStroops(0.2)).toBe(2_000_000n);
    expect(parseUnitsToStroops(19.99)).toBe(199_900_000n);
  });

  it('handles integer amounts', () => {
    expect(parseUnitsToStroops('100')).toBe(1_000_000_000n);
    expect(parseUnitsToStroops(100)).toBe(1_000_000_000n);
  });

  it('handles zero', () => {
    expect(parseUnitsToStroops('0')).toBe(0n);
    expect(parseUnitsToStroops(0)).toBe(0n);
    expect(parseUnitsToStroops('0.0')).toBe(0n);
  });

  it('pads fractional parts shorter than 7 decimals', () => {
    expect(parseUnitsToStroops('0.1')).toBe(1_000_000n); // 0.1000000
    expect(parseUnitsToStroops('1.23')).toBe(12_300_000n); // 1.2300000
  });

  it('rejects negative amounts', () => {
    expect(() => parseUnitsToStroops('-0.1')).toThrow(/negative/i);
    expect(() => parseUnitsToStroops('-1')).toThrow(/negative/i);
  });

  it('rejects NaN, Infinity, and invalid inputs', () => {
    expect(() => parseUnitsToStroops(NaN)).toThrow(/invalid/i);
    expect(() => parseUnitsToStroops(Infinity)).toThrow(/invalid/i);
    expect(() => parseUnitsToStroops('NaN')).toThrow(/invalid/i);
    expect(() => parseUnitsToStroops('Infinity')).toThrow(/invalid/i);
    expect(() => parseUnitsToStroops('inf')).toThrow(/invalid/i);
  });

  it('rejects amounts with more than 7 fractional digits', () => {
    expect(() => parseUnitsToStroops('1.12345678')).toThrow(/fractional/i);
    expect(() => parseUnitsToStroops('0.12345678')).toThrow(/8 fractional/i);
  });

  it('trims whitespace from string input', () => {
    expect(parseUnitsToStroops('  0.1  ')).toBe(1_000_000n);
    expect(parseUnitsToStroops('\t1.23\n')).toBe(12_300_000n);
  });

  it('rejects invalid format strings', () => {
    expect(() => parseUnitsToStroops('abc')).toThrow(/format/i);
    expect(() => parseUnitsToStroops('1.2.3')).toThrow(/format/i);
    expect(() => parseUnitsToStroops('1,234.56')).toThrow(/format/i);
    expect(() => parseUnitsToStroops('$1.23')).toThrow(/format/i);
  });

  it('rejects empty strings', () => {
    expect(() => parseUnitsToStroops('')).toThrow(/empty/i);
  });

  it('supports custom decimal precision', () => {
    expect(parseUnitsToStroops('0.1', 2)).toBe(10n); // 0.1 with 2 decimals
    expect(parseUnitsToStroops('1.23', 2)).toBe(123n);
    expect(parseUnitsToStroops('1.2345', 4)).toBe(12_345n);
  });

  it('handles large i128 values', () => {
    // Max i128 / 10_000_000 ≈ 9.2e18
    const largeValue = '900000000000000.1234567';
    const stroops = parseUnitsToStroops(largeValue);
    expect(stroops).toBe(9_000_000_000_000_001_234_567n);
  });
});

describe('formatStroopsToUnits', () => {
  it('converts BigInt stroops back to decimal strings', () => {
    expect(formatStroopsToUnits(1_000_000n)).toBe('0.1');
    expect(formatStroopsToUnits(2_000_000n)).toBe('0.2');
    expect(formatStroopsToUnits(10_000_000n)).toBe('1');
    expect(formatStroopsToUnits(199_900_000n)).toBe('19.99');
    expect(formatStroopsToUnits(123_456_781_234_567n)).toBe('12345678.1234567');
  });

  it('handles zero', () => {
    expect(formatStroopsToUnits(0n)).toBe('0');
  });

  it('strips trailing zeros from fractional part', () => {
    expect(formatStroopsToUnits(1_000_000n)).toBe('0.1'); // Not 0.1000000
    expect(formatStroopsToUnits(10_000_000n)).toBe('1'); // Not 1.0000000
    expect(formatStroopsToUnits(100_000_000n)).toBe('10'); // Not 10.000000
  });

  it('rejects negative stroops', () => {
    expect(() => formatStroopsToUnits(-1_000_000n)).toThrow(/negative/i);
  });

  it('supports custom decimal precision', () => {
    expect(formatStroopsToUnits(10n, 2)).toBe('0.1'); // 10 / 100 = 0.1
    expect(formatStroopsToUnits(123n, 2)).toBe('1.23');
  });

  it('round-trips with parseUnitsToStroops', () => {
    const inputs = ['0.1', '0.2', '1', '19.99', '100.1234567', '123456.123456'];
    inputs.forEach((input) => {
      const stroops = parseUnitsToStroops(input);
      const formatted = formatStroopsToUnits(stroops);
      expect(formatted).toBe(input);
    });
  });
});

describe('sumAmountsExact', () => {
  it('sums multiple amounts without float precision loss', () => {
    // Classic IEEE-754 failure: 0.1 + 0.2 !== 0.3
    // With stroops: 1_000_000 + 2_000_000 === 3_000_000
    const sum = sumAmountsExact(['0.1', '0.2']);
    expect(sum).toBe(3_000_000n);
    expect(formatStroopsToUnits(sum)).toBe('0.3');
  });

  it('eliminates false budget-mismatch warnings on repeating decimals', () => {
    // Splitting 100 into thirds: 33.3333333 + 33.3333333 + 33.3333334 = 100
    const sum = sumAmountsExact(['33.3333333', '33.3333333', '33.3333334']);
    expect(sum).toBe(100_000_000n);
    expect(formatStroopsToUnits(sum)).toBe('100');
  });

  it('handles mixed string and number inputs', () => {
    const sum = sumAmountsExact(['1.5', 2.5, '0.5']);
    expect(sum).toBe(45_000_000n); // 1.5 + 2.5 + 0.5 = 4.5
    expect(formatStroopsToUnits(sum)).toBe('4.5');
  });

  it('sums empty array to zero', () => {
    expect(sumAmountsExact([])).toBe(0n);
  });

  it('handles large milestones', () => {
    const sum = sumAmountsExact(['1000', '2000', '3000']);
    expect(sum).toBe(60_000_000_000n);
  });

  it('propagates validation errors', () => {
    expect(() => sumAmountsExact(['1', '-2'])).toThrow(/negative/i);
    expect(() => sumAmountsExact(['1', 'invalid'])).toThrow();
  });

  it('supports custom decimal precision', () => {
    const sum = sumAmountsExact(['0.1', '0.2'], 2);
    expect(sum).toBe(30n); // 0.1 + 0.2 = 0.3 with 2 decimals = 30
  });
});

describe('amountsEqualExact', () => {
  it('checks exact equality in stroops precision', () => {
    expect(amountsEqualExact('0.1', '0.1')).toBe(true);
    expect(amountsEqualExact('0.1', 0.1)).toBe(true);
    expect(amountsEqualExact(0.1, 0.1)).toBe(true);
    expect(amountsEqualExact('19.99', '19.99')).toBe(true);
  });

  it('detects mismatches', () => {
    expect(amountsEqualExact('0.1', '0.2')).toBe(false);
    expect(amountsEqualExact('1', '1.0001')).toBe(false);
  });

  it('handles budget vs sum validation (repeating decimals)', () => {
    const budget = '100';
    const milestone1 = '33.3333333';
    const milestone2 = '33.3333333';
    const milestone3 = '33.3333334';
    const sum = sumAmountsExact([milestone1, milestone2, milestone3]);
    const sumFormatted = formatStroopsToUnits(sum);
    expect(amountsEqualExact(budget, sumFormatted)).toBe(true);
  });

  it('gracefully handles invalid inputs', () => {
    expect(amountsEqualExact('invalid', '1')).toBe(false);
    expect(amountsEqualExact(NaN, '1')).toBe(false);
    expect(amountsEqualExact('1', Infinity)).toBe(false);
  });

  it('supports custom decimal precision', () => {
    expect(amountsEqualExact('0.1', '0.1', 2)).toBe(true);
    expect(amountsEqualExact('0.12', '0.1', 2)).toBe(false);
  });
});

describe('formatStroopsForDisplay', () => {
  it('formats stroops with optional display decimals', () => {
    expect(formatStroopsForDisplay(123_456_789n)).toBe('12.3456789');
    expect(formatStroopsForDisplay(123_456_789n, 2)).toBe('12.35');
    expect(formatStroopsForDisplay(123_456_789n, 4)).toBe('12.3457');
  });

  it('rounds to nearest at display precision', () => {
    // 12.3456789 rounded to 2 decimals = 12.35
    expect(formatStroopsForDisplay(123_456_789n, 2)).toBe('12.35');
    // 12.3444999 -> 12.34
    expect(formatStroopsForDisplay(123_444_999n, 2)).toBe('12.34');
  });

  it('handles rounding to integer', () => {
    expect(formatStroopsForDisplay(100_000_000n, 0)).toBe('10'); // Exact
    expect(formatStroopsForDisplay(104_999_999n, 0)).toBe('10'); // Rounds down
    expect(formatStroopsForDisplay(105_000_000n, 0)).toBe('11'); // Rounds up
  });

  it('handles zero', () => {
    expect(formatStroopsForDisplay(0n)).toBe('0');
    expect(formatStroopsForDisplay(0n, 2)).toBe('0');
  });

  it('supports custom unit decimals', () => {
    expect(formatStroopsForDisplay(123n, undefined, 2)).toBe('1.23');
    expect(formatStroopsForDisplay(123n, 1, 2)).toBe('1.2');
  });

  it('rejects invalid display decimals', () => {
    expect(() => formatStroopsForDisplay(123_456_789n, -1)).toThrow();
    expect(() => formatStroopsForDisplay(123_456_789n, 21)).toThrow();
  });
});

describe('IEEE-754 failure cases', () => {
  it('solves 0.1 + 0.2 !== 0.3 problem', () => {
    // In JS: 0.1 + 0.2 === 0.30000000000000004
    // With stroops: should be exact
    const a = parseUnitsToStroops('0.1');
    const b = parseUnitsToStroops('0.2');
    const c = parseUnitsToStroops('0.3');
    expect(a + b).toBe(c);
    expect(formatStroopsToUnits(a + b)).toBe('0.3');
  });

  it('solves 19.99 * 10_000_000 precision loss on large budgets', () => {
    // In JS: 19.99 * 10_000_000 = 199899999.99999997
    // Math.round(199899999.99999997) = 199900000 (happens to work)
    // But with repeating decimals or more digits, this fails
    const budget = '900000.99';
    const stroops = parseUnitsToStroops(budget);
    expect(stroops).toBe(9_000_009_900_000n);
    expect(formatStroopsToUnits(stroops)).toBe(budget);
  });

  it('eliminates false milestone sum mismatches', () => {
    // User splits 1000 USDC into 3 milestones: 333.33, 333.33, 333.34
    const milestone1 = '333.33';
    const milestone2 = '333.33';
    const milestone3 = '333.34';
    const budget = '1000';

    const sum = sumAmountsExact([milestone1, milestone2, milestone3]);
    const sumFormatted = formatStroopsToUnits(sum);

    expect(amountsEqualExact(budget, sumFormatted)).toBe(true);
    expect(sumFormatted).toBe('1000');
  });
});

describe('1-stroop boundaries', () => {
  it('handles the smallest unit (1 stroop = 0.0000001 unit)', () => {
    expect(parseUnitsToStroops('0.0000001')).toBe(1n);
    expect(formatStroopsToUnits(1n)).toBe('0.0000001');
  });

  it('detects off-by-one stroop discrepancies', () => {
    const a = parseUnitsToStroops('0.0000001');
    const b = parseUnitsToStroops('0.0000002');
    expect(a).not.toBe(b);
    expect(b - a).toBe(1n);
  });

  it('rounds to 1 stroop precision in bulk payouts', () => {
    // Splitting 100 into 3 parts: 33.3333333 + 33.3333333 + 33.3333334 = 100
    const parts = [
      parseUnitsToStroops('33.3333333'),
      parseUnitsToStroops('33.3333333'),
      parseUnitsToStroops('33.3333334'),
    ];
    const total = parts.reduce((a, b) => a + b, 0n);
    expect(total).toBe(parseUnitsToStroops('100'));
  });
});

describe('i128 compatibility', () => {
  it('handles large i128 positive values', () => {
    // i128 max: 2^127 - 1 ≈ 1.7e38
    // Reasonable budget max: ~900_000_000_000_000 units = 9e15 stroops
    const largeAmount = '900000000000000.1234567';
    const stroops = parseUnitsToStroops(largeAmount);
    const formatted = formatStroopsToUnits(stroops);
    expect(formatted).toBe(largeAmount);
  });

  it('stays within i128 bounds for typical usage', () => {
    // Typical: millions to billions in tokens
    const amount = '1000000000'; // 1 billion
    const stroops = parseUnitsToStroops(amount);
    expect(stroops).toBe(10_000_000_000_000_000_000n);
    // Verify it's well below i128 max
    expect(stroops < BigInt('9223372036854775807')).toBe(true);
  });
});
