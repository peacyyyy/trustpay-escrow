/**
 * Strict 7-decimal stroop fixed-point math utility.
 * Replaces floating-point Math.round(amount * 10_000_000) conversions with
 * pure string-based BigInt arithmetic to eliminate IEEE-754 precision loss.
 */

const STROOP_SCALE = 10_000_000n; // 7 decimal places
const MAX_FRACTIONAL_DIGITS = 7;

/**
 * Parses a decimal string or number into exact BigInt stroops.
 * Uses pure string-based shifting to avoid any floating-point multiplication.
 *
 * @param input - Decimal string ('0.1', '19.99') or number (0.1, 19.99)
 * @param decimals - Number of fractional digits (default 7 for stroops)
 * @returns BigInt stroops with exact precision
 * @throws if input is negative, NaN, Infinity, or has >7 fractional digits
 *
 * @example
 * parseUnitsToStroops('0.1') === 1_000_000n
 * parseUnitsToStroops('19.99') === 199_900_000n
 * parseUnitsToStroops('12345678.1234567') === 123_456_781_234_567n
 */
export function parseUnitsToStroops(input: string | number, decimals = 7): bigint {
  if (decimals < 0 || decimals > 20) {
    throw new Error(`Decimal precision must be between 0 and 20, got ${decimals}`);
  }

  // Convert to string for processing
  let str: string;
  if (typeof input === 'number') {
    // Reject NaN, Infinity, negative
    if (!Number.isFinite(input) || input < 0) {
      throw new Error(
        `Invalid amount: ${input}. Must be a finite non-negative number or string.`
      );
    }
    str = input.toString();
  } else if (typeof input === 'string') {
    str = input.trim();
  } else {
    throw new Error(`Input must be a string or number, got ${typeof input}`);
  }

  // Reject empty string
  if (str === '') {
    throw new Error('Input cannot be empty');
  }

  // Check for negative sign
  if (str.startsWith('-')) {
    throw new Error(`Negative amounts are not allowed: ${str}`);
  }

  // Check for Infinity or NaN
  if (str.toLowerCase() === 'infinity' || str.toLowerCase() === 'inf' || str.toLowerCase() === 'nan') {
    throw new Error(`Invalid amount: ${str}`);
  }

  // Split on decimal point
  const [integerPart, fractionalPart = ''] = str.split('.');

  // Validate integer part
  if (!/^\d+$/.test(integerPart)) {
    throw new Error(`Invalid amount format: ${str}`);
  }

  // Validate fractional part (digits only)
  if (!/^\d*$/.test(fractionalPart)) {
    throw new Error(`Invalid amount format: ${str}`);
  }

  // Check for excessive fractional digits
  if (fractionalPart.length > decimals) {
    throw new Error(
      `Amount has ${fractionalPart.length} fractional digits, maximum ${decimals} allowed`
    );
  }

  // Pad fractional part to match decimals
  const paddedFractional = fractionalPart.padEnd(decimals, '0');

  // Combine into BigInt (e.g., "19" + "99" + "00000" = "19990000" stroops)
  const combined = integerPart + paddedFractional;
  return BigInt(combined);
}

/**
 * Converts BigInt stroops back to a decimal string with specified precision.
 *
 * @param stroops - BigInt amount in stroops (or any unit)
 * @param decimals - Number of fractional digits (default 7 for stroops)
 * @returns Formatted decimal string (e.g., '0.1', '19.99')
 * @throws if stroops is negative
 *
 * @example
 * formatStroopsToUnits(1_000_000n) === '0.1'
 * formatStroopsToUnits(199_900_000n) === '19.99'
 * formatStroopsToUnits(123_456_781_234_567n) === '12345678.1234567'
 */
export function formatStroopsToUnits(stroops: bigint, decimals = 7): string {
  if (decimals < 0 || decimals > 20) {
    throw new Error(`Decimal precision must be between 0 and 20, got ${decimals}`);
  }

  if (stroops < 0n) {
    throw new Error(`Negative stroops are not allowed: ${stroops}`);
  }

  const str = stroops.toString().padStart(decimals + 1, '0');
  const integer = str.slice(0, -decimals) || '0';
  const fractional = str.slice(-decimals).replace(/0+$/, '');

  return fractional ? `${integer}.${fractional}` : integer;
}

/**
 * Sums multiple decimal string or number amounts into exact BigInt stroops.
 * Eliminates false budget-mismatch warnings on repeating decimal splits.
 *
 * @param amounts - Array of decimal strings or numbers
 * @param decimals - Fractional precision (default 7)
 * @returns Sum as BigInt stroops
 * @throws if any amount is invalid
 *
 * @example
 * sumAmountsExact(['33.3333333', '33.3333333', '33.3333334']) === 100_000_000n
 */
export function sumAmountsExact(amounts: (string | number)[], decimals = 7): bigint {
  return amounts.reduce((sum, amount) => sum + parseUnitsToStroops(amount, decimals), 0n);
}

/**
 * Checks if two amounts are exactly equal in stroops precision.
 *
 * @param a - First amount (string or number)
 * @param b - Second amount (string or number)
 * @param decimals - Fractional precision (default 7)
 * @returns true if amounts are exactly equal in stroops
 *
 * @example
 * amountsEqualExact('0.1', '0.1') === true
 * amountsEqualExact('0.1', 0.1) === true
 * amountsEqualExact('33.3333333', parseFloat('33.3333333')) === true
 */
export function amountsEqualExact(a: string | number, b: string | number, decimals = 7): boolean {
  try {
    return parseUnitsToStroops(a, decimals) === parseUnitsToStroops(b, decimals);
  } catch {
    return false;
  }
}

/**
 * Formats a BigInt stroop value to a human-readable decimal string,
 * optionally limiting decimal places for display.
 *
 * @param stroops - BigInt amount
 * @param displayDecimals - Limit display to N fractional digits (optional)
 * @param unitDecimals - Original unit precision (default 7)
 * @returns Formatted string
 *
 * @example
 * formatStroopsForDisplay(123_456_789n) === '12.3456789'
 * formatStroopsForDisplay(123_456_789n, 2) === '12.35' (rounded to 2 decimals)
 */
export function formatStroopsForDisplay(
  stroops: bigint,
  displayDecimals?: number,
  unitDecimals = 7
): string {
  const full = formatStroopsToUnits(stroops, unitDecimals);

  if (displayDecimals === undefined) {
    return full;
  }

  if (displayDecimals < 0 || displayDecimals > 20) {
    throw new Error(`Display decimals must be between 0 and 20, got ${displayDecimals}`);
  }

  // Parse the full string and round to displayDecimals
  const [integer, fractional = ''] = full.split('.');

  if (displayDecimals === 0) {
    // Round to nearest integer
    const intVal = BigInt(integer);
    const firstFractional = fractional[0];
    return firstFractional && parseInt(firstFractional) >= 5 ? (intVal + 1n).toString() : integer;
  }

  const truncated = fractional.slice(0, displayDecimals);
  const nextDigit = fractional[displayDecimals];

  if (nextDigit && parseInt(nextDigit) >= 5) {
    // Round up
    const rounded = (BigInt(integer + truncated) + 1n).toString();
    if (rounded.length > integer.length) {
      // Overflow (e.g., 9.99 -> 10.00)
      return rounded.slice(0, -displayDecimals).padStart(1, '0') + (displayDecimals > 0 ? '.' + '0'.repeat(displayDecimals) : '');
    }
    const paddedFractional = rounded.slice(-displayDecimals).padStart(displayDecimals, '0');
    return rounded.slice(0, -displayDecimals) + '.' + paddedFractional;
  }

  return truncated ? `${integer}.${truncated}` : integer;
}
