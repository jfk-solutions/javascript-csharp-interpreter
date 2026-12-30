import { integer, iterate, method, read } from './sequence.js';

const lists = new WeakSet();
const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get;
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;

export function list(values) {
  const result = Array.from(values);
  lists.add(result);
  return result;
}

export function collections({ tick }) {
  function contents(input) {
    if (typeof input === 'number') {
      integer(input); // Capacity is only a hint for JavaScript containers.
      return [];
    }
    return input === undefined ? [] : iterate(input, tick);
  }

  function Dictionary(input) {
    const result = new Map();
    for (const { Key, Value } of contents(input)) result.set(Key, Value);
    return result;
  }

  function member(value, key, context = {}) {
    if (value instanceof Map || value instanceof Set) {
      const prototype = value instanceof Set ? Set.prototype : Map.prototype;
      if (key === 'Count' && !context.call)
        return read((value instanceof Set ? setSize : mapSize).call(value));
      if (key === 'Clear') return read(() => prototype.clear.call(value));
      if (key === 'Remove') return read(k => prototype.delete.call(value, k));
      if (value instanceof Set) {
        return method({
          Add(item) {
            if (prototype.has.call(value, item)) return false;
            prototype.add.call(value, item);
            return true;
          },
          Contains: item => prototype.has.call(value, item)
        }, key);
      }
      if (key === 'Keys' || key === 'Values') {
        return read(Array.from(iterate(value, tick), pair => key === 'Keys' ? pair.Key : pair.Value));
      }
      return method({
        Add(k, item) {
          if (k == null) throw new TypeError('Null dictionary key');
          if (prototype.has.call(value, k)) throw new Error('Duplicate dictionary key');
          prototype.set.call(value, k, item);
        },
        ContainsKey: k => prototype.has.call(value, k),
        TryGetValue(k, output) {
          if (!output?.[Symbol.for('csharp.ref')]) throw new TypeError('Expected out argument');
          const exists = prototype.has.call(value, k);
          output.set(exists ? prototype.get.call(value, k) : null);
          return exists;
        }
      }, key);
    }
    if (!lists.has(value)) return;
    if (key === 'Count' && !context.call) return read(value.length);
    function find(predicate) {
      let i = 0;
      for (const item of iterate(value, tick)) {
        if (predicate(item)) return i;
        i++;
      }
      return -1;
    }
    function indexOf(item) { return find(v => v === item); }
    return method({
      Add(item) { value.push(item); },
      AddRange(source) {
        const items = source === value ? list(iterate(value, tick)) : iterate(source, tick);
        for (const item of items) value.push(item);
      },
      Clear() { value.length = 0; },
      Contains: item => indexOf(item) >= 0,
      IndexOf: indexOf,
      FindIndex: find,
      Find(predicate) {
        const index = find(predicate);
        return index === -1 ? null : value[index];
      },
      Insert(index, item) { value.splice(integer(index, value.length), 0, item); },
      Remove(item) {
        const index = indexOf(item);
        if (index < 0) return false;
        value.splice(index, 1);
        return true;
      },
      RemoveAt(index) { value.splice(integer(index, value.length - 1), 1); },
      ForEach(action) {
        for (const item of iterate(value, tick)) action(item);
      },
      ToArray: () => Array.from(iterate(value, tick))
    }, key);
  }

  return {
    classes: {
      List: input => list(contents(input)),
      Dictionary,
      HashSet: input => new Set(contents(input))
    },
    member
  };
}
