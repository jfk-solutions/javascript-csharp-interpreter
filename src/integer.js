import {Thrown} from './runtime/errors.js';

// Keep ordinary values compatible with Number-based host APIs. Convert to
// BigInt before a 64-bit calculation, then compact the exact result once.
const safe = BigInt(Number.MAX_SAFE_INTEGER);
export function compact(value) {
  return value >= -safe && value <= safe ? Number(value) : value;
}

export function fit64(value,type,checked = false) {
  const unsigned = type === 'ulong';
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      throw new Thrown({Name:'OverflowException',Message:'Expected a finite integer.'});
    value = BigInt(Math.trunc(value));
  }
  if (typeof value !== 'bigint') throw new TypeError('Expected an integer');
  const result = unsigned ? BigInt.asUintN(64,value) : BigInt.asIntN(64,value);
  if (checked && result !== value)
    throw new Thrown({Name:'OverflowException',Message:'Value outside ' + type + ' range.'});
  return compact(result);
}
