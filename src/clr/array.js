import { integer, isArray, itemAt, method, read } from './sequence.js';

const dimensions = Symbol.for('csharp.dimensions');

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

export function array({ tick }) {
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
    globals: {
      Array: {
        Empty: () => [],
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
