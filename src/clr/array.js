import { deferred, integer, isArray, itemAt, method, read } from './sequence.js';
import { isReference } from '../runtime/references.js';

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

export function array({ tick, defaultValue = () => null }) {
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
    const initial = defaultValue(type?.replace(/\[\]\??$/, ''));
    const result = [];
    for (let i = 0; i < length; i++) {
      tick();
      result.push(i < source?.length ? itemAt(source, i) : initial);
    }
    if (type) Object.defineProperty(result, arrayType, {value: type});
    reference.set(result);
  }

  function clone(value, rank) {
    const result = [];
    for (let i = 0; i < value.length; i++) {
      tick();
      const item = itemAt(value, i);
      result.push(rank > 1 ? clone(item, rank - 1) : item);
    }
    for (const key of [dimensions, arrayType]) {
      if (Object.hasOwn(value, key)) Object.defineProperty(result, key, {value: value[key]});
    }
    return result;
  }

  function find(value, predicate, start = 0, count) {
    integer(start, vector(value).length);
    count ??= value.length - start;
    integer(count, value.length - start);
    for (let i = start; i < start + count; i++) {
      tick();
      if (predicate(itemAt(value, i))) return i;
    }
    return -1;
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
    for (let i = 0; i < length; i++) {
      tick();
      const { value, index } = linear(source, from, start + i);
      items.push(itemAt(value, index));
    }
    for (let i = 0; i < length; i++) {
      const { value, index } = linear(target, to, dest + i);
      store(value, index, items[i]);
    }
  }

  function member(value, key) {
    if (!isArray(value)) return;
    const dims = shape(value);
    if (key === 'Length' || key === 'LongLength') return read(size(dims));
    if (key === 'Rank') return read(dims.length);
    return method({
      Clone: () => clone(value, dims.length),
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
        Exists: (value, predicate) => find(value, predicate) >= 0,
        IndexOf: (value, item, start, count) =>
          find(value, x => x === item || (Number.isNaN(x) && Number.isNaN(item)), start, count),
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
