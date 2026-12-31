import { deferred, integer, isArray, iterate, method, read, listStates as lists } from './sequence.js';
import { makeKeySelector } from '../runtime/keys.js';
import { isReference } from '../runtime/references.js';
import { Thrown } from '../runtime/errors.js';
import { stringComparerKey } from './system/strings.js';
import { typeArguments } from '../runtime/types.js';
import { decimalOp, isDecimal } from '../decimal.js';
import { queueOperations } from './queue.js';
import { linkedLists } from './linked-list.js';
import { keyValuePairs } from './key-value-pair.js';
import { equality } from './linq-equality.js';

const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get;
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
const stacks = new WeakMap();
const views = new WeakSet();
const legacyLists = new WeakSet();
const identity = value => value;
const fail = (Name, Message) => { throw new Thrown({Name, Message}); };

function range(length, index, count) {
  if (!Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(count) || count < 0)
    fail('ArgumentOutOfRangeException', 'Negative or invalid range');
  if (index > length || count > length - index)
    fail('ArgumentException', 'Range exceeds list size');
  return index + count;
}

function searchRange(length, reverse, start, count) {
  if (start === undefined) start = reverse ? length - 1 : 0;
  const valid = Number.isSafeInteger(start) && (reverse
    ? (length ? start >= 0 && start < length : start === -1)
    : start >= 0 && start <= length);
  if (!valid) fail('ArgumentOutOfRangeException', 'Invalid starting index');
  const remaining = reverse ? start + 1 : length - start;
  if (count === undefined) count = remaining;
  if (!Number.isSafeInteger(count) || count < 0 || count > remaining)
    fail('ArgumentOutOfRangeException', 'Invalid search count');
  return {start, count};
}

function compare(a, b) {
  if (a === b) return 0;
  if (a == null || b == null) return a == null ? -1 : 1;
  if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : -1;
  if (Number.isNaN(b)) return 1;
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
  constructor(comparer, tick, sorted, lookup, copy) {
    super();
    this.#lookup = lookup;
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
  #keys;
  constructor(keys, copy) {
    super();
    this.#keys = keys;
    this.#lookup = keys();
    this.#copy = copy;
  }
  empty() { return new KeyedSet(this.#keys,this.#copy); }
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

// Capacity is logical. Reserving space must never allocate a host array
// proportional to an untrusted script argument.
function checkCapacity(size, minimum = 0) {
  if (!Number.isSafeInteger(size) || size < minimum || size > 0x7fffffff)
    fail('ArgumentOutOfRangeException', 'Invalid list capacity');
  return size;
}

function grow(state, minimum) {
  if (state.capacity < minimum)
    state.capacity = Math.max(minimum, Math.min(0x7fffffc7, state.capacity * 2 || 4));
  return state.capacity;
}

export function list(values, legacy = false, copy = identity, capacity) {
  const result = Array.from(values, item => copy(item));
  lists.set(result, {capacity:capacity ?? result.length, version:0});
  if (legacy) legacyLists.add(result);
  return result;
}

export function collections(runtime) {
  const pairs = keyValuePairs(runtime);
  // The core Array module runs before optional collection namespaces. Its
  // members must defer to List<T> overloads for our array-backed containers.
  runtime.isList = value => lists.has(value) || views.has(value);
  const { tick, defaultValue = () => null, copyValue = identity, structKey, isType } = runtime;
  // Contains(T, IEqualityComparer<T>) is an extension when LINQ is loaded.
  const contains = (value, test) => function(item,comparer) {
    if (arguments.length === 1) return test(item);
    if (arguments.length === 2 && runtime.linqContains) return runtime.linqContains(value,item,comparer);
    throw new TypeError('Unsupported Contains overload');
  };
  const queues = queueOperations({tick, defaultValue, copyValue});
  const linked = linkedLists(runtime, copyTo, contains);
  const isComparer = value => stringComparerKey(value) ||
    (runtime.scriptType?.(value) && isType(value, 'IEqualityComparer'));
  function keyIndex(comparer, sorted = false) {
    if (comparer != null && !(sorted ? stringComparerKey(comparer) : isComparer(comparer)))
      throw new TypeError('Unsupported collection comparer');
    return equality(comparer, runtime).keys();
  }
  function contents(input) {
    if (typeof input === 'number') {
      integer(input); // Capacity is only a hint for JavaScript containers.
      return [];
    }
    return input == null ? [] : iterate(input, tick);
  }

  function Dictionary(input, comparer, sorted = false) {
    if (isComparer(input)) [input, comparer] = [undefined, input];
    const result = new KeyedMap(comparer, tick, sorted, keyIndex(comparer, sorted), copyValue);
    for (const pair of contents(input)) {
      if (!Object.hasOwn(pair, 'Key') || !Object.hasOwn(pair, 'Value'))
        throw new TypeError('Expected key-value pairs');
      if (result.has(pair.Key)) throw new Error('Duplicate dictionary key');
      result.set(pair.Key, pair.Value);
    }
    return result;
  }

  function HashSet(input, comparer) {
    if (isComparer(input)) [input, comparer] = [undefined, input];
    const result = new KeyedSet(()=>keyIndex(comparer), copyValue);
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

  function copyTo(source, target, index, count, element) {
    if (!isArray(target)) throw new TypeError('Expected target array');
    // Lists may overlap the destination. Sets can copy a limited prefix
    // directly without enumerating the unused tail.
    const items = count === undefined ? Array.from(iterate(source, tick)) : iterate(source,tick);
    count = count === undefined ? items.length : integer(count);
    integer(index, target.length - count);
    if (!count) return;
    for (const value of items) {
      if (!Object.hasOwn(target, index)) throw new RangeError('Missing array element');
      if (!Array.isArray(target) && typeof value !== 'number' && typeof value !== 'bigint')
        throw new TypeError('Expected numeric value');
      target[index++] = copyValue(value,element);
      if (!--count) break;
    }
  }

  function member(value, key, context = {}) {
    const link = linked.member(value, key, context);
    if (link) return link;
    const pair = pairs.member(value,key,context);
    if (pair) return pair;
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
      const args = typeArguments(context.receiverType ?? isType?.hostTypes?.get(value)?.[0] ?? '');
      function checkOutput(output) {
        if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
      }
      if (value instanceof Set) {
        const has = item=>prototype.has.call(value,item);
        const original = item=>value instanceof KeyedSet ? prototype.canonical.call(value,item) : item;
        const size = ()=>setSize.call(value);
        // Count distinct matches using the receiver's own representatives.
        // Preserve early exits even when the argument is a lazy sequence.
        function relation(other,kind,proper=false) {
          const seen = new Set(), count = size();
          let extra = false;
          if (other == null) fail('ArgumentNullException','Missing sequence');
          if (!count && kind === 'overlap') return false;
          if (!count && kind === 'subset' && !proper) return true;
          for (const item of iterate(other,tick)) {
            if (has(item)) {
              if (kind === 'overlap') return true;
              seen.add(original(item));
            } else {
              if (kind === 'equal' || kind === 'superset') return false;
              extra = true;
            }
            if (kind === 'subset' && seen.size === count && (!proper || extra)) return true;
            if (kind === 'superset' && proper && seen.size === count) return false;
          }
          if (kind === 'equal') return seen.size === count;
          if (kind === 'superset') return !proper || seen.size < count;
          return false;
        }
        return method({
          Add(item) {
            if (prototype.has.call(value, item)) return false;
            prototype.add.call(value, item);
            return true;
          },
          Contains: contains(value,has),
          TryGetValue(item,output) {
            checkOutput(output);
            const found = has(item);
            output.set(found ? copyValue(original(item),args[0]) : defaultValue(args[0]));
            return found;
          },
          CopyTo:(target,index=0,count=size())=>copyTo(value,target,index,count,args[0]),
          Remove:item=>prototype.delete.call(value,item),
          RemoveWhere(predicate) {
            if (predicate == null) fail('ArgumentNullException','Missing predicate');
            if (typeof predicate !== 'function') throw new TypeError('Expected predicate');
            let removed = 0;
            const test = runtime.typedLambda?.(predicate,args[0]) ?? predicate;
            for (const item of iterate(value,tick))
              if (test(copyValue(item,args[0])) && prototype.delete.call(value,item)) removed++;
            return removed;
          },
          IsSubsetOf:other=>relation(other,'subset'),
          IsProperSubsetOf:other=>relation(other,'subset',true),
          IsSupersetOf:other=>relation(other,'superset'),
          IsProperSupersetOf:other=>relation(other,'superset',true),
          Overlaps:other=>relation(other,'overlap'),
          SetEquals:other=>relation(other,'equal'),
          UnionWith(other) {
            if (other === value) return;
            for (const item of iterate(other,tick)) prototype.add.call(value,item);
          },
          SymmetricExceptWith(other) {
            if (other === value) return prototype.clear.call(value);
            const distinct = value instanceof KeyedSet ? prototype.empty.call(value) : new Set();
            for (const item of iterate(other,tick)) distinct.add(item);
            for (const item of iterate(distinct,tick))
              if (!prototype.delete.call(value,item)) prototype.add.call(value,item);
          },
          ExceptWith(other) {
            if (other === value) return prototype.clear.call(value);
            for (const item of iterate(other, tick)) prototype.delete.call(value, item);
          },
          IntersectWith(other) {
            if (other === value) return;
            const retained = new Set();
            for (const item of iterate(other,tick)) if (has(item)) retained.add(original(item));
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
      const missing = () => defaultValue(args[1]);
      function tryAdd(k,item) {
        if (k == null) fail('ArgumentNullException','Null dictionary key');
        if (prototype.has.call(value,k)) return false;
        prototype.set.call(value,k,item);
        return true;
      }
      if (key === 'GetValueOrDefault') return {result:args[1],get:()=>(k,fallback)=>
        prototype.has.call(value,k) ? prototype.get.call(value,k) :
          fallback === undefined ? missing() : copyValue(fallback,args[1])};
      return method({
        Add(k, item) {
          if (!tryAdd(k,item)) fail('ArgumentException','Duplicate dictionary key');
        },
        TryAdd:tryAdd,
        ContainsKey: k => prototype.has.call(value, k),
        ContainsValue(item) {
          const {equals} = equality(null,runtime);
          for (const pair of iterate(value,tick)) if (equals(pair.Value,item)) return true;
          return false;
        },
        Remove(k,output) {
          if (arguments.length === 1) return prototype.delete.call(value,k);
          checkOutput(output);
          const exists = prototype.has.call(value,k);
          const previous = exists ? prototype.get.call(value,k) : missing();
          if (exists) prototype.delete.call(value,k);
          output.set(previous);
          return exists;
        },
        TryGetValue(k, output) {
          checkOutput(output);
          const exists = prototype.has.call(value, k);
          output.set(exists ? prototype.get.call(value, k) : missing());
          return exists;
        }
      }, key);
    }
    if (!lists.has(value) && !views.has(value)) return queues.member(value, key, context);
    if (key === 'Count' && !context.call) return read(value.length);
    if (legacyLists.has(value) && ['Capacity','EnsureCapacity','TrimExcess'].includes(key)) return;
    const state = lists.get(value);
    if (key === 'Capacity' && state && !views.has(value)) return {
      type:'int', property:true,
      get:() => state.capacity,
      set:size => { state.capacity = checkCapacity(size, value.length); }
    };
    const element = value[Symbol.for('csharp.elementType')] ??
      typeArguments(isType?.hostTypes?.get(value)?.[0] ?? context.receiverType ?? '')[0];
    const copy = item => copyValue(item, element);
    if (context.index) {
      integer(key, value.length - 1);
      return {
        type: element,
        get: () => copy(value[key]),
        set: views.has(value) ? undefined : item => { value[key] = copyValue(item); state.version++; }
      };
    }
    function verify(version) {
      if (state.version !== version) fail('InvalidOperationException', 'List changed during enumeration');
    }
    if (key === 'GetEnumerator' && state) return read(() => {
      const version = state.version;
      let index = 0, current = defaultValue(element);
      return Object.freeze({
        get Current() { return copy(current); },
        MoveNext() {
          tick();
          verify(version);
          if (index < value.length) {
            current = copy(value[index++]);
            return true;
          }
          current = defaultValue(element);
          return false;
        },
        Dispose() {}
      });
    });
    function callback(fn) {
      if (fn == null) fail('ArgumentNullException', 'Missing callback');
      if (typeof fn !== 'function') throw new TypeError('Expected callback');
      return runtime.typedLambda?.(fn, element) ?? fn;
    }
    function find(predicate, reverse = false, ...bounds) {
      const {start, count} = searchRange(value.length, reverse, ...bounds);
      const test = callback(predicate);
      for (let n = 0; n < count; n++) {
        tick();
        const index = reverse ? start - n : start + n;
        if (test(copy(value[index]))) return index;
      }
      return -1;
    }
    function findIndex(reverse, args) {
      if (args.length < 1 || args.length > 3) throw new TypeError('Invalid search arguments');
      const predicate = args.pop();
      return find(predicate, reverse, ...args);
    }
    function match(predicate, reverse) {
      const index = find(predicate, reverse);
      return index === -1 ? defaultValue(element) : copy(value[index]);
    }
    function position(reverse, item, start, count) {
      const canonical = makeKeySelector(tick, structKey);
      const expected = canonical(item);
      return find(v => canonical(v, false) === expected || (Number.isNaN(v) && Number.isNaN(expected)),
        reverse, start, count);
    }
    const indexOf = (item, start, count) => position(false, item, start, count);
    function typedList(capacity) {
      const result = list([], legacyLists.has(value), identity, capacity);
      if (element) {
        Object.defineProperty(result, Symbol.for('csharp.elementType'), {value: element});
        runtime.tag?.(result, 'List<' + element + '>', 'List');
      }
      return result;
    }
    function getRange(index, count) {
      const end = range(value.length, index, count);
      const result = typedList(count);
      for (let i = index; i < end; i++) {
        tick();
        result.push(copy(value[i]));
      }
      return result;
    }
    function insertRange(index, source) {
      if (!Number.isSafeInteger(index) || index < 0 || index > value.length)
        fail('ArgumentOutOfRangeException', 'Invalid insertion index');
      if (source == null) fail('ArgumentNullException', 'Missing collection');
      // Take a snapshot before modifying the list, including for self-insertion.
      // Avoid spreading large collections onto the JavaScript argument stack.
      const items = Array.from(iterate(source, tick), item => copyValue(item));
      if (!items.length) return;
      const tail = [];
      for (let i = index; i < value.length; i++) {
        tick();
        tail.push(value[i]);
      }
      grow(state, value.length + items.length);
      state.version++;
      value.length = index;
      for (const item of items) value.push(item);
      for (const item of tail) value.push(item);
    }
    function comparison(comparer) {
      let fn;
      if (comparer == null) fn = compare;
      else if (stringComparerKey(comparer)) fn = comparer.Compare;
      else if (typeof comparer === 'function')
        fn = runtime.typedLambda?.(comparer, element, element) ?? comparer;
      else if (runtime.scriptType?.(comparer) && isType(comparer, 'IComparer'))
        fn = runtime.member(comparer, 'Compare', {call: true}).get();
      else throw new TypeError('Unsupported list comparer');
      return (left, right) => {
        tick();
        const order = fn(copy(left), copy(right));
        if (!Number.isFinite(order)) throw new TypeError('Expected numeric comparison');
        return order;
      };
    }
    if (views.has(value)) {
      return method({
        Contains: contains(value, item => indexOf(item) >= 0),
        IndexOf: indexOf,
        CopyTo: (target, index) => copyTo(value, target, index)
      }, key);
    }
    return method({
      EnsureCapacity: size => grow(state, checkCapacity(size)),
      TrimExcess() {
        if (value.length < Math.floor(state.capacity * 0.9)) state.capacity = value.length;
      },
      Add(item) {
        const index = value.push(copyValue(item)) - 1;
        grow(state, value.length);
        state.version++;
        if (legacyLists.has(value)) return index;
      },
      AddRange: source => insertRange(value.length, source),
      InsertRange: insertRange,
      GetRange: getRange,
      Slice: getRange,
      BinarySearch(...args) {
        if (![1, 2, 4].includes(args.length)) throw new TypeError('Invalid binary search arguments');
        const [index, count, item, comparer] = args.length === 4 ? args : [0, value.length, ...args];
        let low = index, high = range(value.length, index, count) - 1;
        const order = comparison(comparer);
        while (low <= high) {
          const middle = Math.floor((low + high) / 2);
          const direction = order(value[middle], item);
          if (!direction) return middle;
          if (direction < 0) low = middle + 1;
          else high = middle - 1;
        }
        return ~low;
      },
      Clear() { value.length = 0; state.version++; },
      CopyTo(...args) {
        if (args.length === 4) {
          const [index, target, offset, count] = args;
          return copyTo(getRange(index, count), target, offset);
        }
        return copyTo(value, args[0], args[1] ?? 0);
      },
      ConvertAll(converter) {
        const convert = callback(converter);
        return list(iterate(value, tick), false, item => copyValue(convert(copy(item))));
      },
      AsReadOnly() {
        const view = new Proxy(value, {set: () => false, deleteProperty: () => false});
        views.add(view);
        lists.set(view, state);
        return view;
      },
      Contains: contains(value, item => indexOf(item) >= 0),
      Exists: predicate => find(predicate) >= 0,
      TrueForAll(predicate) {
        const test = callback(predicate);
        for (const item of iterate(value, tick)) if (!test(copy(item))) return false;
        return true;
      },
      IndexOf: indexOf,
      LastIndexOf: (item, start, count) => position(true, item, start, count),
      FindIndex: (...args) => findIndex(false, args),
      FindLastIndex: (...args) => findIndex(true, args),
      Find: predicate => match(predicate, false),
      FindLast: predicate => match(predicate, true),
      FindAll(predicate) {
        const matches = typedList(0), test = callback(predicate);
        for (const item of iterate(value, tick)) if (test(copy(item))) {
          matches.push(copy(item));
          grow(lists.get(matches), matches.length);
        }
        return matches;
      },
      Insert(index, item) {
        value.splice(integer(index, value.length), 0, copyValue(item));
        grow(state, value.length);
        state.version++;
      },
      Remove(item) {
        const index = indexOf(item);
        if (index < 0) return false;
        value.splice(index, 1);
        state.version++;
        return true;
      },
      RemoveAt(index) { value.splice(integer(index, value.length - 1), 1); state.version++; },
      RemoveRange(index, count) {
        range(value.length, index, count);
        if (!count) return;
        for (let i = index; i < value.length; i++) tick();
        value.splice(index, count);
        state.version++;
      },
      RemoveAll(predicate) {
        const kept = [], test = callback(predicate);
        for (const item of iterate(value, tick)) if (!test(copy(item))) kept.push(item);
        const removed = value.length - kept.length;
        if (!removed) return 0;
        state.version++;
        value.length = 0;
        for (const item of kept) value.push(item);
        return removed;
      },
      Reverse(index = 0, count = value.length) {
        const end = range(value.length, index, count);
        state.version++;
        for (let i = index, j = end - 1; i < j; i++, j--) {
          tick();
          [value[i], value[j]] = [value[j], value[i]];
        }
      },
      Sort(...args) {
        if (![0, 1, 3].includes(args.length)) throw new TypeError('Invalid sort arguments');
        const [index, count, comparer] = args.length === 3 ? args : [0, value.length, args[0]];
        const end = range(value.length, index, count);
        const sorted = [];
        for (let i = index; i < end; i++) {
          tick();
          sorted.push(value[i]);
        }
        sorted.sort(comparison(comparer));
        state.version++;
        for (let i = 0; i < sorted.length; i++) value[index + i] = sorted[i];
      },
      ForEach(action) {
        const invoke = callback(action), version = state.version;
        for (const item of iterate(value, tick)) {
          invoke(copy(item));
          verify(version);
        }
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
      KeyValuePair:pairs.factory,
      CollectionExtensions: Object.freeze({
        GetValueOrDefault(dictionary, key, fallback) {
          if (!(dictionary instanceof Map)) throw new TypeError('Expected dictionary');
          return member(dictionary, 'GetValueOrDefault').get()(key, fallback);
        }
      })
    },
    classes: {
      ...linked.classes,
      List(input) {
        if (input === null) fail('ArgumentNullException', 'Missing collection');
        if (typeof input === 'number') return list([], false, copyValue, checkCapacity(input));
        return list(contents(input), false, copyValue);
      },
      Dictionary,
      HashSet,
      KeyValuePair: pairs.construct,
      SortedList: (input, comparer) => Dictionary(input, comparer, true),
      Queue: input => queues.create(input),
      Stack
    },
    defaults: {KeyValuePair:pairs.empty},
    deconstruct:pairs.deconstruct,
    member
  };
}
