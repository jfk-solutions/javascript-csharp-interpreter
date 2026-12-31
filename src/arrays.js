import { isArray } from './clr/sequence.js';
import { defaultValue } from './runtime/types.js';

const shape = Symbol.for('csharp.dimensions');
const type = Symbol.for('csharp.arrayType');
const limit = 100000;

/** Return a snapshot. Nested JS arrays without a shape are jagged, with rank one. */
export function arrayDimensions(value) {
  if (!isArray(value)) return undefined;
  return Object.freeze(value[shape]?.slice() ?? [value.length]);
}

/** Build a fixed-shape C# array from flat, row-major host values. */
export function createRectangularArray(elementType, dimensions, values) {
  if (typeof elementType !== 'string' || !elementType.trim() || elementType.length > 1024)
    throw new TypeError('Expected an element type name');
  elementType = elementType.trim();
  if (!Array.isArray(dimensions) || !dimensions.length || dimensions.length > 32)
    throw new RangeError('Array rank must be between 1 and 32');
  const lengths = Object.freeze(dimensions.slice());
  // Bound intermediate rows too. A zero final dimension does not make
  // allocating millions of empty rows safe.
  let count = 1, rows = 0;
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i];
    if (!Number.isSafeInteger(length) || length < 0 || length > limit)
      throw new RangeError('Invalid array dimension');
    count *= length;
    if (i < lengths.length - 1) rows += count;
    if (count > limit || rows > limit) throw new RangeError('Array size limit exceeded');
  }

  const items = [];
  if (values !== undefined) {
    for (const value of values) {
      if (items.length === count) throw new RangeError('Too many array elements');
      items.push(value);
    }
    if (items.length < count) throw new RangeError('Too few array elements');
  }

  let index = 0;
  function build(level) {
    const result = new Array(lengths[level]);
    const leaf = level === lengths.length - 1;
    for (let i = 0; i < result.length; i++) {
      if (!leaf) result[i] = build(level + 1);
      else result[i] = values === undefined ? defaultValue(elementType) : items[index++];
    }
    if (level === 0) {
      const suffix = '[' + ','.repeat(lengths.length - 1) + ']';
      Object.defineProperty(result, type, { value: elementType + suffix });
      if (!leaf) Object.defineProperty(result, shape, { value: lengths });
    }
    if (!leaf) return Object.freeze(result);
    Object.defineProperty(result, 'length', { writable: false });
    return Object.seal(result);
  }
  return build(0);
}
