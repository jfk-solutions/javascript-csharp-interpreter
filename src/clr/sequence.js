import { Thrown } from '../runtime/errors.js';

// Array-backed lists and their read-only views share a mutation counter.
export const listStates = new WeakMap();
// Array-backed CLR views opt in without inspecting properties on host arrays.
export const readOnlyArrays = new WeakSet();
// Registered CLR sequences can publish the current element's boxed type
// without attaching metadata to host iterators or to primitive values.
export const typedEnumerables = new WeakMap();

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

// Only iterators registered here may be consumed implicitly. Each enumeration
// gets a fresh generator, so callbacks run again against the current source.
const factories = new WeakMap();
export const isDeferred = value => factories.has(value);

export function deferred(factory, members) {
  const sequence = Object.freeze({
    ...members,
    [Symbol.iterator]: factory,
    GetEnumerator() {
      const iterator = factory();
      let current, done = false;
      return Object.freeze({
        get Current() { return current; },
        MoveNext() {
          if (done) return false;
          const step = iterator.next();
          done = step.done;
          current = step.value;
          return !done;
        },
        Dispose() {
          if (done) return;
          done = true;
          current = undefined;
          iterator.return?.();
        }
      });
    }
  });
  factories.set(sequence, factory);
  return sequence;
}

export function isSequence(value) {
  return isDeferred(value) || isArray(value) || value instanceof Map || value instanceof Set || typeof value === 'string';
}

// Limit iteration to known container types. A host-supplied Symbol.iterator
// must not implicitly grant a method to interpreted code.
export function* iterate(value, tick) {
  if (isDeferred(value)) {
    const iterator = factories.get(value)();
    let done = false;
    try {
      while (true) {
        tick();
        const step = iterator.next();
        if (step.done) { done = true; break; }
        yield step.value;
      }
    } finally {
      if (!done) iterator.return?.();
    }
  } else if (isArray(value) || typeof value === 'string') {
    const state = listStates.get(value), version = state?.version;
    for (let i = 0; i < value.length; i++) {
      tick();
      yield itemAt(value, i);
      if (state && version !== state.version)
        throw new Thrown({Name:'InvalidOperationException',Message:'List changed during enumeration'});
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
