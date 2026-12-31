import { deferred, integer, isArray, itemAt, method, read } from './sequence.js';
import { isReference } from '../runtime/references.js';
import { boxedAt, markBox } from '../runtime/boxing.js';
import { withCallContext } from '../runtime/host.js';
import { simple } from '../runtime/types.js';
import { decimalOp, isDecimal } from '../decimal.js';
import { stringComparerKey } from './system/strings.js';

const dimensions = Symbol.for('csharp.dimensions');
const arrayType = Symbol.for('csharp.arrayType');
const arrayMethods = new Set(['Clone','CopyTo','GetLongLength','GetLowerBound','GetUpperBound',
  'GetLength','GetValue','SetValue']);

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

function store(value, index, item, box) {
  if (!Object.hasOwn(value, index)) throw new RangeError('Missing array element');
  if (!Array.isArray(value) && typeof item !== 'number' && typeof item !== 'bigint')
    throw new TypeError('Expected a numeric element');
  value[index] = item;
  markBox(value, index, box);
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

const boxedElement = type => /^(?:object|dynamic|(?:System\.)?Object)\??$/.test(type);
const typed = fn => withCallContext((...args) => fn({}, [], ...args), fn);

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
      if (i < source?.length) markBox(result, i, boxedAt(source, i));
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
      if (rank === 1) markBox(result, i, boxedAt(value, i));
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

  function find(value, predicate, start, count, reverse = false, inspect) {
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
      const box = boxedAt(value, index);
      const test = runtime.typedLambda?.(predicate, box ?? type) ?? predicate;
      const item = copyValue(itemAt(value, index), type);
      if (inspect ? inspect(test, item, box) : test(item)) return index;
    }
    return -1;
  }

  function indexOf(reverse) {
    return typed((context, hints, value, item, start, count) => {
      const expected = hints[1]?.boxedType ?? hints[1]?.type;
      return find(value, valueEquals, start, count, reverse, (equals, current, box) =>
        (!box || !expected || boxedElement(expected) || simple(box) === simple(expected)) &&
        equals(current, item));
    });
  }

  function matches(value, predicate, reverse, context) {
    const index = find(value, predicate, undefined, undefined, reverse);
    const type = elementType(value);
    context.type = type;
    if (index >= 0) context.boxedType = boxedAt(value, index);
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
      rows.push({ key: itemAt(keys, i), keyBox: boxedAt(keys, i),
        item: items && itemAt(items, i), itemBox: items && boxedAt(items, i) });
    }
    rows.sort((a, b) => {
      tick();
      return compare(a.key, b.key);
    });
    for (let i = 0; i < n; i++) {
      tick();
      store(keys, start + i, rows[i].key, rows[i].keyBox);
      if (items) store(items, start + i, rows[i].item, rows[i].itemBox);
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
    const boxes = boxedElement(elementType(target)) ? [] : undefined;
    for (let i = 0; i < length; i++) {
      tick();
      const { value, index } = linear(source, from, start + i);
      items.push(copyValue(itemAt(value, index), type));
      // Copy the type before overwriting overlapping cells, even when two
      // boxed numeric values have identical JavaScript representations.
      if (boxes) boxes.push(boxedAt(value, index) ?? type);
    }
    for (let i = 0; i < length; i++) {
      const { value, index } = linear(target, to, dest + i);
      store(value, index, items[i], boxes?.[i]);
    }
  }

  function member(value, key) {
    // Numeric indexes and unrelated collection methods are resolved elsewhere.
    // Do not build every Array method and its call context for each a[i].
    if (typeof key !== 'string' || !isArray(value)) return;
    if (key === 'Length' || key === 'LongLength') {
      const dims = value[dimensions];
      return read(dims ? size(dims) : value.length);
    }
    if (key === 'Rank') return read(value[dimensions]?.length ?? 1);
    if (!arrayMethods.has(key)) return;
    if (key === 'CopyTo' && runtime.isList?.(value)) return;
    const dims = shape(value);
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
      GetValue: typed((context, hints, ...indices) => {
        const cell = element(value, indices);
        const type = elementType(value);
        context.type = 'object';
        context.boxedType = boxedAt(cell.value, cell.index) ?? type;
        return copyValue(itemAt(cell.value, cell.index), type);
      }),
      SetValue: typed((context, hints, item, ...indices) => {
        const cell = element(value, indices);
        const type = elementType(value);
        const box = boxedElement(type) ? hints[0]?.boxedType ?? hints[0]?.type : undefined;
        store(cell.value, cell.index, copyValue(item, hints[0]?.type), box);
      })
    }, key);
  }

  return {
    classes: { ArraySegment: segment },
    globals: {
      Array: {
        Empty: () => [],
        Resize: resize,
        Fill: typed((context, hints, value, item, start = 0, count) => {
          const end = start + range(vector(value).length, start, count);
          const type = elementType(value);
          const box = boxedElement(type) ? hints[1]?.boxedType ?? hints[1]?.type : undefined;
          if (boxedElement(type)) item = copyValue(item, hints[1]?.type);
          for (let i = start; i < end; i++) {
            tick();
            store(value, i, copyValue(item, type), box);
          }
        }),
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
            const first = itemAt(value, i), box = boxedAt(value, i);
            store(value, i, itemAt(value, last), boxedAt(value, last));
            store(value, last, first, box);
          }
        },
        Exists: (value, predicate) => find(value, predicate) >= 0,
        IndexOf: indexOf(false),
        LastIndexOf: indexOf(true),
        Find: typed((context, hints, value, predicate) => matches(value, predicate, false, context)),
        FindLast: typed((context, hints, value, predicate) => matches(value, predicate, true, context)),
        FindIndex: (value, ...args) => find(value, args.pop(), args[0], args[1]),
        FindLastIndex: (value, ...args) => find(value, args.pop(), args[0], args[1], true),
        FindAll(value, predicate) {
          const result = [];
          find(value, predicate, undefined, undefined, false, (test, item, box) => {
            if (test(copyValue(item, elementType(value)))) {
              if (result.length >= 100000) throw new RangeError('Array size limit exceeded');
              result.push(item);
              markBox(result, result.length - 1, box);
            }
            return false;
          });
          if (value[arrayType]) Object.defineProperty(result, arrayType, {value: value[arrayType]});
          return result;
        },
        TrueForAll: (value, predicate) =>
          find(value, predicate, undefined, undefined, false, (test, item) => !test(item)) < 0,
        ForEach(value, action) {
          find(value, action, undefined, undefined, false, (visit, item) => { visit(item); return false; });
        },
        ConvertAll: typed((context, hints, value, convert) => {
          const input = elementType(vector(value));
          const selector = hints[1]?.selector;
          const output = context.types?.[1] ?? (selector === 'identity' ? input : selector);
          const result = [];
          find(value, convert, undefined, undefined, false, (transform, item, box) => {
            const converted = transform(item);
            result.push(copyValue(converted, output));
            if (boxedElement(output))
              markBox(result, result.length - 1, selector === 'identity' ? box ?? input : selector);
            return false;
          });
          if (output) {
            context.type = output + '[]';
            Object.defineProperty(result, arrayType, {value:context.type});
          }
          return result;
        }),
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
