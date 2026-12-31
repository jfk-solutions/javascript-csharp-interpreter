import {
  isDecimal, decimal, decimalParts, makeDecimal, decimalOp, roundDecimal, decimalNumber,
} from '../../decimal.js';
import { Thrown } from '../../runtime/errors.js';
import { withArgumentTypes } from '../../runtime/host.js';
import { isReference } from '../../runtime/references.js';
import { simple } from '../../runtime/types.js';
import { invariantNumber } from './numeric-provider.js';

export const MidpointRounding = Object.freeze({
  ToEven: 0, AwayFromZero: 1, ToZero: 2, ToNegativeInfinity: 3, ToPositiveInfinity: 4,
});

function fail(Name, Message) {
  throw new Thrown({ Name, Message });
}

function word(n) {
  if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647)
    fail('ArgumentException', 'Expected a signed 32-bit decimal word');
  return BigInt(n >>> 0);
}

export function decimalConstructor(...args) {
  if (!args.length) return makeDecimal(0n);
  let [lo, mid, hi, negative, scale] = args;
  if (args.length === 1 && Array.isArray(lo)) {
    const bits = lo;
    if (bits.length !== 4 || ![0,1,2,3].every(i => Object.hasOwn(bits,i)))
      fail('ArgumentException', 'Expected four decimal words');
    const flags = Number(word(bits[3]));
    if (flags & 0x7f00ffff || (flags >>> 16 & 255) > 28)
      fail('ArgumentException', 'Invalid decimal flags');
    lo = bits[0];
    mid = bits[1];
    hi = bits[2];
    negative = !!(flags & 0x80000000);
    scale = flags >>> 16 & 255;
  } else if (args.length === 1) {
    if (lo == null) fail('ArgumentNullException', 'Expected a decimal bit array');
    if (typeof lo !== 'number' && typeof lo !== 'bigint' && !isDecimal(lo))
      fail('ArgumentException', 'Expected a number or a decimal bit array');
    return decimal(lo);
  } else if (args.length !== 5 || typeof negative !== 'boolean') {
    fail('ArgumentException', 'Expected three decimal words, sign and scale');
  }
  if (!Number.isInteger(scale) || scale < 0 || scale > 28)
    fail('ArgumentOutOfRangeException', 'Decimal scale must be between 0 and 28');
  const magnitude = word(lo) | (word(mid) << 32n) | (word(hi) << 64n);
  return makeDecimal(negative ? -magnitude : magnitude, scale, negative && !magnitude);
}

function getBits(value) {
  const { coefficient, scale, negative } = decimalParts(decimal(value));
  const magnitude = coefficient < 0n ? -coefficient : coefficient;
  const signedWord = bits => Number(BigInt.asIntN(32, bits));
  return [signedWord(magnitude), signedWord(magnitude >> 32n), signedWord(magnitude >> 64n),
    (scale << 16) | (negative ? 0x80000000 : 0)];
}

export function parseDecimal(value,styles,provider) {
  if (value == null) fail('ArgumentNullException', 'Expected a decimal string');
  if (typeof value !== 'string') fail('FormatException', 'Invalid decimal');
  // NumberStyles.Number accepts a trailing sign and group separators, but no
  // exponent. Pass the original digits to the exact parser, never via Number.
  let text = invariantNumber(value,provider ?? styles).trim();
  if (/[+-]$/.test(text)) text = text.at(-1) + text.slice(0,-1).trimEnd();
  if (!/^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)$/.test(text))
    fail('FormatException', 'Invalid decimal');
  return decimal(text.replaceAll(',', ''));
}

function tryParse(input, ...args) {
  const out = args.at(-1);
  if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
  let result;
  try { result = parseDecimal(input,...args.slice(0,-1)); }
  catch (error) {
    if (!(error instanceof Thrown)) throw error;
    out.set(makeDecimal(0n));
    return false;
  }
  out.set(result);
  return true;
}

export function decimalSign(value) {
  const { coefficient } = decimalParts(decimal(value));
  return coefficient < 0n ? -1 : coefficient > 0n ? 1 : 0;
}

function negate(value) {
  const { coefficient, scale, negative } = decimalParts(decimal(value));
  return makeDecimal(-coefficient, scale, !coefficient && !negative);
}

export function decimalAbs(value) {
  const { coefficient, scale } = decimalParts(decimal(value));
  return makeDecimal(coefficient < 0n ? -coefficient : coefficient, scale);
}

export function decimalClamp(value, min, max) {
  if (decimalOp('>', min, max)) fail('ArgumentException', 'Minimum exceeds maximum');
  return decimal(decimalOp('<', value, min) ? min : decimalOp('>', value, max) ? max : value);
}

function typedRound(hints, value, digits = 0, mode) {
  if (mode === undefined && simple(hints[1]) === 'MidpointRounding') return roundDecimal(decimal(value), 0, digits);
  return roundDecimal(decimal(value), digits, mode);
}

const max = (1n << 96n) - 1n;
export const Decimal = {
  MinValue: makeDecimal(-max), MaxValue: makeDecimal(max),
  One: makeDecimal(1n), Zero: makeDecimal(0n), MinusOne: makeDecimal(-1n),
  Parse: parseDecimal, TryParse: tryParse, GetBits: getBits,
  Compare: (a,b) => decimalOp('<',a,b) ? -1 : decimalOp('>',a,b) ? 1 : 0,
  Equals: (a,b) => decimalOp('==',a,b),
  IsNegative: v => decimalParts(decimal(v)).negative,
  IsPositive: v => !decimalParts(decimal(v)).negative,
  Add: (a,b) => decimalOp('+',a,b),
  Subtract: (a,b) => decimalOp('-',a,b),
  Multiply: (a,b) => decimalOp('*',a,b),
  Divide: (a,b) => decimalOp('/',a,b),
  Remainder: (a,b) => decimalOp('%',a,b),
  Negate: negate,
  Round: withArgumentTypes((...args) => typedRound([], ...args), typedRound),
  Ceiling: v => roundDecimal(decimal(v), 0, MidpointRounding.ToPositiveInfinity),
  Floor: v => roundDecimal(decimal(v), 0, MidpointRounding.ToNegativeInfinity),
  Truncate: v => roundDecimal(decimal(v), 0, MidpointRounding.ToZero),
  Abs: decimalAbs, Sign: decimalSign, Clamp: decimalClamp,
  Min: (a,b) => decimal(decimalOp('<',a,b) ? a : b),
  Max: (a,b) => decimal(decimalOp('>=',a,b) ? a : b),
  ToSingle: v => Math.fround(decimalNumber(decimal(v))),
  ToDouble: v => decimalNumber(decimal(v)),
};
