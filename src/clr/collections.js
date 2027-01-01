import { deferred, integer, isArray, iterate, method, read, listStates as lists, typedEnumerables } from './sequence.js';
import { makeKeySelector } from '../runtime/keys.js';
import { makeIndex } from '../runtime/range.js';
import { inferOutType, isReference } from '../runtime/references.js';
import { Thrown } from '../runtime/errors.js';
import { stringComparerKey } from './system/strings.js';
import { canonicalToken, typeArguments } from '../runtime/types.js';
import { canonical, delegateSignature, nullableSyntax, scalarType, widening } from '../runtime/generics.js';
import { projectionType } from '../runtime/lambdas.js';
import { aliasBoxes, boxedAt, markBox } from '../runtime/boxing.js';
import { genericMethod, hostCall, withCallContext } from '../runtime/host.js';
import { decimalOp, isDecimal } from '../decimal.js';
import { queueOperations } from './queue.js';
import { withCollectionSignatures } from './collection-signatures.js';
import { priorityQueues } from './priority-queue.js';
import { absent, setRelations, sortedSets } from './sorted-set.js';
import { linkedLists } from './linked-list.js';
import { keyValuePairs, entryBoxes } from './key-value-pair.js';
import { equality } from './linq-equality.js';

const setSize = Object.getOwnPropertyDescriptor(Set.prototype, 'size').get;
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, 'size').get;
const stacks = new WeakMap();
const views = new WeakSet();
const viewSources = new WeakMap();
const listEnumerators = new WeakMap();
const objectMaps = new WeakMap();
const objectSets = new WeakMap();
const readOnlyMaps = new WeakMap();
const dictionaryViews = new WeakMap();
const dictionaryMembers = new WeakMap();
const elementType = Symbol.for('csharp.elementType');
const argumentType = hint => hint?.boxedType ?? hint?.type;
const contextual = fn => withCallContext((...args) => fn({},[],...args),fn);

// A boxed nullable contains its underlying type. Normalize CLR aliases
// without collapsing distinct enums such as A.State and B.State.
function boxType(type) {
  if (!type) return;
  type = nullableSyntax(type);
  if (type.endsWith('?')) type = type.slice(0,-1);
  return type.includes('<') ? canonical(type) : canonicalToken(type);
}
function objectSlot(type) {
  const name = boxType(type);
  return name === 'object' || name === 'dynamic';
}

// Equal JS values in different slots may represent 1, 1L and 1.0.
function storeAt(array,index,item,type) {
  array[index] = item;
  markBox(array,index,type);
}
function copyBoxes(source,target) {
  if (!Array.isArray(source)) return;
  for (let i=0;i<target.length;i++) {
    const type = boxedAt(source,i);
    if (type) markBox(target,i,type);
  }
}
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

function listIndex(index,maximum) {
  if (!Number.isSafeInteger(index) || index < 0 || index > maximum)
    fail('ArgumentOutOfRangeException','Invalid list index');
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
  #comparer;
  #copy;
  #boxes;
  #version = 0;
  #capacity = 0;
  get comparer() { return this.#comparer; }
  get sorted() { return !!this.#compare; }
  get version() { return this.#version; }
  get capacity() { return this.#capacity; }
  ensureCapacity(size, trim = false) {
    checkCapacity(size, trim ? super.size : 0);
    if (trim ? size >= this.#capacity : size <= this.#capacity) return this.#capacity;
    const capacity = size ? dictionaryCapacity(size) : 0;
    if (!trim || capacity < this.#capacity) {
      this.#capacity = capacity;
      this.#version++;
    }
    return this.#capacity;
  }
  constructor(comparer, tick, sorted, lookup, copy) {
    super();
    this.#lookup = lookup;
    this.#copy = copy;
    this.#comparer = comparer ?? (sorted ? Object.freeze({Compare:compare}) : undefined);
    if (sorted) this.#compare = (a,b) => {
      tick();
      return comparer ? comparer.Compare(a,b) : compare(a,b);
    };
  }
  get(key, type) { return this.#copy(super.get(this.#lookup(key, false)), type); }
  box(key) { return this.#boxes?.get(this.#lookup(key, false)); }
  storedBox(key) { return this.#boxes?.get(key); }
  mark(key, type) {
    const canonical = this.#lookup(key, false);
    this.#mark(canonical, super.get(canonical), type);
  }
  #mark(canonical, item, box) {
    if (box && item != null && typeof item !== 'object' && typeof item !== 'function')
      (this.#boxes ??= new Map()).set(canonical,box);
    else this.#boxes?.delete(canonical);
  }
  has(key) { return super.has(this.#lookup(key, false)); }
  set(key, item, box, sourceType) {
    if (key == null) throw new TypeError('Null dictionary key');
    const canonical = this.#lookup(this.#copy(key));
    item = this.#copy(item,sourceType);
    const exists = super.has(canonical);
    const following = this.#compare && !exists ? [] : null;
    if (this.#compare && !exists) {
      for (const pair of super.entries()) {
        if (this.#compare(pair[0], key) > 0) following.push(pair);
      }
    }
    if (!exists) {
      if (super.size === this.#capacity) this.ensureCapacity(Math.max(3, super.size * 2));
      this.#version++;
    }
    this.#mark(canonical,item,box);
    // Keep insertion order sorted so indexed lookup, Keys, Values and foreach
    // all see the same order, including after indexer writes.
    super.set(canonical, item);
    if (!following) return this;
    for (const [k,v] of following) {
      super.delete(k);
      super.set(k, v);
    }
    return this;
  }
  delete(key) {
    const canonical = this.#lookup(key, false);
    if (!super.delete(canonical)) return false;
    this.#boxes?.delete(canonical);
    this.#lookup.delete(key);
    return true;
  }
  clear() { this.#lookup.clear(); this.#boxes?.clear(); super.clear(); }
}

// Model common prime bucket sizes without reserving host memory. Above
// the table use the requested size as the logical capacity.
const bucketSizes = [3,7,11,17,23,29,37,47,59,71,89,107,131,163,197,239,293,353,
  431,521,631,761,919,1103,1327,1597,1931,2333,2801,3371,4049,4861,5839,7013,
  8419,10103,12143,14591,17519,21023,25229,30293,36353,43627,52361,62851,75431,
  90523,108631,130363,156437,187751,225307,270371,324449,389357,467237,560689,
  672827,807403,968897,1162687,1395263,1674319,2009191,2411033,2893249,3471899,
  4166287,4999559,5999471,7199369];
function dictionaryCapacity(size) {
  return bucketSizes.find(n => n >= size) ?? size;
}

class KeyedSet extends Set {
  #lookup;
  #copy;
  #keys;
  #version = 0;
  #capacity = 0;
  #comparer;
  get version() { return this.#version; }
  get capacity() { return this.#capacity; }
  get comparer() { return this.#comparer; }
  ensureCapacity(size, trim = false) {
    checkCapacity(size,trim ? super.size : 0);
    if (trim ? size >= this.#capacity : size <= this.#capacity) return this.#capacity;
    const capacity = size ? dictionaryCapacity(size) : 0;
    if (!trim || capacity < this.#capacity) {
      this.#capacity = capacity;
      if (trim) this.#version++;
    }
    return this.#capacity;
  }
  constructor(keys, copy, comparer) {
    super();
    this.#keys = keys;
    this.#lookup = keys();
    this.#copy = copy;
    this.#comparer = comparer;
  }
  empty() { return new KeyedSet(this.#keys,this.#copy,this.#comparer); }
  add(item) {
    const key = this.#lookup(this.#copy(item));
    if (!super.has(key)) {
      if (super.size === this.#capacity) this.ensureCapacity(Math.max(3,super.size*2));
      this.#version++;
      super.add(key);
    }
    return this;
  }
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
    fail('ArgumentOutOfRangeException', 'Invalid collection capacity');
  return size;
}

function grow(state, minimum) {
  if (state.capacity < minimum)
    state.capacity = Math.max(minimum, Math.min(0x7fffffc7, state.capacity * 2 || 4));
  return state.capacity;
}

function registerList(result,legacy,capacity) {
  lists.set(result, {capacity:capacity ?? result.length, version:0});
  if (legacy) legacyLists.add(result);
  return result;
}

export function list(values, legacy = false, copy = identity, capacity) {
  return registerList(Array.from(values, item => copy(item)),legacy,capacity);
}

export function collections(runtime) {
  const pairs = keyValuePairs(runtime);
  // The core Array module runs before optional collection namespaces. Its
  // members must defer to List<T> overloads for our array-backed containers.
  runtime.isList = value => lists.has(value) || views.has(value);
  runtime.createList = items => list(items);
  runtime.createDictionary = () => Dictionary();
  const { tick, defaultValue = () => null, copyValue = identity, structKey, isType } = runtime;
  function keyType(type) {
    const name = boxType(type);
    if (!name || name.includes('.') || name.includes('<') || widening.has(name) ||
        ['string','bool','object','dynamic','var'].includes(name)) return name;
    // A local declared with an imported enum's short name must compare
    // equal to the same constant written with a fully qualified name.
    const definition = runtime.lookupType?.(name);
    if (definition?.kind !== 'enum') return name;
    return definition.closedName ??
      [definition.namespace,definition.declaringType,definition.name].filter(Boolean).join('.');
  }
  // Contains(T, IEqualityComparer<T>) is an extension when LINQ is loaded.
  const contains = (value, test) => function(item,comparer) {
    if (arguments.length === 1) return test(item);
    if (arguments.length === 2 && runtime.linqContains) return runtime.linqContains(value,item,comparer);
    throw new TypeError('Unsupported Contains overload');
  };
  const queues = queueOperations(runtime);
  const priorities = priorityQueues(runtime, {compare, checkCapacity, grow, contextual, objectSlot, boxType});
  const linked = linkedLists(runtime, copyTo, contains);
  const sorted = sortedSets(runtime, compare, copyTo, contains, listEnumerators);
  // LINQ, immutable collections and the generic namespace can each bind
  // this factory. A comparer retrieved through any binding must be reusable.
  const defaultEquality = runtime.defaultSetEquality ??= Object.freeze({Equals:equality(null,runtime).equals});
  const isComparer = value => value === defaultEquality || stringComparerKey(value) ||
    (runtime.scriptType?.(value) && isType(value, 'IEqualityComparer'));
  function keyIndex(comparer, sorted = false, type) {
    if (comparer === defaultEquality && !sorted) comparer = undefined;
    if (comparer != null && !(sorted ? stringComparerKey(comparer) : isComparer(comparer)))
      throw new TypeError('Unsupported collection comparer');
    const keys = equality(comparer, runtime).keys();
    // Generic Index collections apply the implicit int conversion on both
    // writes and lookups. A boxed int in an object collection stays distinct.
    if ((type !== 'Index' && type !== 'System.Index') || runtime.lookupType?.(type)) return keys;
    const convert = key => typeof key === 'number' ? makeIndex(key) : key;
    const select = (key,insert) => keys(convert(key),insert);
    select.delete = key => keys.delete(convert(key));
    select.clear = keys.clear;
    return select;
  }
  function contents(input) {
    if (typeof input === 'number') {
      integer(input); // Capacity is only a hint for JavaScript containers.
      return [];
    }
    return input == null ? [] : iterate(input, tick);
  }

  function Dictionary(input, comparer, sorted = false, keyType, valueType) {
    if (isComparer(input)) [input, comparer] = [undefined, input];
    const result = new KeyedMap(comparer, tick, sorted, keyIndex(comparer, sorted, keyType), copyValue);
    if (typeof input === 'number') result.ensureCapacity(input);
    for (const pair of contents(input)) {
      if (!Object.hasOwn(pair, 'Key') || !Object.hasOwn(pair, 'Value'))
        throw new TypeError('Expected key-value pairs');
      const key = pair.Key;
      if (key == null) fail('ArgumentNullException','Null dictionary key');
      if (result.has(key)) fail('ArgumentException','Duplicate dictionary key');
      // Direct map copies and IEnumerable<KeyValuePair<...>> carry boxed
      // primitive metadata in different places. Resolve it before insertion.
      const box = input instanceof KeyedMap ? input.storedBox(key) : entryBoxes.get(pair)?.Value;
      result.set(key,pair.Value,box,valueType);
    }
    return result;
  }

  // Resolve boxed keys once per operation. Enumeration projects the original
  // primitives, never the interned tokens.
  function objectKeys(comparer) {
    if (comparer === defaultEquality) comparer = undefined;
    const buckets = new Map(), tokens = new WeakMap();
    if (comparer != null) {
      const lookup = equality(comparer,runtime).mutableKeys();
      return {
        tokens, forget:lookup.drop, clear:lookup.clear,
        resolve(key,hint,insert = false) {
          const entry = lookup(key,insert,{declared:'object',type:argumentType(hint) ?? scalarType(key)});
          if (insert && !tokens.has(entry)) tokens.set(entry,{key:entry.value,type:entry.hint.boxedType});
          return entry;
        }
      };
    }
    const absent = Object.freeze(Object.create(null));
    function resolve(key,hint,insert = false) {
      if (typeof key !== 'number' && typeof key !== 'string' && typeof key !== 'bigint') return key;
      const type = keyType(argumentType(hint));
      if (!type || type === 'object' || type === 'dynamic' || type === 'var' || type === scalarType(key)) return key;
      let bucket = buckets.get(type);
      if (bucket?.has(key)) return bucket.get(key);
      if (!insert) return absent;
      const token = Object.freeze(Object.create(null));
      if (!bucket) buckets.set(type,bucket = new Map());
      bucket.set(key,token);
      tokens.set(token,{key,type});
      return token;
    }
    function forget(token) {
      const item = tokens.get(token);
      if (item) buckets.get(item.type).delete(item.key);
    }
    return {resolve,tokens,forget,clear:()=>buckets.clear()};
  }

  const dictionaryFactory = genericMethod(function(types,...args) {
    // Other CLR modules use the ordinary JS factory without generic arguments.
    if (this !== undefined || !Array.isArray(types) || !Object.isFrozen(types))
      return Dictionary(...arguments);
    if (!objectSlot(types[0])) return Dictionary(args[0],args[1],false,types[0],types[1]);
    const comparer = isComparer(args[0]) ? args.shift() : args[1];
    if (stringComparerKey(comparer)) return Dictionary(args[0],comparer,false,types[0],types[1]);
    const source = args[0];
    const table = Dictionary(typeof source === 'number' ? source : undefined);
    const keys = objectKeys(comparer);
    const {resolve,tokens} = keys;
    function entry(token,item) {
      const key = tokens.get(token);
      const pair = pairs.construct(types,key ? key.key : token,item);
      entryBoxes.set(pair,{Key:key?.type, Value:table.storedBox(token)});
      return pair;
    }
    const result = deferred(function* () {
      const version = table.version;
      for (const [k,v] of Map.prototype.entries.call(table)) {
        tick();
        yield entry(k,v);
        if (table.version !== version) fail('InvalidOperationException','Dictionary changed during enumeration');
      }
    });
    objectMaps.set(result,{table,types,entry,comparer,...keys});
    if (typeof source !== 'number') for (const pair of contents(source)) {
      if (!Object.hasOwn(pair,'Key') || !Object.hasOwn(pair,'Value')) throw new TypeError('Expected key-value pairs');
      const meta = entryBoxes.get(pair);
      const raw = pair.Key;
      if (raw == null) fail('ArgumentNullException','Null dictionary key');
      const key = resolve(raw,{type:meta?.Key},true);
      if (table.has(key)) fail('ArgumentException','Duplicate dictionary key');
      table.set(key,pair.Value,meta?.Value,types[1]);
    }
    return result;
  });

  function index(target,key,hint) {
    const view = readOnlyMaps.get(target);
    if (view?.live) {
      const source = index(view.dictionary,key,hint);
      if (source) return {type:source.type,get:source.get,get boxedType() { return source.boxedType; }};
      return {type:view.types[1],get() {
        if (!Map.prototype.has.call(view.dictionary,key)) fail('KeyNotFoundException','Dictionary key not found');
        return copyValue(Map.prototype.get.call(view.dictionary,key),view.types[1]);
      }};
    }
    const objectMap = objectMaps.get(target);
    if (objectMap) target = objectMap.table;
    if (!(target instanceof KeyedMap)) return;
    if (key == null) fail('ArgumentNullException','Null dictionary key');
    const type = objectMap?.types[1] ?? typeArguments(isType?.hostTypes?.get(target)?.[0] ?? '')[1];
    let resolved = key;
    const resolve = insert => resolved = objectMap ? objectMap.resolve(key,hint,insert) : key;
    const boxed = objectSlot(type);
    return {
      type,
      get boxedType() { return boxed ? target.box(resolved) : undefined; },
      set boxedType(box) { if (boxed) target.mark(resolved,box); },
      get() {
        const k = resolve(false);
        if (!target.has(k)) fail('KeyNotFoundException','Dictionary key not found');
        return target.get(k,type);
      },
      set(item,source,box) { target.set(resolve(true),item,boxed ? box ?? source : undefined,source); }
    };
  }

  function getValueOrDefault(result,hints,dictionary,key,fallback) {
    if (dictionary == null) fail('ArgumentNullException','Missing dictionary');
    if (key == null) fail('ArgumentNullException','Null dictionary key');
    const view = readOnlyMaps.get(dictionary);
    if (view) {
      dictionary = view.dictionary;
      result.type ??= view.types[1];
    }
    const objectMap = objectMaps.get(dictionary);
    if (objectMap) {
      dictionary = objectMap.table;
      key = objectMap.resolve(key,hints[1]);
      result.type ??= objectMap.types[1];
    }
    if (!(dictionary instanceof Map)) throw new TypeError('Expected dictionary');
    const managed = dictionary instanceof KeyedMap;
    const prototype = managed ? KeyedMap.prototype : Map.prototype;
    const exists = prototype.has.call(dictionary,key);
    result.type ??= result.types?.[1] ?? typeArguments(isType?.hostTypes?.get(dictionary)?.[0] ?? hints[0]?.type ?? '')[1];
    if (managed && objectSlot(result.type))
      result.boxedType = exists ? dictionary.box(key) : argumentType(hints[2]);
    if (exists) return prototype.get.call(dictionary,key,result.type);
    return fallback === undefined ? defaultValue(result.type) : copyValue(fallback,result.type);
  }

  function dictionaryOperation(operation) {
    return contextual((result,hints,dictionary,...args) => {
      if (dictionary == null) fail('ArgumentNullException','Missing dictionary');
      if (args.length !== 2) throw new TypeError('Expected a key and a value or out argument');
      if (readOnlyMaps.has(dictionary)) fail('NotSupportedException','Dictionary is read-only');
      if (!(dictionary instanceof Map) && !objectMaps.has(dictionary)) throw new TypeError('Expected dictionary');
      const receiverType = result.types?.length === 2 ? 'Dictionary<' + result.types.join(',') + '>' :
        isType?.hostTypes?.get(dictionary)?.[0] ?? hints[0]?.type;
      const fn = member(dictionary,operation,{call:true,receiverType}).get();
      // Reuse the instance operation, including its out reference checks,
      // custom comparer and per-argument boxed types.
      Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints.slice(1)});
      result.type = 'bool';
      return hostCall(fn,args,undefined,result);
    });
  }

  function dictionaryEntry(source,types,key,value) {
    const pair = pairs.construct([types[0] ?? 'object',types[1] ?? 'object'],key,value);
    if (source instanceof KeyedMap) {
      const box = source.storedBox(key);
      if (box) entryBoxes.set(pair,{Value:box});
    }
    return pair;
  }

  function asReadOnly(source,types) {
    if (source == null) fail('ArgumentNullException','Missing collection');
    if (lists.has(source) && !views.has(source)) return member(source,'AsReadOnly',{call:true}).get()();
    if (!(source instanceof Map) && !objectMaps.has(source)) throw new TypeError('Expected list or dictionary');
    const result = deferred(function* () {
      for (const pair of iterate(source,tick)) {
        if (objectMaps.has(source)) yield pair;
        else yield dictionaryEntry(source,types,pair.Key,pair.Value);
      }
    });
    readOnlyMaps.set(result,{dictionary:source,types,live:true});
    if (types.length === 2) {
      const args = '<' + types.join(',') + '>';
      runtime.tag?.(result,'ReadOnlyDictionary'+args,'IReadOnlyDictionary'+args,'ReadOnlyDictionary');
    }
    return result;
  }

  function HashSet(input, comparer, type) {
    if (isComparer(input)) [input, comparer] = [undefined, input];
    if (comparer === defaultEquality) comparer = undefined;
    const result = new KeyedSet(()=>keyIndex(comparer,false,type), copyValue, comparer);
    if (typeof input === 'number') result.ensureCapacity(input);
    for (const item of contents(input)) result.add(item);
    return result;
  }

  function objectSetFactory(input, comparer) {
    if (isComparer(input)) [input,comparer] = [undefined,input];
    if (comparer === defaultEquality) comparer = undefined;
    const strings = stringComparerKey(comparer);
    const table = HashSet(undefined,strings ? comparer : undefined);
    if (typeof input === 'number') { table.ensureCapacity(input); input = undefined; }
    const keys = objectKeys(strings ? undefined : comparer);
    const types = new Map();
    const resolve = (item,hint,insert) => strings ? item : keys.resolve(item,hint,insert);
    const unpack = token => keys.tokens.has(token) ? keys.tokens.get(token).key : token;
    const typeOf = token => keys.tokens.get(token)?.type ?? types.get(token) ?? scalarType(token);
    function add(item,hint) {
      const token = resolve(item,hint,true);
      if (table.has(token)) return false;
      table.add(token);
      if (strings && argumentType(hint)) types.set(table.canonical(token),argumentType(hint));
      return true;
    }
    function remove(item) {
      const token = table.canonical(item);
      if (!table.delete(token)) return false;
      keys.forget(token);
      types.delete(token);
      return true;
    }
    function clear() {
      keys.clear();
      types.clear();
      table.clear();
    }
    function* entries(box,initial) {
      for (const token of Set.prototype.values.call(table)) {
        tick();
        if (initial !== table.version) fail('InvalidOperationException','Set changed during enumeration');
        if (box) box.type = typeOf(token);
        yield unpack(token);
      }
      if (initial !== table.version) fail('InvalidOperationException','Set changed during enumeration');
    }
    const sequence = box => deferred(() => entries(box,table.version));
    const result = sequence();
    typedEnumerables.set(result,sequence);
    function iterator() {
      const box = {};
      const current = sequence(box).GetEnumerator();
      listEnumerators.set(current,{type:'object',get boxedType() { return box.type; }});
      return current;
    }
    function* incoming(other,box) {
      const source = typedEnumerables.get(other)?.(box) ?? other;
      let i = 0;
      for (const item of iterate(source,tick)) {
        if (Array.isArray(other)) box.type = boxedAt(other,i++);
        yield item;
      }
    }
    function union(other) {
      const box = {};
      for (const item of incoming(other,box)) add(item,box);
    }
    function* tokens(other) {
      const box = {};
      for (const item of incoming(other,box)) yield resolve(item,box,false);
    }
    if (input != null) union(input);
    objectSets.set(result,{table,add,remove,clear,resolve,unpack,typeOf,iterator,tokens,union,comparer});
    return result;
  }

  const hashSetFactory = genericMethod(function(types,...args) {
    if (this !== undefined || !Array.isArray(types) || !Object.isFrozen(types))
      return HashSet(...arguments);
    return objectSlot(types[0]) ? objectSetFactory(...args) : HashSet(args[0],args[1],types[0]);
  });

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
    let offset = 0;
    for (const value of items) {
      if (!Object.hasOwn(target, index)) throw new RangeError('Missing array element');
      if (!Array.isArray(target) && typeof value !== 'number' && typeof value !== 'bigint')
        throw new TypeError('Expected numeric value');
      storeAt(target,index++,copyValue(value,element),boxedAt(source,offset++));
      if (!--count) break;
    }
  }

  // Keep the two collection objects stable and enumerate the current table
  // on demand. A view must not retain removed entries or expose key tokens.
  function dictionaryView(receiver,table,objectMap,types,property) {
    let cache = dictionaryViews.get(receiver);
    if (!cache) dictionaryViews.set(receiver,cache = {});
    if (cache[property]) return cache[property];
    const keys = property === 'Keys';
    const element = types[keys ? 0 : 1];
    const boxed = objectSlot(element);
    const size = ()=>mapSize.call(table);
    function* entries(box,initial) {
      if (initial !== table.version) fail('InvalidOperationException','Dictionary changed during enumeration');
      for (const pair of iterate(table,tick)) {
        const meta = keys && objectMap?.tokens.get(pair.Key);
        const item = keys ? (meta ? meta.key : pair.Key) : pair.Value;
        if (box) box.type = boxed ? (keys ? meta?.type : table.storedBox(pair.Key)) ?? scalarType(item) : element;
        yield copyValue(item,element);
        if (initial !== table.version) fail('InvalidOperationException','Dictionary changed during enumeration');
      }
    }
    const sequence = box => deferred(()=>entries(box,table.version));
    const view = sequence();
    typedEnumerables.set(view,sequence);
    const reject = ()=>fail('NotSupportedException','Dictionary collection is read-only');
    const methods = {
      Add:reject,Remove:reject,Clear:reject,
      Contains:contextual((result,hints,...args)=>{
        if (args.length === 2 && runtime.linqContains) return runtime.linqContains(view,...args);
        if (args.length !== 1) throw new TypeError('Unsupported Contains overload');
        const test = member(receiver,keys ? 'ContainsKey' : 'ContainsValue',
          {call:true,receiverType:'Dictionary<' + types.join(',') + '>'}).get();
        Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints});
        return hostCall(test,args,undefined,result);
      }),
      CopyTo(target,index) {
        if (target == null) fail('ArgumentNullException','Missing target array');
        if (!isArray(target)) throw new TypeError('Expected target array');
        range(target.length,index,size());
        const box = {};
        for (const item of entries(box,table.version)) storeAt(target,index++,item,box.type);
      },
      GetEnumerator() {
        const box = {};
        const iterator = sequence(box).GetEnumerator();
        listEnumerators.set(iterator,{type:element,get boxedType() { return box.type; }});
        return iterator;
      }
    };
    dictionaryMembers.set(view,{size,methods});
    const type = element && 'IEnumerable<' + element + '>';
    if (type) runtime.tag?.(view,keys ? 'KeyCollection<' + element + '>' : 'ValueCollection<' + element + '>',
      'ICollection<' + element + '>','IReadOnlyCollection<' + element + '>',type);
    return cache[property] = {...read(view),type};
  }

  const listBindings = new WeakMap();
  const boxedMethods = new WeakMap();
  function member(value, key, context = {}) {
    const collection = dictionaryMembers.get(value);
    if (collection) {
      if (key === 'Count' && !context.call) return read(collection.size());
      if (key === 'IsReadOnly') return read(true);
      return method(collection.methods,key);
    }
    const view = readOnlyMaps.get(value);
    if (view?.live) {
      if (['Count','Keys','Values','ContainsKey','TryGetValue','GetValueOrDefault'].includes(key))
        return member(view.dictionary,key,{...context,receiverType:'Dictionary<' + view.types.join(',') + '>'});
      return;
    }
    const cached = boxedMethods.get(value);
    if (cached && typeof key === 'string' && Object.hasOwn(cached,key)) return read(cached[key]);
    const state = lists.get(value);
    if (state || views.has(value)) return listMember(value,key,context,state);
    if (key === 'Current' && listEnumerators.has(value)) {
      const current = listEnumerators.get(value);
      return {type:current.type,boxedType:current.boxedType,get:()=>value.Current};
    }
    const link = linked.member(value, key, context);
    if (link) return link;
    const pair = pairs.member(value,key,context);
    if (pair) {
      if (key === 'Key' || key === 'Value') pair.boxedType = entryBoxes.get(value)?.[key];
      return pair;
    }
    if (stacks.has(value)) {
      const values = stacks.get(value);
      if (key === 'Count' && !context.call) return read(values.length);
      function top(remove) {
        if (!values.length) fail('InvalidOperationException','Stack is empty');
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
    const objectMap = objectMaps.get(value);
    const objectSet = objectSets.get(value);
    const receiver = value;
    if (objectMap) value = objectMap.table;
    if (objectSet) value = objectSet.table;
    if (value instanceof Map || value instanceof Set) {
      // The facade's element types and comparer never change. Cache only
      // its bound operations, leaving Count, Keys and Values live.
      function operations(table) {
        if (objectMap || objectSet) boxedMethods.set(receiver,table);
        return method(table,key);
      }
      const prototype = value instanceof KeyedMap ? KeyedMap.prototype :
        value instanceof KeyedSet ? KeyedSet.prototype :
        value instanceof Set ? Set.prototype : Map.prototype;
      if (key === 'Count' && !context.call)
        return read((value instanceof Set ? setSize : mapSize).call(value));
      if (key === 'Clear') return read(objectSet?.clear ?? (() => { objectMap?.clear(); prototype.clear.call(value); }));
      const args = objectMap?.types ?? typeArguments(context.receiverType ?? isType?.hostTypes?.get(value)?.[0] ?? '');
      function checkOutput(output) {
        if (!isReference(output) || output.modifier !== 'out') throw new TypeError('Expected out argument');
      }
      if (value instanceof Set) {
        const has = item=>prototype.has.call(value,item);
        const original = item=>value instanceof KeyedSet ? prototype.canonical.call(value,item) : item;
        const size = ()=>setSize.call(value);
        const incoming = other => objectSet ? objectSet.tokens(other) : iterate(other,tick);
        const remove = item => objectSet ? objectSet.remove(item) : prototype.delete.call(value,item);
        if (objectSet && key === 'GetEnumerator') return read(objectSet.iterator);
        if (value instanceof KeyedSet) {
          if (key === 'Comparer') return read(objectSet?.comparer ?? value.comparer ?? defaultEquality);
          if (key === 'Capacity') return read(value.capacity);
          if (key === 'EnsureCapacity') return read(size => value.ensureCapacity(size));
          if (key === 'TrimExcess') return read((size = value.size) => { value.ensureCapacity(size,true); });
          if (key === 'GetEnumerator') return read(() => {
            const version = value.version;
            const iterator = Set.prototype.values.call(value);
            let current = defaultValue(args[0]);
            const result = Object.freeze({
              get Current() { return copyValue(current,args[0]); },
              MoveNext() {
                tick();
                if (value.version !== version) fail('InvalidOperationException','Set changed during enumeration');
                const next = iterator.next();
                current = next.done ? defaultValue(args[0]) : next.value;
                return !next.done;
              },
              Dispose() {}
            });
            listEnumerators.set(result,{type:args[0]});
            return result;
          });
        }
        return operations({
          Add:objectSet ? contextual((_,hints,item) => objectSet.add(item,hints[0])) : item => {
            if (prototype.has.call(value, item)) return false;
            prototype.add.call(value, item);
            return true;
          },
          Contains:objectSet ? contextual((_,hints,item,...args) => {
            if (args.length === 1 && runtime.linqContains) return runtime.linqContains(receiver,item,args[0]);
            if (args.length) throw new TypeError('Unsupported Contains overload');
            return has(objectSet.resolve(item,hints[0]));
          }) : contains(value,has),
          TryGetValue:contextual((_,hints,item,output) => {
            checkOutput(output);
            inferOutType(output,objectSet ? 'object' : args[0]);
            if (objectSet) item = objectSet.resolve(item,hints[0]);
            const found = has(item);
            if (objectSet) {
              const token = found ? original(item) : null;
              const box = found ? objectSet.typeOf(token) : undefined;
              output.set(found ? objectSet.unpack(token) : null,'object',box);
              output.boxedType = box;
            } else output.set(found ? copyValue(original(item),args[0]) : defaultValue(args[0]));
            return found;
          }),
          CopyTo(target,index=0,count=size()) {
            if (!objectSet) return copyTo(value,target,index,count,args[0]);
            if (!isArray(target)) throw new TypeError('Expected target array');
            integer(count,size());
            integer(index,target.length-count);
            if (!count) return;
            for (const token of iterate(value,tick)) {
              if (!Object.hasOwn(target,index)) throw new RangeError('Missing array element');
              if (!Array.isArray(target)) throw new TypeError('Expected object array');
              storeAt(target,index++,objectSet.unpack(token),objectSet.typeOf(token));
              if (!--count) break;
            }
          },
          Remove:objectSet ? contextual((_,hints,item) => remove(objectSet.resolve(item,hints[0]))) : remove,
          RemoveWhere(predicate) {
            if (predicate == null) fail('ArgumentNullException','Missing predicate');
            if (typeof predicate !== 'function') throw new TypeError('Expected predicate');
            let removed = 0;
            const test = runtime.typedLambda?.(predicate,args[0]) ?? predicate;
            for (const item of iterate(value,tick)) {
              const check = objectSet ? runtime.typedLambda?.(predicate,objectSet.typeOf(item)) ?? predicate : test;
              if (check(objectSet ? objectSet.unpack(item) : copyValue(item,args[0])) && remove(item)) removed++;
            }
            return removed;
          },
          ...setRelations(size,incoming,item=>has(item) ? original(item) : absent),
          UnionWith(other) {
            if (other === receiver) return;
            if (objectSet) return objectSet.union(other);
            for (const item of iterate(other,tick)) prototype.add.call(value,item);
          },
          SymmetricExceptWith(other) {
            if (other === receiver) return objectSet ? objectSet.clear() : prototype.clear.call(value);
            if (objectSet) {
              const distinct = objectSetFactory(other,objectSet.comparer);
              const box = {};
              for (const item of iterate(typedEnumerables.get(distinct)(box),tick))
                if (!remove(objectSet.resolve(item,box))) objectSet.add(item,box);
              return;
            }
            const distinct = value instanceof KeyedSet ? prototype.empty.call(value) : new Set();
            for (const item of iterate(other,tick)) distinct.add(item);
            for (const item of iterate(distinct,tick))
              if (!prototype.delete.call(value,item)) prototype.add.call(value,item);
          },
          ExceptWith(other) {
            if (other === receiver) return objectSet ? objectSet.clear() : prototype.clear.call(value);
            for (const item of incoming(other)) remove(item);
          },
          IntersectWith(other) {
            if (other === receiver) return;
            const retained = new Set();
            for (const item of incoming(other)) if (has(item)) retained.add(original(item));
            for (const item of iterate(value, tick))
              if (!retained.has(item)) remove(item);
          }
        });
      }
      const managed = value instanceof KeyedMap;
      if (key === 'AsReadOnly') return read(() => asReadOnly(receiver,args));
      const boxed = managed && objectSlot(args[1]);
      if (managed) {
        if (key === 'Comparer') return read(objectMap?.comparer ?? value.comparer ?? defaultEquality);
        if (key === 'Capacity') return read(value.capacity);
        if (key === 'EnsureCapacity') return read(size => value.ensureCapacity(size));
        if (key === 'TrimExcess') return read((size = value.size) => { value.ensureCapacity(size,true); });
        if (key === 'GetEnumerator') return read(() => {
          const version = value.version;
          const iterator = Map.prototype.entries.call(value);
          let current = null;
          return Object.freeze({
            get Current() { return current; },
            MoveNext() {
              tick();
              if (value.version !== version) fail('InvalidOperationException','Dictionary changed during enumeration');
              const next = iterator.next();
              if (next.done) { current = null; return false; }
              const [k,v] = next.value;
              current = objectMap ? objectMap.entry(k,v) : dictionaryEntry(value,args,k,v);
              return true;
            },
            Dispose() {}
          });
        });
      }
      if (key === 'Keys' || key === 'Values') {
        if (managed && !value.sorted) return dictionaryView(receiver,value,objectMap,args,key);
        const view = [];
        for (const pair of iterate(value, tick)) {
          const meta = key === 'Keys' && objectMap?.tokens.get(pair.Key);
          view.push(key === 'Keys' ? copyValue(meta ? meta.key : pair.Key,args[0]) : copyValue(pair.Value,args[1]));
          if (meta) markBox(view,view.length-1,meta.type);
          if (boxed && key === 'Values') markBox(view,view.length-1,value.storedBox(pair.Key));
        }
        if (args.length === 2) Object.defineProperty(view,elementType,{value:args[key === 'Keys' ? 0 : 1]});
        views.add(view);
        return read(Object.freeze(view));
      }
      const missing = () => defaultValue(args[1]);
      function resolve(k,hints,insert = false) {
        if (k == null) fail('ArgumentNullException','Null dictionary key');
        return objectMap ? objectMap.resolve(k,hints[0],insert) : k;
      }
      function tryAdd(k,item,hint) {
        if (prototype.has.call(value,k)) return false;
        prototype.set.call(value,k,item,boxed ? argumentType(hint) : undefined,hint?.type);
        return true;
      }
      function retrieve(output,k,remove) {
        checkOutput(output);
        const exists = prototype.has.call(value,k);
        const item = exists ? prototype.get.call(value,k,args[1]) : missing();
        const box = boxed && exists ? value.box(k) : undefined;
        if (exists && remove) {
          prototype.delete.call(value,k);
          objectMap?.forget(k);
        }
        inferOutType(output,args[1]);
        output.set(item,args[1],box);
        if (boxed) output.boxedType = box;
        return exists;
      }
      if (key === 'GetValueOrDefault') return {result:args[1],get:()=>contextual((result,hints,k,fallback)=>{
        result.type = args[1];
        return getValueOrDefault(result,[undefined,...hints],receiver,k,fallback);
      })};
      return operations({
        Add:contextual((_,hints,k,item) => {
          if (!tryAdd(resolve(k,hints,true),item,hints[1])) fail('ArgumentException','Duplicate dictionary key');
        }),
        TryAdd:contextual((_,hints,k,item) => tryAdd(resolve(k,hints,true),item,hints[1])),
        ContainsKey:contextual((_,hints,k) => prototype.has.call(value,resolve(k,hints))),
        ContainsValue:contextual((_,hints,item) => {
          const {equals} = equality(null,runtime);
          const type = boxed && keyType(argumentType(hints[0]) ?? scalarType(item));
          for (const pair of iterate(value,tick)) {
            if (type && pair.Value != null && typeof pair.Value !== 'object' &&
                !['object','dynamic'].includes(type) &&
                keyType(value.storedBox(pair.Key) ?? scalarType(pair.Value)) !== type) continue;
            if (equals(pair.Value,item)) return true;
          }
          return false;
        }),
        Remove:contextual((_,hints,k,...rest) => {
          const token = resolve(k,hints);
          if (rest.length) return retrieve(rest[0],token,true);
          const removed = prototype.delete.call(value,token);
          if (removed) objectMap?.forget(token);
          return removed;
        }),
        TryGetValue:contextual((_,hints,k,output) => retrieve(output,resolve(k,hints),false))
      });
    }
    return sorted.member(value,key,context) ?? priorities.member(value, key, context) ?? queues.member(value, key, context);
  }

  function listMember(value, key, context, state) {
    if (key === 'Count' && !context.call) return read(value.length);
    if (legacyLists.has(value) && ['Capacity','EnsureCapacity','TrimExcess'].includes(key)) return;
    if (key === 'Capacity' && state && !views.has(value)) return {
      type:'int', property:true,
      get:() => state.capacity,
      set:size => { state.capacity = checkCapacity(size, value.length); }
    };
    // Keep bindings local to this runtime. A list can be seen through more
    // than one declared type, so replace the binding if its type changes.
    const tagged = value[elementType];
    const receiver = tagged == null
      ? isType?.hostTypes?.get(viewSources.get(value) ?? value)?.[0] ?? context.receiverType ?? '' : undefined;
    let binding = listBindings.get(value);
    if (!binding || binding.tagged !== tagged || binding.receiver !== receiver) {
      const element = tagged ?? typeArguments(receiver)[0];
      const boxed = objectSlot(element) || legacyLists.has(value);
      binding = {tagged, receiver, element, boxed, add:null, methods:null};
      listBindings.set(value, binding);
    }
    const {element, boxed} = binding;
    if (context.index) {
      listIndex(key, value.length - 1);
      return {
        type:element, boxedType:boxed ? boxedAt(value,key) : undefined,
        get:() => copyValue(value[key], element),
        set:views.has(value) ? undefined : (item,type) => {
          value[key] = copyValue(item);
          if (boxed) markBox(value,key,type);
          state.version++;
        }
      };
    }
    // Collection initializers often only need Add. Keep that case compact
    // even for scripts retaining many small lists.
    if (key === 'Add' && !views.has(value)) {
      binding.add ??= listAdd(value, state, boxed);
      return read(binding.add);
    }
    binding.methods ??= listMethods(value, state, element, boxed);
    return method(binding.methods, key);
  }

  function listAdd(value, state, boxed) {
    function add(item, type) {
      const index = value.push(copyValue(item)) - 1;
      if (boxed) markBox(value,index,type);
      grow(state, value.length);
      state.version++;
      if (legacyLists.has(value)) return index;
    }
    const invoke = (...args) => add(args[0]);
    return boxed ? withCallContext(invoke, (_,hints,item) => add(item,argumentType(hints[0]))) : invoke;
  }

  // Deferred sequences publish the current boxed type only until the next
  // MoveNext. Capture it together with the value during a single enumeration.
  function listSnapshot(source, preserveBoxes) {
    const box = {}, items = [];
    const typed = preserveBoxes && typedEnumerables.get(source);
    for (const item of iterate(typed ? typed(box) : source,tick)) {
      items.push(copyValue(item));
      if (typed && box.type) markBox(items,items.length-1,box.type);
    }
    if (preserveBoxes && !typed) copyBoxes(source,items);
    return items;
  }

  function listMethods(value, state, element, boxed) {
    const typeAt = index => boxed ? boxedAt(value,index) : undefined;
    const store = (index,item,type) => {
      if (boxed) storeAt(value,index,item,type);
      else value[index] = item;
    };
    const copy = item => copyValue(item, element);
    function verify(version) {
      if (state.version !== version) fail('InvalidOperationException', 'List changed during enumeration');
    }
    function GetEnumerator() {
      const version = state.version;
      let index = 0, current = defaultValue(element);
      const hint = {type:element};
      const iterator = Object.freeze({
        get Current() { return copy(current); },
        MoveNext() {
          tick();
          verify(version);
          if (index < value.length) {
            hint.boxedType = typeAt(index);
            current = copy(value[index++]);
            return true;
          }
          hint.boxedType = undefined;
          current = defaultValue(element);
          return false;
        },
        Dispose() {}
      });
      listEnumerators.set(iterator,hint);
      return iterator;
    }
    function callback(fn,output) {
      if (fn == null) fail('ArgumentNullException', 'Missing callback');
      if (typeof fn !== 'function') throw new TypeError('Expected callback');
      if ((boxed || output) && runtime.typedLambda) {
        // The declared parameter selects overloads. Its per-element box only
        // affects runtime type checks and the metadata of projected values.
        const box = {};
        const invoke = runtime.typedLambda(fn,{declared:element,box,output});
        return (item,index) => {
          box.type = typeAt(index);
          return invoke(item);
        };
      }
      const invoke = runtime.typedLambda?.(fn, element) ?? fn;
      return item => invoke(item);
    }
    function find(predicate, reverse = false, ...bounds) {
      const {start, count} = searchRange(value.length, reverse, ...bounds);
      const test = callback(predicate);
      for (let n = 0; n < count; n++) {
        tick();
        const index = reverse ? start - n : start + n;
        if (test(copy(value[index]),index)) return index;
      }
      return -1;
    }
    function findIndex(reverse, args) {
      if (args.length < 1 || args.length > 3) throw new TypeError('Invalid search arguments');
      const predicate = args.pop();
      return find(predicate, reverse, ...args);
    }
    function match(predicate, reverse, result) {
      const index = find(predicate, reverse);
      if (result) {
        result.type = element;
        result.boxedType = index < 0 ? undefined : typeAt(index);
      }
      return index === -1 ? defaultValue(element) : copy(value[index]);
    }
    function position(reverse, item, start, count, requested) {
      const canonical = makeKeySelector(tick, structKey);
      const expected = canonical(item);
      const type = keyType(requested ?? scalarType(item));
      const bounds = searchRange(value.length,reverse,start,count);
      for (let n=0;n<bounds.count;n++) {
        tick();
        const index = reverse ? bounds.start-n : bounds.start+n;
        const v = value[index];
        if (boxed && type && v != null && typeof v !== 'object') {
          const actual = keyType(typeAt(index) ?? scalarType(v));
          if (actual && type !== actual && !['object','dynamic'].includes(type)) continue;
        }
        if (canonical(v,false) === expected || (Number.isNaN(v) && Number.isNaN(expected))) return index;
      }
      return -1;
    }
    const indexOf = contextual((_,hints,item,start,count) => position(false,item,start,count,argumentType(hints[0])));
    const listContains = contextual((_,hints,item,...args) => {
      if (args.length === 1 && runtime.linqContains) return runtime.linqContains(value,item,args[0]);
      if (args.length) throw new TypeError('Unsupported Contains overload');
      return position(false,item,undefined,undefined,argumentType(hints[0])) >= 0;
    });
    function truncate(length) {
      if (boxed) for (let i=length;i<value.length;i++) markBox(value,i);
      value.length = length;
    }
    function removeRange(index,count) {
      range(value.length,index,count);
      if (!count) return;
      for (let i=index;i<value.length;i++) tick();
      if (boxed) {
        for (let i=index+count;i<value.length;i++) store(i-count,value[i],typeAt(i));
        truncate(value.length-count);
      } else value.splice(index,count);
      state.version++;
    }
    function tagList(result,output) {
      if (output) {
        Object.defineProperty(result,elementType,{value:output});
        runtime.tag?.(result, 'List<' + output + '>', 'List');
      }
      return result;
    }
    function typedList(capacity) {
      return tagList(list([],legacyLists.has(value),identity,capacity),element);
    }
    function getRange(index, count) {
      const end = range(value.length, index, count);
      const result = typedList(count);
      for (let i = index; i < end; i++) {
        tick();
        result.push(copy(value[i]));
        if (boxed) markBox(result,i-index,typeAt(i));
      }
      return result;
    }
    function insertRange(index, source) {
      listIndex(index,value.length);
      if (source == null) fail('ArgumentNullException', 'Missing collection');
      // Take a snapshot before modifying the list, including for self-insertion.
      // Avoid spreading large collections onto the JavaScript argument stack.
      const items = listSnapshot(source,boxed);
      if (!items.length) return;
      // Check the step budget before moving the tail to avoid partial changes.
      for (let i=index;i<value.length;i++) tick();
      grow(state, value.length + items.length);
      state.version++;
      for (let i=value.length-1;i>=index;i--) store(i+items.length,value[i],typeAt(i));
      for (let i=0;i<items.length;i++) store(index+i,items[i],boxedAt(items,i));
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
      return (left, right, leftType, rightType) => {
        tick();
        const invoke = boxed && typeof comparer === 'function' && runtime.typedLambda
          ? runtime.typedLambda(comparer,leftType ?? element,rightType ?? element) : fn;
        const order = invoke(copy(left), copy(right));
        if (!Number.isFinite(order)) throw new TypeError('Expected numeric comparison');
        return order;
      };
    }
    function listCopy(index,target,offset,count) {
      range(value.length,index,count);
      if (target == null) fail('ArgumentNullException','Missing destination array');
      if (!isArray(target)) fail('ArgumentException','Expected destination array');
      if (!Number.isSafeInteger(offset) || offset < 0)
        fail('ArgumentOutOfRangeException','Invalid destination index');
      if (offset > target.length-count) fail('ArgumentException','Insufficient destination space');
      const source = index || count !== value.length ? getRange(index,count) : value;
      return copyTo(source,target,offset,undefined,element);
    }
    if (views.has(value)) {
      return {
        ...(state && {GetEnumerator}),
        Contains: listContains,
        IndexOf: indexOf,
        CopyTo: (target, index) => listCopy(0,target,index,value.length)
      };
    }
    return {
      GetEnumerator,
      EnsureCapacity: size => grow(state, checkCapacity(size)),
      TrimExcess() {
        if (value.length < Math.floor(state.capacity * 0.9)) state.capacity = value.length;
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
      Clear() { truncate(0); state.version++; },
      CopyTo(...args) {
        if (args.length === 4) return listCopy(...args);
        return listCopy(0,args[0],args[1] ?? 0,value.length);
      },
      ConvertAll: contextual((result,hints,converter) => {
        const projected = {};
        const convert = callback(converter,projected);
        const hint = hints[0];
        const selector = hint?.selector;
        // Infer TOutput without running a user callback on an empty list.
        let output = result.types?.[0] ?? (selector === 'identity' ? element : selector) ??
          delegateSignature(hint?.type,runtime.lookupType,hint?.lambdaOwner)?.result ??
          projectionType(converter,element);
        const converted = list([],legacyLists.has(value),identity,value.length);
        let index = 0;
        for (const item of iterate(value,tick)) {
          const convertedItem = convert(copy(item),index);
          output ??= projected.declared;
          converted.push(copyValue(convertedItem,projected.declared ?? output));
          if (objectSlot(output))
            markBox(converted,index,projected.type ?? (selector === 'identity' ? typeAt(index) ?? element : selector));
          index++;
        }
        if (output) result.type = 'List<' + output + '>';
        return tagList(converted,output);
      }),
      AsReadOnly() {
        const view = new Proxy(value, {set: () => false, deleteProperty: () => false});
        views.add(view);
        viewSources.set(view,value);
        aliasBoxes(view,value);
        lists.set(view, state);
        return view;
      },
      Contains: listContains,
      Exists: predicate => find(predicate) >= 0,
      TrueForAll(predicate) {
        const test = callback(predicate);
        let index = 0;
        for (const item of iterate(value, tick)) if (!test(copy(item),index++)) return false;
        return true;
      },
      IndexOf: indexOf,
      LastIndexOf: contextual((_,hints,item,start,count) => position(true,item,start,count,argumentType(hints[0]))),
      FindIndex: (...args) => findIndex(false, args),
      FindLastIndex: (...args) => findIndex(true, args),
      Find: contextual((result,_,predicate) => match(predicate,false,result)),
      FindLast: contextual((result,_,predicate) => match(predicate,true,result)),
      FindAll(predicate) {
        const matches = typedList(0), test = callback(predicate);
        let index = 0;
        for (const item of iterate(value, tick)) if (test(copy(item),index++)) {
          matches.push(copy(item));
          if (boxed) markBox(matches,matches.length-1,typeAt(index-1));
          grow(lists.get(matches), matches.length);
        }
        return matches;
      },
      Insert: contextual((_,hints,index,item) => {
        listIndex(index,value.length);
        const inserted = copyValue(item);
        if (boxed) {
          for (let i=index;i<value.length;i++) tick();
          for (let i=value.length;i>index;i--) store(i,value[i-1],typeAt(i-1));
          store(index,inserted,argumentType(hints[1]));
        } else value.splice(index,0,inserted);
        grow(state, value.length);
        state.version++;
      }),
      Remove: contextual((_,hints,item) => {
        const index = position(false,item,undefined,undefined,argumentType(hints[0]));
        if (index < 0) return false;
        removeRange(index,1);
        return true;
      }),
      RemoveAt(index) {
        listIndex(index,value.length-1);
        removeRange(index,1);
      },
      RemoveRange: removeRange,
      RemoveAll(predicate) {
        const kept = [], test = callback(predicate);
        let index = 0;
        for (const item of iterate(value, tick)) if (!test(copy(item),index++)) {
          kept.push(item);
          if (boxed) markBox(kept,kept.length-1,typeAt(index-1));
        }
        const removed = value.length - kept.length;
        if (!removed) return 0;
        state.version++;
        truncate(0);
        for (let i=0;i<kept.length;i++) store(i,kept[i],boxedAt(kept,i));
        return removed;
      },
      Reverse(index = 0, count = value.length) {
        const end = range(value.length, index, count);
        state.version++;
        for (let i = index, j = end - 1; i < j; i++, j--) {
          tick();
          const item = value[i], type = typeAt(i);
          store(i,value[j],typeAt(j));
          store(j,item,type);
        }
      },
      Sort(...args) {
        if (![0, 1, 3].includes(args.length)) throw new TypeError('Invalid sort arguments');
        const [index, count, comparer] = args.length === 3 ? args : [0, value.length, args[0]];
        const end = range(value.length, index, count);
        const sorted = [];
        for (let i = index; i < end; i++) {
          tick();
          sorted.push({item:value[i], type:typeAt(i)});
        }
        const order = comparison(comparer);
        sorted.sort((a,b) => order(a.item,b.item,a.type,b.type));
        state.version++;
        for (let i = 0; i < sorted.length; i++) store(index+i,sorted[i].item,sorted[i].type);
      },
      ForEach(action) {
        const invoke = callback(action), version = state.version;
        let index = 0;
        for (const item of iterate(value, tick)) {
          invoke(copy(item),index++);
          verify(version);
        }
      },
      ToArray() {
        const result = Array.from(iterate(value, tick), copy);
        if (boxed) copyBoxes(value,result);
        if (element) Object.defineProperty(result, Symbol.for('csharp.arrayType'), {value: element + '[]'});
        return result;
      }
    };
  }

  return {
    globals: {
      KeyValuePair:pairs.factory,
      CollectionExtensions: Object.freeze({
        GetValueOrDefault:contextual(getValueOrDefault),
        TryAdd:dictionaryOperation('TryAdd'),
        Remove:dictionaryOperation('Remove'),
        AsReadOnly:contextual((result,hints,source) => asReadOnly(source,result.types ??
          typeArguments(isType?.hostTypes?.get(source)?.[0] ?? hints[0]?.type ?? '')))
      })
    },
    classes: {
      ...linked.classes,
      List(input) {
        if (input === null) fail('ArgumentNullException', 'Missing collection');
        if (typeof input === 'number') return list([], false, copyValue, checkCapacity(input));
        if (input === undefined) return list([]);
        return registerList(listSnapshot(input,true),false);
      },
      Dictionary:dictionaryFactory,
      HashSet:hashSetFactory,
      SortedSet:sorted.construct,
      KeyValuePair: pairs.construct,
      SortedList: (input, comparer) => Dictionary(input, comparer, true),
      Queue: input => queues.create(input),
      PriorityQueue: priorities.construct,
      Stack
    },
    collectionTargets:['List','HashSet','SortedSet','Dictionary','SortedList','Queue','Stack','LinkedList'],
    defaults: {KeyValuePair:pairs.empty},
    objectSetFactory,
    registerImmutable:(value,dictionary,types) => readOnlyMaps.set(value,{dictionary,types}),
    addObject:(set,item,hint) => objectSets.get(set).add(item,hint),
    deconstruct:pairs.deconstruct,
    index,
    member:withCollectionSignatures(member,runtime)
  };
}
