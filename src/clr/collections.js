import { deferred, integer, isArray, iterate, method, read } from './sequence.js';
import { makeKeySelector } from '../runtime/keys.js';
import { isReference } from '../runtime/references.js';
import { stringComparerKey } from './system/strings.js';
import { typeArguments } from '../runtime/types.js';
import { decimalOp, isDecimal } from '../decimal.js';
import { queueOperations } from './queue.js';

const lists = new WeakSet();
const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get;
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
const stacks = new WeakMap();
const views = new WeakSet();
const legacyLists = new WeakSet();
const identity = value => value;

// Keep original key spelling in enumeration, even when lookup ignores case.
function keyIndex(comparer, tick, structKey) {
  if (comparer == null) return makeKeySelector(tick, structKey);
  const normalize = stringComparerKey(comparer);
  if (!normalize) throw new TypeError('Unsupported collection comparer');
  const keys = new Map();
  function lookup(value, insert = true) {
    const key = normalize(value);
    if (keys.has(key)) return keys.get(key);
    if (insert) keys.set(key, value);
    return value;
  }
  lookup.delete = value => keys.delete(normalize(value));
  lookup.clear = () => keys.clear();
  return lookup;
}

function compare(a, b) {
  if (a === b) return 0;
  if (a == null || b == null) return a == null ? -1 : 1;
  if (isDecimal(a) || isDecimal(b)) {
    if (decimalOp('==', a, b)) return 0;
    return decimalOp('<', a, b) ? -1 : 1;
  }
  for (const value of [a, b]) {
    if (!['string','number','bigint','boolean'].includes(typeof value))
      throw new TypeError('Expected a scalar ordering key');
  }
  return a < b ? -1 : 1;
}

class KeyedMap extends Map {
  #lookup;
  #compare;
  #copy;
  constructor(comparer, tick, sorted, structKey, copy) {
    super();
    this.#lookup = keyIndex(comparer, tick, structKey);
    this.#copy = copy;
    if (sorted) this.#compare = (a,b) => {
      tick();
      return comparer ? comparer.Compare(a,b) : compare(a,b);
    };
  }
  get(key) { return this.#copy(super.get(this.#lookup(key, false))); }
  has(key) { return super.has(this.#lookup(key, false)); }
  set(key, item) {
    if (key == null) throw new TypeError('Null dictionary key');
    const canonical = this.#lookup(this.#copy(key));
    item = this.#copy(item);
    if (!this.#compare || super.has(canonical)) return super.set(canonical, item);
    // Keep insertion order sorted so indexed lookup, Keys, Values and foreach
    // all see the same order, including after indexer writes.
    const following = [];
    for (const pair of super.entries()) {
      if (this.#compare(pair[0], key) > 0) following.push(pair);
    }
    super.set(canonical, item);
    for (const [k,v] of following) {
      super.delete(k);
      super.set(k, v);
    }
    return this;
  }
  delete(key) {
    if (!super.delete(this.#lookup(key, false))) return false;
    this.#lookup.delete(key);
    return true;
  }
  clear() { this.#lookup.clear(); super.clear(); }
}

class KeyedSet extends Set {
  #lookup;
  #copy;
  constructor(comparer, tick, structKey, copy) {
    super();
    this.#lookup = keyIndex(comparer, tick, structKey);
    this.#copy = copy;
  }
  add(item) { return super.add(this.#lookup(this.#copy(item))); }
  canonical(item) { return this.#lookup(item, false); }
  has(item) { return super.has(this.#lookup(item, false)); }
  delete(item) {
    if (!super.delete(this.#lookup(item, false))) return false;
    this.#lookup.delete(item);
    return true;
  }
  clear() { this.#lookup.clear(); super.clear(); }
}

export function list(values, legacy = false, copy = identity) {
  const result = Array.from(values, item => copy(item));
  lists.add(result);
  if (legacy) legacyLists.add(result);
  return result;
}

export function collections(runtime) {
  const { tick, defaultValue = () => null, copyValue = identity, structKey, isType } = runtime;
  // Contains(T, IEqualityComparer<T>) is an extension when LINQ is loaded.
  const contains = (value, test) => function(item,comparer) {
    if (arguments.length === 1) return test(item);
    if (arguments.length === 2 && runtime.linqContains) return runtime.linqContains(value,item,comparer);
    throw new TypeError('Unsupported Contains overload');
  };
  const queues = queueOperations({tick, defaultValue, copyValue});
  function contents(input) {
    if (typeof input === 'number') {
      integer(input); // Capacity is only a hint for JavaScript containers.
      return [];
    }
    return input == null ? [] : iterate(input, tick);
  }

  function Dictionary(input, comparer, sorted = false) {
    if (stringComparerKey(input)) [input, comparer] = [undefined, input];
    const result = new KeyedMap(comparer, tick, sorted, structKey, copyValue);
    for (const pair of contents(input)) {
      if (!Object.hasOwn(pair, 'Key') || !Object.hasOwn(pair, 'Value'))
        throw new TypeError('Expected key-value pairs');
      if (result.has(pair.Key)) throw new Error('Duplicate dictionary key');
      result.set(pair.Key, pair.Value);
    }
    return result;
  }

  function HashSet(input, comparer) {
    if (stringComparerKey(input)) [input, comparer] = [undefined, input];
    const result = new KeyedSet(comparer, tick, structKey, copyValue);
    for (const item of contents(input)) result.add(item);
    return result;
  }

  function Stack(input) {
    const values = Array.from(contents(input), item => copyValue(item));
    const result = deferred(function* () {
      for (let i = values.length - 1; i >= 0; i--) {
        tick();
        yield copyValue(values[i]);
      }
    });
    stacks.set(result, values);
    return result;
  }

  function copyTo(source, target, index) {
    if (!isArray(target)) throw new TypeError('Expected target array');
    const items = Array.from(iterate(source, tick));
    integer(index, target.length - items.length);
    for (const value of items) {
      if (!Object.hasOwn(target, index)) throw new RangeError('Missing array element');
      if (!Array.isArray(target) && typeof value !== 'number' && typeof value !== 'bigint')
        throw new TypeError('Expected numeric value');
      target[index++] = copyValue(value);
    }
  }

  function member(value, key, context = {}) {
    if (stacks.has(value)) {
      const values = stacks.get(value);
      if (key === 'Count' && !context.call) return read(values.length);
      function top(remove) {
        if (!values.length) throw new Error('Stack is empty');
        return copyValue(remove ? values.pop() : values.at(-1));
      }
      return method({
        Push(item) { values.push(copyValue(item)); },
        Peek: () => top(false),
        Pop: () => top(true),
        Clear() { values.length = 0; },
        ToArray: () => Array.from(iterate(value, tick)),
        CopyTo: (target, index) => copyTo(value, target, index)
      }, key);
    }
    if (value instanceof Map || value instanceof Set) {
      const prototype = value instanceof KeyedMap ? KeyedMap.prototype :
        value instanceof KeyedSet ? KeyedSet.prototype :
        value instanceof Set ? Set.prototype : Map.prototype;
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
          Contains: contains(value, item => prototype.has.call(value, item)),
          CopyTo: (target, index = 0) => copyTo(value, target, index),
          ExceptWith(other) {
            for (const item of iterate(other, tick)) prototype.delete.call(value, item);
          },
          IntersectWith(other) {
            const retained = new Set();
            for (const item of iterate(other, tick)) {
              const original = value instanceof KeyedSet ? value.canonical(item) : item;
              if (prototype.has.call(value, item)) retained.add(original);
            }
            for (const item of iterate(value, tick))
              if (!retained.has(item)) prototype.delete.call(value, item);
          }
        }, key);
      }
      if (key === 'Keys' || key === 'Values') {
        const view = Array.from(iterate(value, tick), pair => copyValue(key === 'Keys' ? pair.Key : pair.Value));
        views.add(view);
        return read(Object.freeze(view));
      }
      const missing = () => defaultValue(typeArguments(context.receiverType ?? '')[1]);
      return method({
        Add(k, item) {
          if (k == null) throw new TypeError('Null dictionary key');
          if (prototype.has.call(value, k)) throw new Error('Duplicate dictionary key');
          prototype.set.call(value, k, item);
        },
        ContainsKey: k => prototype.has.call(value, k),
        GetValueOrDefault: (k, fallback) =>
          prototype.has.call(value, k) ? prototype.get.call(value, k) : fallback === undefined ? missing() : fallback,
        TryGetValue(k, output) {
          if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
          const exists = prototype.has.call(value, k);
          output.set(exists ? prototype.get.call(value, k) : missing());
          return exists;
        }
      }, key);
    }
    if (!lists.has(value) && !views.has(value)) return queues.member(value, key, context);
    if (key === 'Count' && !context.call) return read(value.length);
    const element = value[Symbol.for('csharp.elementType')] ??
      typeArguments(isType?.hostTypes?.get(value)?.[0] ?? context.receiverType ?? '')[0];
    const copy = item => copyValue(item, element);
    if (context.index) {
      integer(key, value.length - 1);
      return {
        type: element,
        get: () => copy(value[key]),
        set: views.has(value) ? undefined : item => { value[key] = copyValue(item); }
      };
    }
    function find(predicate) {
      let i = 0;
      for (const item of iterate(value, tick)) {
        if (predicate(copy(item))) return i;
        i++;
      }
      return -1;
    }
    function indexOf(item) {
      const canonical = makeKeySelector(tick, structKey);
      const expected = canonical(item);
      return find(v => canonical(v, false) === expected || (Number.isNaN(v) && Number.isNaN(expected)));
    }
    if (views.has(value)) {
      return method({
        Contains: contains(value, item => indexOf(item) >= 0),
        IndexOf: indexOf,
        CopyTo: (target, index) => copyTo(value, target, index)
      }, key);
    }
    return method({
      Add(item) {
        const index = value.push(copyValue(item)) - 1;
        if (legacyLists.has(value)) return index;
      },
      AddRange(source) {
        const items = Array.from(iterate(source, tick), item => copyValue(item));
        for (const item of items) value.push(item);
      },
      Clear() { value.length = 0; },
      CopyTo: (target, index = 0) => copyTo(value, target, index),
      ConvertAll: converter => list(iterate(value, tick), false, item => copyValue(converter(copy(item)))),
      AsReadOnly() {
        const view = new Proxy(value, {set: () => false, deleteProperty: () => false});
        views.add(view);
        return view;
      },
      Contains: contains(value, item => indexOf(item) >= 0),
      Exists: predicate => find(predicate) >= 0,
      TrueForAll: predicate => find(item => !predicate(item)) < 0,
      IndexOf: indexOf,
      FindIndex: find,
      Find(predicate) {
        const index = find(predicate);
        return index === -1 ? defaultValue(element) : copy(value[index]);
      },
      FindAll(predicate) {
        const matches = list([]);
        for (const item of iterate(value, tick)) if (predicate(copy(item))) matches.push(copy(item));
        return matches;
      },
      Insert(index, item) { value.splice(integer(index, value.length), 0, copyValue(item)); },
      Remove(item) {
        const index = indexOf(item);
        if (index < 0) return false;
        value.splice(index, 1);
        return true;
      },
      RemoveAt(index) { value.splice(integer(index, value.length - 1), 1); },
      RemoveRange(index, count) {
        integer(index, value.length);
        integer(count, value.length - index);
        value.splice(index, count);
      },
      RemoveAll(predicate) {
        const kept = [];
        for (const item of iterate(value, tick)) if (!predicate(copy(item))) kept.push(item);
        const removed = value.length - kept.length;
        value.length = 0;
        for (const item of kept) value.push(item);
        return removed;
      },
      Sort(comparison = compare) {
        if (stringComparerKey(comparison)) comparison = comparison.Compare;
        value.sort((a, b) => {
          tick();
          const order = comparison(copy(a), copy(b));
          if (typeof order !== 'number') throw new TypeError('Expected numeric comparison');
          return order;
        });
      },
      ForEach(action) {
        for (const item of iterate(value, tick)) action(copy(item));
      },
      ToArray() {
        const result = Array.from(iterate(value, tick), copy);
        if (element) Object.defineProperty(result, Symbol.for('csharp.arrayType'), {value: element + '[]'});
        return result;
      }
    }, key);
  }

  return {
    globals: {
      CollectionExtensions: Object.freeze({
        GetValueOrDefault(dictionary, key, fallback) {
          if (!(dictionary instanceof Map)) throw new TypeError('Expected dictionary');
          return member(dictionary, 'GetValueOrDefault').get()(key, fallback);
        }
      })
    },
    classes: {
      List: input => list(contents(input), false, copyValue),
      Dictionary,
      HashSet,
      KeyValuePair: (Key, Value) => Object.freeze({ Key: copyValue(Key), Value: copyValue(Value) }),
      SortedList: (input, comparer) => Dictionary(input, comparer, true),
      Queue: input => queues.create(input),
      Stack
    },
    member
  };
}
