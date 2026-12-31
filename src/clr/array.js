import { deferred, integer, isArray, itemAt, method, read } from './sequence.js';
import { isReference } from '../runtime/references.js';
import { decimalOp, isDecimal } from '../decimal.js';
import { stringComparerKey } from './system/strings.js';

const dimensions = Symbol.for('csharp.dimensions');
const arrayType = Symbol.for('csharp.arrayType');

function shape(value) {
  if (!isArray(value)) throw new TypeError('Expected array');
  return value[dimensions] ?? [value.length];
}

function size(dims) {
  return dims.reduce((a, b) => a * b, 1);
}

function element(value, indices) {
  if (indices.length === 1 && isArray(indices[0])) indices = indices[0];
  if (!indices.length || indices.length > 32) throw new RangeError('Invalid array rank');
  if (value[dimensions] && value[dimensions].length !== indices.length)
    throw new RangeError('Invalid array rank');
  for (let i = 0; i < indices.length; i++) {
    if (!isArray(value)) throw new TypeError('Expected array');
    const index = integer(itemAt(indices, i), value.length - 1);
    if (i === indices.length - 1) return { value, index };
    value = itemAt(value, index);
  }
}

function store(value, index, item) {
  if (!Object.hasOwn(value, index)) throw new RangeError('Missing array element');
  if (!Array.isArray(value) && typeof item !== 'number' && typeof item !== 'bigint')
    throw new TypeError('Expected a numeric element');
  value[index] = item;
}

function linear(value, dims, offset) {
  if (dims.length === 1) return { value, index: offset };
  const indices = [];
  for (let i = dims.length - 1; i >= 0; i--) {
    indices[i] = offset % dims[i];
    offset = Math.floor(offset / dims[i]);
  }
  return element(value, indices);
}

function elementType(value) {
  return value[arrayType]?.replace(/\[,*\]\??$/, '');
}

function typedZero(value) {
  if (Array.isArray(value)) return null;
  return value instanceof BigInt64Array || value instanceof BigUint64Array ? 0n : 0;
}

function compareScalar(a, b) {
  if (a === b) return 0;
  if (a == null || b == null) return a == null ? -1 : 1;
  if (isDecimal(a) || isDecimal(b)) {
    if (decimalOp('==', a, b)) return 0;
    return decimalOp('<', a, b) ? -1 : 1;
  }
  for (const value of [a, b]) {
    if (!['string', 'number', 'bigint', 'boolean'].includes(typeof value))
      throw new TypeError('Expected a scalar ordering key');
  }
  if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : -1;
  if (Number.isNaN(b)) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function array(runtime) {
  const { tick, defaultValue = () => null, copyValue = item => item, valueEquals = Object.is } = runtime;
  function vector(value) {
    if (shape(value).length !== 1) throw new RangeError('Expected a one-dimensional array');
    return value;
  }

  function resize(reference, length) {
    if (!isReference(reference) || reference.modifier !== 'ref') throw new TypeError('Expected ref argument');
    integer(length, 100000);
    const source = reference.get();
    if (source != null && vector(source).length === length) return;
    const type = source?.[arrayType] ?? reference.type;
    const element = type?.replace(/\[\]\??$/, '');
    const initial = defaultValue(element);
    const result = [];
    for (let i = 0; i < length; i++) {
      tick();
      result.push(copyValue(i < source?.length ? itemAt(source, i) : initial, element));
    }
    if (type) Object.defineProperty(result, arrayType, {value: type});
    reference.set(result);
  }

  function clone(value, rank, type = elementType(value)) {
    const result = [];
    for (let i = 0; i < value.length; i++) {
      tick();
      const item = itemAt(value, i);
      result.push(rank > 1 ? clone(item, rank - 1, type) : copyValue(item, type));
    }
    for (const key of [dimensions, arrayType]) {
      if (Object.hasOwn(value, key)) Object.defineProperty(result, key, {value: value[key]});
    }
    return result;
  }

  function range(length, start = 0, count) {
    integer(start, length);
    return count === undefined ? length - start : integer(count, length - start);
  }

  function find(value, predicate, start, count, reverse = false) {
    const length = vector(value).length;
    if (typeof predicate !== 'function') throw new TypeError('Expected predicate');
    start ??= reverse ? length - 1 : 0;
    if (reverse) {
      if (length || start !== -1) integer(start, length - 1);
      count = range(start + 1, 0, count);
    } else count = range(length, start, count);
    const type = elementType(value);
    for (let i = 0; i < count; i++) {
      tick();
      const index = reverse ? start - i : start + i;
      if (predicate(copyValue(itemAt(value, index), type))) return index;
    }
    return -1;
  }

  function matches(value, predicate, reverse) {
    const index = find(value, predicate, undefined, undefined, reverse);
    const type = elementType(value);
    if (index >= 0) return copyValue(itemAt(value, index), type);
    return type ? defaultValue(type) : typedZero(value);
  }

  function comparison(comparer) {
    if (comparer == null) return compareScalar;
    let compare = comparer;
    if (stringComparerKey(comparer)) compare = comparer.Compare;
    else if (runtime.scriptType?.(comparer) && runtime.isType(comparer, 'IComparer'))
      compare = runtime.member(comparer, 'Compare', {call: true})?.get();
    if (typeof compare !== 'function') throw new TypeError('Expected comparison delegate or comparer');
    return (a, b) => {
      const result = compare(copyValue(a), copyValue(b));
      if (!Number.isInteger(result)) throw new TypeError('Expected integer comparison result');
      return result;
    };
  }

  function sort(keys, ...args) {
    const length = vector(keys).length;
    // Paired overloads apply the same permutation to keys and values.
    const items = isArray(args[0]) || args[0] === null ? args.shift() : undefined;
    const [start = 0, count] = args.length > 1 ? args.splice(0, 2) : [];
    const n = range(length, start, count);
    if (n > 100000) throw new RangeError('Array size limit exceeded');
    if (items) range(vector(items).length, start, n);
    const compare = comparison(args[0]);
    const rows = [];
    for (let i = start; i < start + n; i++) {
      tick();
      rows.push({ key: itemAt(keys, i), item: items && itemAt(items, i) });
    }
    rows.sort((a, b) => {
      tick();
      return compare(a.key, b.key);
    });
    for (let i = 0; i < n; i++) {
      tick();
      store(keys, start + i, rows[i].key);
      if (items) store(items, start + i, rows[i].item);
    }
  }

  function binarySearch(value, ...args) {
    const [start = 0, count] = args.length > 2 ? args.splice(0, 2) : [];
    let lo = start, hi = start + range(vector(value).length, start, count) - 1;
    const compare = comparison(args[1]);
    while (lo <= hi) {
      tick();
      const mid = Math.floor((lo + hi) / 2);
      const cmp = compare(itemAt(value, mid), args[0]);
      if (cmp === 0) return mid;
      if (cmp < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return ~lo;
  }

  function segment(value, start = 0, count) {
    integer(start, vector(value).length);
    count ??= value.length - start;
    integer(count, value.length - start);
    return deferred(function* () {
      for (let i = 0; i < count; i++) {
        tick();
        yield itemAt(value, start + i);
      }
    }, {Array: value, Offset: start, Count: count});
  }

  function copy(source, start, target, dest, length) {
    const from = shape(source), to = shape(target);
    if (from.length !== to.length) throw new RangeError('Array ranks differ');
    integer(length);
    integer(start, size(from) - length);
    integer(dest, size(to) - length);
    // Snapshot the source slice so overlapping copies work in both directions.
    const items = [];
    const type = elementType(source);
    for (let i = 0; i < length; i++) {
      tick();
      const { value, index } = linear(source, from, start + i);
      items.push(copyValue(itemAt(value, index), type));
    }
    for (let i = 0; i < length; i++) {
      const { value, index } = linear(target, to, dest + i);
      store(value, index, items[i]);
    }
  }

  function member(value, key) {
    if (!isArray(value)) return;
    if (key === 'CopyTo' && runtime.isList?.(value)) return;
    const dims = shape(value);
    if (key === 'Length' || key === 'LongLength') return read(size(dims));
    if (key === 'Rank') return read(dims.length);
    return method({
      Clone: () => clone(value, dims.length),
      CopyTo: (target, index) => copy(value, 0, target, index, vector(value).length),
      GetLongLength: dimension => dims[integer(dimension, dims.length - 1)],
      GetLowerBound(dimension) { integer(dimension, dims.length - 1); return 0; },
      GetUpperBound: dimension => dims[integer(dimension, dims.length - 1)] - 1,
      GetLength(dimension) {
        if (dimension === 1 && !value[dimensions] && value.length && isArray(itemAt(value, 0))) return value[0].length;
        return dims[integer(dimension, dims.length - 1)];
      },
      GetValue(...indices) {
        const cell = element(value, indices);
        return itemAt(cell.value, cell.index);
      },
      SetValue(item, ...indices) {
        const cell = element(value, indices);
        store(cell.value, cell.index, item);
      }
    }, key);
  }

  return {
    classes: { ArraySegment: segment },
    globals: {
      Array: {
        Empty: () => [],
        Resize: resize,
        Fill(value, item, start = 0, count) {
          const end = start + range(vector(value).length, start, count);
          const type = elementType(value);
          for (let i = start; i < end; i++) {
            tick();
            store(value, i, copyValue(item, type));
          }
        },
        Clear(value, start = 0, count) {
          const dims = shape(value);
          const end = start + range(size(dims), start, count);
          const type = elementType(value);
          const initial = type ? defaultValue(type) : typedZero(value);
          for (let i = start; i < end; i++) {
            tick();
            const cell = linear(value, dims, i);
            store(cell.value, cell.index, copyValue(initial, type));
          }
        },
        Sort: sort,
        BinarySearch: binarySearch,
        Reverse(value, start = 0, count) {
          let last = start + range(vector(value).length, start, count) - 1;
          for (let i = start; i < last; i++, last--) {
            tick();
            const first = itemAt(value, i);
            store(value, i, itemAt(value, last));
            store(value, last, first);
          }
        },
        Exists: (value, predicate) => find(value, predicate) >= 0,
        IndexOf: (value, item, start, count) => find(value, x => valueEquals(x, item), start, count),
        LastIndexOf: (value, item, start, count) => find(value, x => valueEquals(x, item), start, count, true),
        Find: (value, predicate) => matches(value, predicate, false),
        FindLast: (value, predicate) => matches(value, predicate, true),
        FindIndex: (value, ...args) => find(value, args.pop(), args[0], args[1]),
        FindLastIndex: (value, ...args) => find(value, args.pop(), args[0], args[1], true),
        FindAll(value, predicate) {
          const result = [];
          find(value, item => {
            if (predicate(copyValue(item))) {
              if (result.length >= 100000) throw new RangeError('Array size limit exceeded');
              result.push(item);
            }
            return false;
          });
          if (value[arrayType]) Object.defineProperty(result, arrayType, {value: value[arrayType]});
          return result;
        },
        TrueForAll: (value, predicate) => find(value, item => !predicate(item)) < 0,
        ForEach(value, action) {
          find(value, item => { action(item); return false; });
        },
        ConvertAll(value, convert) {
          vector(value);
          const result = [];
          for (let i = 0; i < value.length; i++) {
            tick();
            result.push(convert(itemAt(value, i)));
          }
          return result;
        },
        Copy(...args) {
          if (args.length === 3) return copy(args[0], 0, args[1], 0, args[2]);
          copy(...args);
        }
      },
      Buffer: { BlockCopy: copy } // byte[] only
    },
    member
  };
}
