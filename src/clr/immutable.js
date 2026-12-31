import { collections } from './collections.js';
import { deferred, isSequence, iterate, read, typedEnumerables } from './sequence.js';
import { stringComparerKey } from './system/strings.js';
import { canonicalToken, simple, typeArguments } from '../runtime/types.js';
import { genericMethod, withCallContext } from '../runtime/host.js';
import { boxedAt, markBox } from '../runtime/boxing.js';
import { projectionType, typedLambda } from '../runtime/lambdas.js';
import { Thrown } from '../runtime/errors.js';
import { equality } from './linq-equality.js';
import { pairTypes } from './key-value-pair.js';

// Expose an enumerable facade. The underlying map never reaches the script's
// normal dictionary indexer, which would otherwise grant write access.
export function immutable(context) {
  const { tick, defaultValue = () => null } = context;
  const generic = collections(context);
  const arrays = immutableArrays(context,generic);
  const tables = new WeakMap();
  const {equals} = equality(null,context);

  function createRange(source, comparer, valueType, keyType) {
    const table = generic.classes.Dictionary(comparer);
    // Empty typed arrays still carry both type arguments.
    const arrayType = Array.isArray(source) && Object.getOwnPropertyDescriptor(source,Symbol.for('csharp.arrayType'))?.value;
    if (typeof arrayType === 'string' && /^(?:System\.Collections\.Generic\.)?KeyValuePair</.test(arrayType)) {
      const args = typeArguments(arrayType);
      keyType ??= args[0];
      valueType ??= args[1];
    }
    for (const pair of iterate(source, tick)) {
      if (pair == null || !Object.hasOwn(pair, 'Key') || !Object.hasOwn(pair, 'Value'))
        throw new TypeError('Expected key-value pairs');
      const types = pairTypes(pair);
      keyType ??= types?.[0];
      valueType ??= types?.[1];
      const { Key, Value } = pair;
      if (table.has(Key) && !equals(table.get(Key,valueType), Value))
        throw new Thrown({Name:'ArgumentException',Message:'Duplicate dictionary key'});
      table.set(Key, Value, undefined, valueType);
    }
    return wrap(table,comparer,keyType,valueType);
  }

  function wrap(table,comparer,keyType,valueType) {
    const result = deferred(function* () {
      for (const pair of iterate(table,tick))
        yield generic.classes.KeyValuePair([keyType ?? 'object',valueType ?? 'object'],pair.Key,pair.Value);
    });
    const type = keyType && valueType && 'ImmutableDictionary<'+keyType+','+valueType+'>';
    if (type) context.tag?.(result,type,'ImmutableDictionary');
    tables.set(result, {table, comparer, keyType, valueType, type});
    generic.registerImmutable(result,table,[keyType,valueType]);
    return result;
  }

  function update(original,data,operation,hints,args) {
    const {table,comparer,keyType,valueType} = data;
    const clear = operation === 'Clear', remove = operation === 'Remove';
    if (args.length !== (clear ? 0 : remove ? 1 : 2))
      throw new TypeError('Invalid immutable dictionary arguments');
    const [key,item] = args;
    if (!clear && key == null)
      throw new Thrown({Name:'ArgumentNullException',Message:'Null dictionary key'});
    const exists = !clear && table.has(key);
    if ((clear && !table.size) || (remove && !exists)) return original;
    const box = ['object','dynamic'].includes(simple(valueType))
      ? hints[1]?.boxedType ?? hints[1]?.type : undefined;
    if (exists && !remove) {
      const oldBox = table.box(key);
      if ((!box || !oldBox || simple(box) === simple(oldBox)) && equals(table.get(key,valueType),item))
        return original;
      if (operation === 'Add')
        throw new Thrown({Name:'ArgumentException',Message:'Duplicate dictionary key'});
    }

    // Rebuild using the original comparer and copy policy. The facade is
    // published only after the budgeted copy has completed successfully.
    const next = generic.classes.Dictionary(comparer);
    if (!clear) {
      for (const pair of iterate(table,tick))
        next.set(pair.Key,pair.Value,table.storedBox(pair.Key),valueType);
      if (exists) next.delete(key);
      if (!remove) next.set(key,item,box,hints[1]?.type);
    }
    return wrap(next,comparer,keyType,valueType);
  }

  function create(args, [keyType,valueType] = []) {
    if (args.length === 1) return createRange(args[0], undefined, valueType,keyType);
    if (args.length === 2 && (args[0] == null || stringComparerKey(args[0]) ||
        (context.scriptType?.(args[0]) && context.isType(args[0],'IEqualityComparer'))))
      return createRange(args[1], args[0], valueType,keyType);
    throw new TypeError('Expected an optional key comparer and a sequence');
  }

  function lookup(value, key, fallback) {
    const data = tables.get(value);
    if (!data) throw new TypeError('Expected an immutable dictionary');
    if (data.table.has(key)) return data.table.get(key,data.valueType);
    return fallback === undefined ? defaultValue(data.valueType) : fallback;
  }

  const ImmutableDictionary = Object.freeze({
    CreateRange: (...args) => create(args),
    GetValueOrDefault: lookup,
    ToImmutableDictionary: createRange
  });
  // Resolve keys before ordinary JS member validation. Only our registered
  // immutable facades participate, and the index never grants a setter.
  function index(value,key) {
    const data = tables.get(value);
    if (!data) return arrays.index(value,key);
    return {type:data.valueType,get boxedType() { return data.table.box(key); },get() {
      if (!data.table.has(key)) throw new Error('Missing dictionary key');
      return data.table.get(key,data.valueType);
    }};
  }
  function member(value, key, options = {}) {
    if (options.index) return index(value,key);
    const data = tables.get(value);
    if (data) {
      const {table} = data;
      if (key === 'Add' || key === 'SetItem' || key === 'Remove' || key === 'Clear') {
        const change = (_,hints,...args) => update(value,data,key,hints,args);
        return {result:data.type,...read(withCallContext((...args) => change(null,[],...args),change))};
      }
      if (['Count', 'Keys', 'Values', 'ContainsKey', 'TryGetValue', 'GetValueOrDefault'].includes(key))
        return generic.member(table,key,data.valueType ?
          {...options,receiverType:'Dictionary<'+(data.keyType ?? 'object')+','+data.valueType+'>'} : options);
    }
    if (value === ImmutableDictionary && key === 'CreateRange')
      return read((...args) => create(args, options.types));
    if (key === 'ToImmutableDictionary' && isSequence(value))
      return read(comparer => createRange(value, comparer, typeArguments(options.receiverType ?? '')[1]));
    return arrays.member(value,key,options);
  }
  return {
    globals: {ImmutableDictionary, ImmutableArray:arrays.factory},
    classes: {ImmutableArray:arrays.construct},
    defaults: {ImmutableArray:arrays.fallback},
    collectionTargets:['ImmutableArray'], member, index
  };
}

// Immutable arrays keep their storage private. Every external read copies a
// struct, while edits can reuse untouched slots without exposing their values.
function immutableArrays(context,generic) {
  const {tick, copyValue = value => value} = context;
  const arrays = new WeakMap(), empty = new Map(), defaults = new Map();
  const factory = Object.freeze(Object.create(null));
  const builders = new WeakMap();
  context.immutableArrayType = value => arrays.get(value)?.type ?? builders.get(value)?.type;
  context.immutableArrayMember = member;
  const builderMethods = new Set(['Capacity','Add','AddRange','Clear','Contains','CopyTo','IndexOf','Insert',
    'InsertRange','LastIndexOf','Remove','RemoveAt','RemoveRange','Reverse','Sort','ToArray','GetEnumerator']);
  const contextual = fn => withCallContext((...args) => fn({},[],...args),fn);
  const immutableType = type => 'ImmutableArray<'+type+'>';
  const hintType = hint => hint?.boxedType ?? hint?.type;
  function check(length,start,count = 0) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count) ||
        start < 0 || count < 0 || count > length-start)
      throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid immutable array range'});
  }
  function storage(data) {
    if (!data.items) throw new Thrown({Name:'NullReferenceException',Message:'Uninitialized immutable array'});
    return data.items;
  }
  function wrap(type,items) {
    type ??= 'object';
    const cache = !items ? defaults : !items.length ? empty : undefined;
    if (cache?.has(type)) return cache.get(type);
    const data = {type,items};
    const sequence = box => deferred(function* () {
      for (const entry of storage(data)) {
        tick();
        if (box) box.type = entry.box;
        yield copyValue(entry.value,type);
      }
    });
    const result = sequence();
    typedEnumerables.set(result,sequence);
    arrays.set(result,data);
    context.tag?.(result,immutableType(type),'ImmutableArray','IReadOnlyList<'+type+'>','IEnumerable<'+type+'>');
    cache?.set(type,result);
    return result;
  }
  function entry(type,value,box) {
    tick();
    return {value:copyValue(value,type),box:['object','dynamic','Object'].includes(simple(type)) ? box : undefined};
  }
  function contents(type,source) {
    if (source == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing sequence'});
    const box = {}, items = [];
    const sequence = typedEnumerables.get(source)?.(box) ?? source;
    for (const value of iterate(sequence,tick)) {
      if (Array.isArray(source)) box.type = boxedAt(source,items.length);
      items.push(entry(type,value,box.type));
    }
    return items;
  }
  function append(items,target,start,count,copy) {
    check(items.length,start,count);
    for (let i=start;i<start+count;i++) {
      tick();
      if (copy) {
        target.push(copyValue(items[i].value,copy));
        if (items[i].box) markBox(target,target.length-1,items[i].box);
      } else target.push(items[i]);
    }
    return target;
  }
  function sourceType(source,hint) {
    const actual = Array.isArray(source) && Object.getOwnPropertyDescriptor(source,Symbol.for('csharp.arrayType'))?.value;
    const type = typeof actual === 'string' ? actual : hint;
    if (type?.endsWith('[]')) return type.slice(0,-2);
    if (typeof source === 'string') return 'char';
    return context.immutableArrayType(source) ?? context.linqElement?.(source) ?? typeArguments(type ?? '')[0];
  }
  function fromRange(source,type,hint) {
    const previous = arrays.get(source);
    if (previous && (!type || type === previous.type)) return source;
    type ??= sourceType(source,hint) ?? 'object';
    return wrap(type,contents(type,source));
  }
  // Builders reuse List's checked mutations, type-aware indexing and logical
  // capacity, but only expose the methods on ImmutableArray<T>.Builder.
  function builder(type,capacity = 8,items) {
    check(0x7fffffff,capacity);
    const list = generic.classes.List(capacity);
    const bind = (key,options) => generic.member(list,key,{...options,receiverType:'List<'+type+'>'});
    const sequence = hint => deferred(function* () {
      const current = bind('GetEnumerator').get()();
      try {
        let i = 0;
        while (current.MoveNext()) {
          tick();
          if (hint) hint.type = boxedAt(list,i++);
          yield current.Current;
        }
      } finally { current.Dispose(); }
    });
    const value = sequence();
    typedEnumerables.set(value,sequence);
    context.tag?.(value,immutableType(type)+'.Builder','Builder','IEnumerable<'+type+'>');
    builders.set(value,{type,list,bind});
    if (items) {
      const add = bind('Add').get();
      for (const item of items) {
        tick();
        add(copyValue(item.value,type));
        if (item.box) markBox(list,list.length-1,item.box);
      }
    }
    return value;
  }
  function builderMember({type,list,bind},key,options) {
    if (builderMethods.has(key)) return bind(key,options);
    if (key === 'Count' && !options.call) return {
      type:'int',property:true,get:()=>list.length,
      set(count) {
        check(0x7fffffff,count);
        if (count < list.length) bind('RemoveRange').get()(count,list.length-count);
        else {
          const add = bind('Add').get();
          while (list.length < count) {
            tick();
            add(context.defaultValue?.(type) ?? null);
          }
        }
      }
    };
    if (['ToImmutable','MoveToImmutable','DrainToImmutable'].includes(key))
      return {result:immutableType(type),...read(() => {
        const capacity = bind('Capacity');
        if (key === 'MoveToImmutable' && list.length !== capacity.get())
          throw new Thrown({Name:'InvalidOperationException',Message:'Count must equal Capacity'});
        const snapshot = fromRange(list,type);
        if (key !== 'ToImmutable') {
          bind('Clear').get()();
          capacity.set(0);
        }
        return snapshot;
      })};
  }
  function index(value,key) {
    if (builders.has(value)) return builders.get(value).bind(key,{index:true});
    const data = arrays.get(value);
    if (!data) return;
    const items = storage(data);
    if (!Number.isSafeInteger(key) || key < 0 || key >= items.length)
      throw new Thrown({Name:'IndexOutOfRangeException',Message:'Invalid immutable array index'});
    return {type:data.type,boxedType:items[key].box,get:()=>copyValue(items[key].value,data.type)};
  }
  function member(value,key,options) {
    if (builders.has(value)) return builderMember(builders.get(value),key,options);
    if (value === factory) {
      const explicit = options.types?.[0];
      if (key === 'CreateBuilder') {
        const type = explicit ?? 'object';
        return {result:immutableType(type)+'.Builder',...read(capacity=>builder(type,capacity))};
      }
      if (key === 'Empty') {
        const type = typeArguments(options.receiverType ?? '')[0] ?? explicit ?? 'object';
        return {type:immutableType(type),...read(wrap(type,[]))};
      }
      if (['Create','CreateRange','ToImmutableArray'].includes(key))
        return read(contextual((result,hints,...args) => {
          const [source,start,count] = args;
          if (key === 'CreateRange' && typeof start === 'function') {
            const input = explicit ?? sourceType(source,hints[0]?.type);
            const extra = args.length === 3 ? options.types?.[1] ?? hints[2]?.type : undefined;
            const type = options.types?.at(-1) ?? projectionType(start,input,extra) ?? 'object';
            const project = typedLambda(start,input,extra);
            result.type = immutableType(type);
            const items = [];
            for (const item of iterate(source,tick)) {
              const value = copyValue(item,input);
              items.push(entry(type,args.length === 2 ? project(value) : project(value,count)));
            }
            return wrap(type,items);
          }
          const range = key !== 'Create' || (Array.isArray(source) || arrays.has(source)) &&
            (args.length === 1 || args.length === 3) && !(explicit?.endsWith('[]'));
          const type = explicit ?? (range ? sourceType(source,hints[0]?.type) : hints[0]?.type) ?? 'object';
          result.type = immutableType(type);
          if (!range) return wrap(type,args.map((item,i)=>entry(type,item,hintType(hints[i]))));
          if (args.length === 1) return fromRange(source,type);
          if (args.length !== 3 || key !== 'Create') throw new TypeError('Invalid immutable array factory arguments');
          const data = arrays.get(source);
          if (data) return wrap(type,append(storage(data),[],start,count));
          check(source.length,start,count);
          const items = [];
          for (let i=start;i<start+count;i++) {
            if (!Object.hasOwn(source,i)) throw new TypeError('Missing array element');
            items.push(entry(type,source[i],boxedAt(source,i)));
          }
          return wrap(type,items);
        }));
    }
    if (key === 'ToImmutableArray' && isSequence(value))
      return read(contextual(result => {
        const array = fromRange(value,options.types?.[0],options.receiverType);
        result.type = immutableType(arrays.get(array).type);
        return array;
      }));
    const data = arrays.get(value);
    if (!data) return;
    const {type,items} = data;
    if (key === 'ToBuilder') return {result:immutableType(type)+'.Builder',
      ...read(()=>builder(type,storage(data).length,items))};
    if (key === 'IsDefault') return read(!items);
    if (key === 'IsDefaultOrEmpty') return read(!items?.length);
    if (key === 'IsEmpty') return read(storage(data).length === 0);
    if (key === 'Length' || key === 'Count' && !options.call) return read(storage(data).length);
    if (key === 'ToArray') return {result:type+'[]',...read(() => {
      const copy = append(storage(data),[],0,items.length,type);
      return Object.defineProperty(copy,Symbol.for('csharp.arrayType'),{value:type+'[]'});
    })};
    if (!['Add','AddRange','Insert','InsertRange','SetItem','Remove','RemoveAt','RemoveRange',
        'Replace','Clear','Slice','Contains','IndexOf','LastIndexOf'].includes(key)) return;
    const resultType = key === 'Contains' ? 'bool' : ['IndexOf','LastIndexOf'].includes(key) ? 'int' : immutableType(type);
    return {result:resultType,...read(contextual((result,hints,...args) => {
      result.type = resultType;
      if (key === 'Clear') return wrap(type,[]);
      const length = storage(data).length;
      const [first,second,third] = args;
      const single = i => [entry(type,args[i],hintType(hints[i]))];
      function change(at,remove,added = []) {
        check(length,at,remove);
        if (!remove && !added.length) return value;
        const next = append(items,[],0,at);
        append(added,next,0,added.length);
        return wrap(type,append(items,next,at+remove,length-at-remove));
      }
      switch (key) {
        case 'Add': return change(length,0,single(0));
        case 'AddRange': return change(length,0,contents(type,first));
        case 'Insert': return change(first,0,single(1));
        case 'InsertRange': return change(first,0,contents(type,second));
        case 'SetItem': return change(first,1,single(1));
        case 'RemoveAt': return change(first,1);
        case 'RemoveRange': {
          if (!isSequence(first)) return change(first,second);
          const removed = new Set(), {equals} = equality(second,context);
          for (const item of contents(type,first)) {
            for (let i=0;i<length;i++) {
              tick();
              if (removed.has(i)) continue;
              if (second == null && item.box && items[i].box &&
                  canonicalToken(item.box) !== canonicalToken(items[i].box)) continue;
              if (equals(copyValue(items[i].value,type),item.value)) {
                removed.add(i);
                break;
              }
            }
          }
          if (!removed.size) return value;
          return wrap(type,items.filter((_,i)=>{ tick(); return !removed.has(i); }));
        }
        case 'Slice': return wrap(type,append(items,[],first,second));
      }
      const reverse = key === 'LastIndexOf';
      const indexed = key === 'IndexOf' || reverse;
      const comparer = indexed ? args[3] : key === 'Replace' ? third : second;
      const start = indexed && args.length > 1 ? second : reverse ? length-1 : 0;
      const count = indexed && args.length > 2 ? third : reverse ? start+1 : length-start;
      check(length,reverse ? start+1-count : start,count);
      const {equals} = equality(comparer,context);
      let found = -1;
      for (let i=0;i<count;i++) {
        tick();
        const at = reverse ? start-i : start+i, slot = items[at];
        const box = hintType(hints[0]);
        if (comparer == null && box && slot.box && canonicalToken(box) !== canonicalToken(slot.box)) continue;
        if (equals(copyValue(slot.value,type),first,{type,boxedType:slot.box},hints[0])) {
          found = at;
          break;
        }
      }
      if (indexed) return found;
      if (key === 'Contains') return found >= 0;
      if (key === 'Remove') return found < 0 ? value : change(found,1);
      if (found < 0) throw new Thrown({Name:'ArgumentException',Message:'Value not found'});
      return change(found,1,single(1));
    }))};
  }
  const fallback = ([type]) => wrap(type,undefined);
  const construct = genericMethod(([type],items) => items == null ? fallback([type]) : fromRange(items,type));
  return {factory,construct,fallback,member,index};
}
