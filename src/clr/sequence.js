export const isArray = value => Array.isArray(value) ||
  (ArrayBuffer.isView(value) && !(value instanceof DataView));

export function integer(value, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum)
    throw new RangeError('Index or count out of range');
  return value;
}

export function read(value) {
  return { get: () => value };
}

export function itemAt(value, index) {
  if (!Object.hasOwn(value, index)) throw new RangeError('Missing array element');
  return value[index];
}

export function method(table, key) {
  if (Object.hasOwn(table, key)) return read(table[key]);
}

export function isSequence(value) {
  return isArray(value) || value instanceof Map || value instanceof Set || typeof value === 'string';
}

// Limit iteration to known container types. A host-supplied Symbol.iterator
// must not implicitly grant a method to interpreted code.
export function* iterate(value, tick) {
  if (isArray(value) || typeof value === 'string') {
    for (let i = 0; i < value.length; i++) {
      tick();
      yield itemAt(value, i);
    }
  } else if (value instanceof Map) {
    for (const [Key, Value] of Map.prototype.entries.call(value)) {
      tick();
      yield { Key, Value };
    }
  } else if (value instanceof Set) {
    for (const item of Set.prototype.values.call(value)) {
      tick();
      yield item;
    }
  } else throw new TypeError('Expected a sequence');
}
