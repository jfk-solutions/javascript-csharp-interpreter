import { collections, list } from './collections.js';
import { typedEnumerables, deferred, isArray, isSequence, itemAt, iterate, listStates, read } from './sequence.js';
import { stringComparerKey } from './system/strings.js';
import { Thrown, makeException } from '../runtime/errors.js';
import { compact, fit64 } from '../integer.js';
import { decimal, decimalOp, isDecimal } from '../decimal.js';
import { equality } from './linq-equality.js';
import { indexedType, linqOperator, operatorNames } from './linq-operators.js';
import { keyedAggregates } from './linq-keyed.js';
import { zipped, sequenceEqual } from './linq-zip.js';
import { partitions, sequenceSizes } from './linq-range.js';
import { pairTypes } from './key-value-pair.js';
import { boxedAt, markBox } from '../runtime/boxing.js';
import { withCallContext } from '../runtime/host.js';
import { simple, typeArguments } from '../runtime/types.js';
import { canonical, delegateSignature, scalarType } from '../runtime/generics.js';
import { projectionType } from '../runtime/lambdas.js';
import { isTuple, tupleFields, tupleSlot } from '../runtime/tuples.js';

const identity = item => item;
const elementResults = new Set(['First','FirstOrDefault','Last','LastOrDefault',
  'Single','SingleOrDefault','ElementAt','ElementAtOrDefault']);
const withFallback = new Set(['FirstOrDefault','LastOrDefault','SingleOrDefault','DefaultIfEmpty']);
const aggregates = new Set(['Sum','Average','Min','Max']);
// A miss must not construct an operator table, even on a string or array.
// Share the names between static Enumerable calls and extension lookup.
const extensions = new Set([
  'Any','All','Count','LongCount','TryGetNonEnumeratedCount','Contains','First','Last',
  'ElementAt','ElementAtOrDefault','DefaultIfEmpty','FirstOrDefault','LastOrDefault','Where',
  'Select','SelectMany','Join','GroupJoin','LeftJoin','RightJoin',
  'Order','OrderDescending','OrderBy','OrderByDescending','ThenBy','ThenByDescending',
  'OfType','Cast','GroupBy','ToLookup','Skip','Take',
  'Concat','Append','Prepend','Reverse','Sum','Average','Min','Zip','SequenceEqual',
  'Max','ToDictionary','ToHashSet','ToList','ToArray',
  'CountBy','AggregateBy',...operatorNames
]);
const ordering = new WeakMap();
const arrayType = Symbol.for('csharp.arrayType');
const listElementType = Symbol.for('csharp.elementType');
const resultType = Symbol.for('csharp.result');
const error = (Name, Message) => new Thrown({ Name, Message });
const normalized = value => typeof value === 'bigint' ? compact(value) : value;

// Deferred operators validate delegates immediately, even for empty sources.
function requireCallback(value,name) {
  if (value == null)
    throw new Thrown(makeException('ArgumentNullException','Missing '+name,null,name));
  if (typeof value !== 'function') throw new TypeError('Expected '+name+' callback');
}

// Script lambdas may describe a known result without evaluating their body.
// In particular an identity projection must keep the original integer width.
function selectorType(selector, element, second) {
  if (selector === identity) return element;
  if (typeof selector !== 'function') return;
  const result = Object.getOwnPropertyDescriptor(selector,resultType)?.value;
  if (result === 'identity') return element;
  if (typeof result === 'string' && result !== 'void') return result;
  return projectionType(selector,element,second);
}

function underlying(type) {
  if (typeof type !== 'string') return;
  return /^(?:System\.)?Nullable<(.+)>$/.exec(type)?.[1] ?? type?.replace(/\?$/,'');
}

function decimalType(type) {
  return ['decimal','Decimal','System.Decimal'].includes(underlying(type));
}

function aggregateType(operation,input) {
  if (operation === 'Sum') {
    // Selector overloads widen small integral values to Int32 and UInt32
    // to Int64. Min/Max preserve the original type instead.
    const type = simple(underlying(input));
    const suffix = input !== underlying(input) ? '?' : '';
    if (['sbyte','byte','short','ushort','char'].includes(type)) return 'int'+suffix;
    if (type === 'uint') return 'long'+suffix;
  }
  if (operation !== 'Average' || decimalType(input) || simple(underlying(input)) === 'float')
    return input;
  return input !== underlying(input) ? 'double?' : 'double';
}

function integerWidth(type) {
  switch (underlying(type)) {
    case 'long': case 'Int64': case 'System.Int64': return 'long';
    case 'ulong': case 'UInt64': case 'System.UInt64': return 'ulong';
    case 'int': case 'Int32': case 'System.Int32': return 'int';
  }
}

function sequenceElement(value,declared) {
  if (typeof value === 'string') return 'char';
  const actual = Array.isArray(value) && Object.getOwnPropertyDescriptor(value,arrayType)?.value;
  const listType = Array.isArray(value) && Object.getOwnPropertyDescriptor(value,listElementType)?.value;
  if (typeof listType === 'string') return listType;
  const type = typeof actual === 'string' ? actual : declared;
  if (type?.endsWith(']')) return type.replace(/\[,*\]$/,'');
  // "group ... into g from item in g" flattens IGrouping<TKey,TElement>.
  // Infer from the declared element even when no grouping is produced.
  if (simple(type) === 'IGrouping') return typeArguments(type)[1];
  return /^(?:[\w.]+\.)?(?:List|LinkedList|ImmutableArray|IEnumerable|ICollection|IReadOnlyCollection|IList|HashSet|IReadOnlyList|Stack|Queue|ConcurrentQueue|BlockingCollection)<(.+)>$/.exec(type)?.[1];
}

function compareScalar(x,y) {
  if (x === y || Number.isNaN(x) && Number.isNaN(y)) return 0;
  if (x == null) return -1;
  if (y == null) return 1;
  if (Number.isNaN(x)) return -1;
  if (Number.isNaN(y)) return 1;
  if (isDecimal(x) || isDecimal(y))
    return decimalOp('==',x,y) ? 0 : decimalOp('<',x,y) ? -1 : 1;
  return x < y ? -1 : 1;
}

function orderingKey(value,compare,tick,depth = 0) {
  // ValueTuple.CompareTo uses positional, lexicographic order. Snapshot only
  // branded tuple storage, never arrays or arbitrary Item1/Item2 getters.
  if (!compare && isTuple(value)) {
    if (depth >= 64) throw new RangeError('Ordering key nesting limit exceeded');
    const fields = [];
    for (let i=0;i<value.length;i++) {
      tick();
      const field = Object.getOwnPropertyDescriptor(value,i);
      if (!field || !Object.hasOwn(field,'value')) throw new TypeError('Expected tuple data');
      fields.push(orderingKey(field.value,compare,tick,depth+1));
    }
    return fields;
  }
  if (!compare && value != null && !isDecimal(value) && !['string','number','bigint','boolean'].includes(typeof value))
    throw new TypeError('Expected a scalar ordering key');
  return normalized(value);
}

function compareOrdered(x,y,compare,tick) {
  if (!compare && x != null && y != null && (Array.isArray(x) || Array.isArray(y))) {
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length)
      throw error('InvalidOperationException','Incompatible tuple ordering keys');
    for (let i=0;i<x.length;i++) {
      tick();
      const delta = compareOrdered(x[i],y[i],compare,tick);
      if (delta) return delta;
    }
    return 0;
  }
  const delta = compare ? compare(x,y) : compareScalar(x,y);
  if (!Number.isFinite(delta)) throw new TypeError('Expected numeric comparer result');
  return delta;
}

function* sorted(order, tick, box) {
  const clauses = [];
  for (let clause = order; clause; clause = clause.previous) {
    tick();
    clauses.push(clause);
  }
  clauses.reverse();
  const rows = Array.from(order.source(box), item => ({ item, type:box.type, keys: [] }));
  for (const { selector, compare, input } of clauses) {
    for (const row of rows) {
      tick();
      input.type = row.type;
      row.keys.push(orderingKey(selector(row.item),compare,tick));
    }
  }
  rows.sort((a, b) => {
    for (let i = 0; i < clauses.length; i++) {
      tick();
      const x = a.keys[i], y = b.keys[i];
      const { compare } = clauses[i];
      const delta = compareOrdered(x,y,compare,tick);
      if (!delta) continue;
      return clauses[i].descending ? -delta : delta;
    }
    return 0;
  });
  for (const row of rows) {
    box.type = row.type;
    yield row.item;
  }
}

export function linq(runtime) {
  const { tick, isType, typedLambda:bindLambda = identity, resume = fn => fn(), capture, running, member: resolve, scriptType,
    defaultValue = () => null, lookupType, copyValue = identity } = runtime;
  const generic = collections(runtime);
  const sizes = sequenceSizes(tick);
  // Source types infer untyped lambdas only. Func<in T,...> can accept a
  // narrower sequence without changing the types inside its compiled body.
  function typedLambda(fn,...hints) {
    // Calling a script method group as a bare JS function loses the declared
    // source types. Pass a fresh set of hints for each invocation, including
    // the current boxes on either side of an outer join.
    if (isType?.methodGroups?.has(fn)) return (...args) => {
      const inputs = args.map((_,i)=>{
        const hint = hints[i];
        return hint?.box ? {type:hint.declared ?? hint.box.declared,boxedType:hint.box.type} : {type:hint};
      });
      Object.defineProperty(args,Symbol.for('csharp.hints'),{value:inputs});
      const result = {}, value = runtime.call(fn,args,undefined,result);
      const output = hints[0]?.output;
      if (output) {
        output.declared = result.type;
        output.type = result.boxedType ?? result.type;
      }
      return value;
    };
    const signature = runtime.extraLevels?.get(fn)?.[0]?.methods?.[0];
    if (signature?.declared) {
      for (let i=0;i<signature.parameters.length;i++) {
        const declared = signature.parameters[i].type;
        const hint = hints[i];
        hints[i] = hint?.box ? {...hint,declared} : declared;
      }
    }
    return bindLambda(fn,...hints);
  }
  runtime.linqContains = (source,item,comparer) => operator(source,{},'Contains')(item,comparer);
  function keySet(comparer,element) {
    // Validate once, but allocate a fresh key space for each enumeration.
    // Cast<object> may still expose a narrower source type.
    const comparison = equality(comparer,runtime);
    return () => {
      const canonical = groupingKeys(comparison,comparer);
      const keys = new Set();
      const hint = {};
      function key(item,box,insert) {
        hint.declared = element ?? box.declared ?? (box.type && 'object');
        hint.type = box.type;
        const value = normalized(item);
        return canonical(insert ? copyValue(value,hint.declared) : value,insert,hint);
      }
      return {
        add(item,box) {
          const value = key(item,box,true);
          if (keys.has(value)) return false;
          keys.add(value);
          return true;
        },
        delete: (item,box) => keys.delete(key(item,box,false))
      };
    };
  }
  const elementTypes = new WeakMap();
  const queryIterators = new WeakMap();
  runtime.linqElement = value => elementTypes.get(value);
  const knownElement = value => elementTypes.get(value) ?? runtime.immutableArrayType?.(value);
  const elementOf = (value,declared) => knownElement(value) ?? sequenceElement(value,declared);
  const lookups = new WeakMap();
  const groupKeys = new WeakMap();
  function boxedScalar(value,declared,actual) {
    if (!['number','string','bigint'].includes(typeof value) ||
        !['object','dynamic','ValueType'].includes(simple(declared))) return;
    const type = simple(underlying(actual));
    if (type && !['object','dynamic','var','ValueType'].includes(type) && type !== scalarType(value))
      return type;
  }
  // Default equality distinguishes differently boxed scalars even when they
  // share a JS representation. Custom comparers still see the original key.
  function groupingKeys(comparison,comparer) {
    if (comparer != null) return comparison.typedKeys?.() ?? comparison.keys();
    const canonical = comparison.keys();
    const typed = new Map();
    return (value,insert,hint) => {
      const type = boxedScalar(value,hint.declared,hint.type);
      if (!type) return canonical(value,insert);
      let byValue = typed.get(type);
      if (!byValue) {
        if (!insert) return;
        typed.set(type,byValue = new Map());
      }
      if (insert && !byValue.has(value)) byValue.set(value,{});
      return byValue.get(value);
    };
  }
  function index(target,key,hint) {
    const lookup = lookups.get(target);
    if (lookup) return read(lookup.find(key,hint) ?? lookup.empty);
  }
  // Reading T copies value types. Preserve the declared source type so boxed
  // values in object and interface sequences can keep their reference identity.
  function* values(source, element = knownElement(source) ?? sequenceElement(source), box,
    rank = source[Symbol.for('csharp.dimensions')]?.length ?? 1) {
    if (rank > 1) {
      for (const row of iterate(source,tick)) yield* values(row,element,box,rank-1);
      return;
    }
    if (box) {
      box.type = undefined;
      box.declared = element;
    }
    // Open our own queries directly. Keep the same resume boundary, including
    // the final MoveNext and early disposal, without another generator layer.
    const open = queryIterators.get(source);
    if (open) {
      const iterator = open(box);
      let done = false;
      try {
        for (;;) {
          tick();
          const step = iterator.next();
          if (step.done) { done = true; break; }
          if (box) box.type ??= element;
          const item = step.value;
          yield typeof item==='number' ? item : copyValue(normalized(item),element);
        }
      } finally {
        if (!done) iterator.return();
      }
      return;
    }
    if (box) source = typedEnumerables.get(source)?.(box) ?? source;
    if (isArray(source) && !listStates.has(source)) {
      // The source is live. A selector may replace a later element.
      for (let i=0;i<source.length;i++) {
        tick();
        const item = itemAt(source,i);
        if (box) box.type = boxedAt(source,i) ?? element;
        yield typeof item==='number' ? item : copyValue(normalized(item),element);
      }
      return;
    }
    const dictionary = source instanceof Map;
    const array = box && Array.isArray(source);
    let index = 0;
    for (const item of iterate(source,tick)) {
      if (array) box.type = boxedAt(source,index++) ?? element;
      else if (box) box.type ??= element;
      if (dictionary) yield {Key:copyValue(item.Key), Value:copyValue(item.Value)};
      else yield copyValue(normalized(item),element);
    }
  }
  function group(source, selector, canonical, element, project = identity, skipNullKeys = false,
    keyType = selectorType(selector,element), groupType = selectorType(project,element)) {
    const groups = new Map();
    const box = {};
    const preserve = project === identity || Object.getOwnPropertyDescriptor(project,resultType)?.value === 'identity';
    const output = preserve ? box : {};
    const keyHint = {};
    selector = typedLambda(selector,{declared:element,box,output:keyHint});
    project = typedLambda(project,{declared:element,box,output:preserve ? undefined : output});
    for (const item of source(box)) {
      const selected = normalized(selector(item));
      if (skipNullKeys && selected == null) continue;
      const declared = keyType ?? keyHint.declared;
      keyHint.declared = declared;
      const snapshot = copyValue(selected,declared);
      const key = canonical(snapshot,true,keyHint);
      if (!groups.has(key)) {
        const members = [];
        Object.defineProperty(members,'Key',{get:()=>copyValue(snapshot,declared)});
        groupKeys.set(members,{declared,type:keyHint.type});
        groups.set(key,members);
      }
      const members = groups.get(key);
      const projected = project === identity ? item : project(item);
      groupType ??= output.declared;
      members.push(project === identity ? item : copyValue(projected,groupType));
      if (output.type !== groupType) markBox(members,members.length-1,output.type);
    }
    // A prior select or let may only supply its declared type while the
    // source runs. Carry it to empty matches too, without probing the source.
    groupType ??= output.declared;
    if (groupType) elementTypes.set(groups,groupType);
    for (const members of groups.values()) {
      if (groupType) elementTypes.set(members,groupType);
      if (!skipNullKeys && keyType && groupType) {
        const type = 'IGrouping<' + keyType + ',' + groupType + '>';
        runtime.tag?.(members,type,'System.Linq.' + type,'IEnumerable<' + groupType + '>');
      }
      Object.freeze(members);
    }
    return groups;
  }
  function typed(sequence,type) {
    if (type) {
      elementTypes.set(sequence,type);
      if (Array.isArray(sequence)) Object.defineProperty(sequence,arrayType,{value:type + '[]'});
    }
    return sequence;
  }
  function query(factory) {
    const external = capture?.() ?? resume;
    // Keep runtime types on the enumerator, never on a primitive or on the
    // shared query. Independent enumerations can interleave and see mutations.
    const open = box => {
      const source = factory(box ?? {});
      const step = fn => running?.() ? resume(fn) : external(fn);
      const next = () => source.next();
      return {
        next: () => step(next),
        return: () => step(() => source.return()),
        [Symbol.iterator]() { return this; }
      };
    };
    const create = box => deferred(() => open(box));
    const result = create();
    queryIterators.set(result,open);
    if (factory.length) typedEnumerables.set(result,create);
    return result;
  }
  function member(value, key, context = {}) {
    if (value === Enumerable) {
      if (context.types?.length && key === 'Empty') return read(() => typed([],context.types[0]));
      if (key === 'Repeat') {
        let declared = context.types?.[0];
        return {...read((v,count)=>repeat(v,count,declared)),result(hints) {
          declared ??= hints[0]?.type;
          if (declared) return 'IEnumerable<' + declared + '>';
        }};
      }
      if (extensions.has(key)) {
        // A qualified call receives its source as the first argument. Remember
        // its declared type even when the sequence contains no values.
        const call = {types:context.types};
        return {...read(staticMethod(key,call)),result(hints) {
          call.receiverType = hints[0]?.type;
          call.innerType = hints[1]?.type;
          if (key === 'Contains' || key === 'Append' || key === 'Prepend') call.argument = hints[1];
          call.seedType = hints[2]?.type;
          if (key === 'GroupBy' || key === 'ToLookup') call.lastType = hints.at(-1)?.type;
          if (key === 'AggregateBy') call.seedBox = hints[2]?.boxedType;
          return resultOf(key,call.types?.[0] ?? sequenceElement(null,call.receiverType),hints[1]);
        }};
      }
      return;
    }
    if (!isSequence(value)) return pairTypes(value) && generic.member(value,key,context);
    // Namespace order must not let an extension mask an instance member.
    if (runtime.immutableArrayType?.(value)) {
      const instance = runtime.immutableArrayMember(value,key,context);
      if (instance) return instance;
    }
    if (key === 'Key') {
      const hint = groupKeys.get(value);
      if (hint) return {type:hint.declared,boxedType:hint.type,get:()=>value.Key};
    }
    const lookup = lookups.get(value);
    if (lookup) {
      if (key === 'Count' && !context.call) return read(lookup.groups.size);
      if (key === 'Contains') return {...read(lookup.contains),result:'bool'};
    }
    const builtin = generic.member(value,key,context);
    if (!extensions.has(key)) return builtin;
    // Let the regular host binding read an explicitly exposed Count. An
    // accessor is a property, so Count() can use LINQ without invoking it.
    if (!builtin && key === 'Count' && Array.isArray(value)) {
      const own = Object.getOwnPropertyDescriptor(value,key);
      if (own && (!context.call || (Object.hasOwn(own,'value') && typeof own.value === 'function'))) return;
    }
    const call = {types:context.types,receiverType:context.receiverType};
    const ref = builtin ?? read(operator(value,call,key));
    if (!builtin && (elementResults.has(key) || aggregates.has(key) || key==='DefaultIfEmpty'))
      trackResult(ref.get(),call,key);
    ref.result = hints => {
      call.innerType = hints[0]?.type;
      if (key === 'Contains' || key === 'Append' || key === 'Prepend') call.argument = hints[0];
      call.seedType = hints[1]?.type;
      if (key === 'GroupBy' || key === 'ToLookup') call.lastType = hints.at(-1)?.type;
      if (key === 'AggregateBy') call.seedBox = hints[1]?.boxedType;
      return resultOf(key,builtin ? call.types?.[0] ?? elementTypes.get(value) ??
        sequenceElement(value,call.receiverType) : call.element,hints[0]);
    };
    return ref;
  }
  function resultOf(key,element,hint) {
    if (key === 'Count') return 'int';
    if (key === 'LongCount') return 'long';
    if (key === 'Contains' || key === 'SequenceEqual' || key === 'TryGetNonEnumeratedCount') return 'bool';
    if (key === 'ToHashSet' && element) return 'HashSet<' + element + '>';
    if (key === 'Chunk' && element) return 'IEnumerable<' + element + '[]>';
    if (key === 'Index') return 'IEnumerable<' + indexedType(element) + '>';
    if (['Shuffle','Append','Prepend','Reverse'].includes(key) && element) return 'IEnumerable<' + element + '>';
    if (elementResults.has(key) || key === 'MinBy' || key === 'MaxBy')
      return element;
    if (aggregates.has(key)) {
      const selected = !hint || hint.selector === 'identity' ? element : hint.selector;
      return aggregateType(key,selected);
    }
  }

  function operator(value,context,key) {
    const type = context.types?.[0];
    const sourceType = elementOf(value,context.receiverType);
    const element = type ?? sourceType;
    context.element = element;
    const items = box => values(value,sourceType ?? type,box);
    function indexedSource() {
      if (!isArray(value) || Object.hasOwn(value,Symbol.for('csharp.dimensions')))
        return sizes.indexed.get(value);
      return (i,box)=>{
        box.declared = sourceType ?? element;
        box.type = boxedAt(value,i) ?? box.declared;
        return copyValue(normalized(itemAt(value,i)),box.declared);
      };
    }
    const partition = () => partitions({value,items,element,typed,query,sizes,tick,direct:indexedSource()});
    function fallbackValue(box) {
      const declared = element ?? box?.declared;
      if (context.result && declared) context.result.type = declared;
      return declared ? defaultValue(declared) : null;
    }

    function projectionOutput(fn,first,second) {
      const methods = first && isType?.methodGroups?.get(fn);
      if (methods) return isType.groupOutput(methods,second ? [first,second] : [first],isType);
      return selectorType(fn,first,second);
    }

    function grouping(eager,selector,args) {
      requireCallback(selector,'keySelector');
      // Only a comparer can be null. A typed null Func still selects the
      // projection overload and must fail before the source is enumerated.
      if (args.length && args.at(-1) == null && (simple(context.lastType) === 'Func' ||
          eager && context.types?.length === 3 && args.length === 1 ||
          !eager && context.types?.length === 4 && args.length === 2))
        throw error('ArgumentNullException','Missing grouping selector');
      const comparer = typeof args.at(-1) !== 'function' ? args.pop() : undefined;
      if (args.includes(null)) throw error('ArgumentNullException','Missing grouping selector');
      const compare = equality(comparer,runtime);
      // Only the result selector receives two arguments (key, elements).
      const result = !eager && (args.length === 2 || typeof args[0] === 'function' && args[0].length === 2)
        ? args.pop() : undefined;
      if (args.length > 1 || args.some(fn => typeof fn !== 'function') ||
          result !== undefined && typeof result !== 'function')
        throw new TypeError('Invalid grouping selectors');
      const project = args[0] ?? identity;
      const keyType = context.types?.[1] ?? projectionOutput(selector,element);
      const groupType = args.length ? context.types?.[2] ?? projectionOutput(project,element) : element;
      const groupingType = keyType && groupType && 'IGrouping<' + keyType + ',' + groupType + '>';
      const build = canonical => group(items,selector,canonical,element,project,false,keyType,groupType);
      if (eager) {
        const canonical = groupingKeys(compare,comparer);
        const groups = build(canonical);
        const lookup = typed(query(function* () { yield* groups.values(); }),groupingType);
        sizes.record(lookup,groups.size);
        if (groupingType) {
          const type = 'ILookup<' + keyType + ',' + groupType + '>';
          runtime.tag?.(lookup,type,'System.Linq.' + type,'IEnumerable<' + groupingType + '>');
        }
        // A projected key's declared type may only become known when the
        // selector runs. Indexing and Contains must use the same key space.
        const declared = keyType ?? groupKeys.get(groups.values().next().value)?.declared;
        const find = (key,hint) => groups.get(canonical(normalized(key),false,
          {declared,type:hint?.boxedType ?? hint?.type}));
        const contains = withCallContext(key => find(key) !== undefined,
          (_,hints,key) => find(key,hints[0]) !== undefined);
        lookups.set(lookup,{groups,find,contains,empty:Object.freeze(typed([],elementTypes.get(groups)))});
        return lookup;
      }
      const sequenceType = groupType && 'IEnumerable<' + groupType + '>';
      const output = result ? context.types?.[2+args.length] ??
        projectionOutput(result,keyType,sequenceType) : groupingType;
      return typed(query(function* (box) {
        const key = {};
        const combine = result && typedLambda(result,{declared:keyType,box:key,output:box},sequenceType);
        for (const members of build(groupingKeys(compare,comparer)).values()) {
          if (combine) Object.assign(key,groupKeys.get(members));
          yield combine ? copyValue(combine(members.Key,members),output) : members;
        }
      }),output);
    }

    function orderingComparer(comparer) {
      if (comparer == null) return;
      if (stringComparerKey(comparer)) return comparer.Compare;
      if (scriptType?.(comparer)) return resolve(comparer,'Compare',{call:true}).get();
      throw new TypeError('Unsupported ordering comparer');
    }

    function order(selector, descending, comparer, previous) {
      requireCallback(selector,'keySelector');
      const compare = orderingComparer(comparer);
      const input = {};
      const clause = { source: previous?.source ?? items, input,
        selector:typedLambda(selector,{declared:element,box:input}), descending, previous, compare };
      const result = query(box => sorted(clause, tick,box));
      ordering.set(result, clause);
      return sizes.derive(typed(result,element),value);
    }

    function transform(callback, filter, outputType = filter ? element : undefined) {
      requireCallback(callback,filter ? 'predicate' : 'selector');
      const preserve = filter || Object.getOwnPropertyDescriptor(callback,resultType)?.value === 'identity';
      const result = typed(query(function* (box) {
        const input = preserve ? box : {};
        const invoke = typedLambda(callback,{declared:element,box:input,output:preserve ? undefined : box},'int');
        let index = 0;
        for (const item of items(input)) {
          const output = callback.length > 1 ? invoke(item, index) : invoke(item);
          if (!filter || output) yield filter ? item : output;
          index++;
        }
      }),outputType);
      // The indexed Select overload (value, index) is an iterator in .NET.
      // Only a one-argument selector over a random-access source can skip
      // earlier elements. Read both the length and the element at use time.
      if (filter || callback.length>1) return result;
      const direct = indexedSource();
      if (!direct) return result;
      return sizes.project(result,value,(i,box)=>{
        tick();
        const input = preserve ? box : {};
        const item = direct(i,input);
        const select = typedLambda(callback,{declared:element,box:input,output:preserve ? undefined : box});
        return copyValue(normalized(select(item)),outputType);
      });
    }

    function cast(filter) {
      const target = underlying(type);
      return typed(query(function* (box) {
        for (const item of values(value,sourceType,box)) {
          if (item == null) {
            if (filter) continue;
            if (type && target === type && (defaultValue(type) != null ||
                ['struct','enum'].includes(lookupType?.(type)?.kind)))
              throw error('NullReferenceException','Cannot unbox null as ' + type);
          } else if (!isType(item,target,underlying(box.type))) {
            if (filter) continue;
            throw error('InvalidCastException','Invalid cast to ' + type);
          }
          yield copyValue(item,type);
        }
      }),type);
    }

    function matching(predicate,box) {
      if (predicate===undefined) return items(box);
      requireCallback(predicate,'predicate');
      box ??= {};
      const test = typedLambda(predicate,{declared:element,box});
      return filtered(test,box);
    }

    function* filtered(test,box) {
      for (const item of items(box)) if (test(item)) yield item;
    }

    function find(predicate, fallback, strict, last = false) {
      let found = false;
      const box = {};
      if (last && predicate===undefined && sizes.indexed.has(value)) {
        const n = sizes.count(value);
        if (n>0) return elementAt(n-1,true);
      }
      for (const item of matching(predicate,box)) {
        if (context.result) context.result.boxedType = box.type;
        if (!last) return item;
        fallback = item;
        found = true;
      }
      if (!found && strict) throw error('InvalidOperationException','Sequence contains no matching element');
      return !found && fallback === undefined ? fallbackValue(box) : fallback;
    }

    function elementAt(index, strict) {
      const box = {};
      for (const item of partition().at(index,box)) {
        if (context.result) context.result.boxedType = box.type;
        return item;
      }
      if (strict) throw error('ArgumentOutOfRangeException','Index out of range');
      return fallbackValue(box);
    }

    function aggregate(operation, selector = identity) {
      const extrema = operation === 'Min' || operation === 'Max';
      let compare;
      if (extrema && typeof selector !== 'function' &&
          (selector != null || simple(context.innerType)==='IComparer')) {
        compare = orderingComparer(selector);
        selector = identity;
      }
      requireCallback(selector,'selector');
      const output = projectionOutput(selector,element);
      const resultType = aggregateType(operation,output);
      if (context.result && output) context.result.type = resultType;
      const input = {};
      const select = selector === identity ? identity : typedLambda(selector,{declared:element,box:input});
      const single = simple(underlying(output)) === 'float';
      const chars = simple(underlying(output)) === 'char' && (operation === 'Sum' || operation === 'Average');
      let decimals = decimalType(output);
      let result = decimals ? decimal(0) : 0, count = 0;
      // String extrema skip null references and return null for an empty
      // sequence. Char uses the same JS storage but is a value type.
      const nullable = output?.endsWith('?') || /^(?:System\.)?Nullable</.test(output) ||
        extrema && simple(underlying(output)) === 'string';
      const width = integerWidth(operation === 'Sum' ? resultType : output);
      let wide = width === 'long' || width === 'ulong' ? width : undefined;
      const checkedInt = operation === 'Sum' && width === 'int';
      function accumulate(item) {
        let number = normalized(select(item));
        // Avoid allocating BigInts for ordinary long values. When either
        // operand or the tentative sum is outside the safe range, recompute
        // from the original operands before checking the 64-bit bounds.
        if (typeof number==='number' && typeof result==='number' && !extrema && !decimals && !single) {
          const next = result + number;
          if (!wide || Number.isSafeInteger(number) && Number.isSafeInteger(next) &&
              (wide!=='ulong' || next>=0)) {
            if (checkedInt && (next < -2147483648 || next > 2147483647))
              throw error('OverflowException','Sum exceeds Int32 range');
            result = next;
            count++;
            return;
          }
        }
        if (number == null && (nullable || extrema && !output)) return;
        if (chars && typeof number === 'string') number = number.charCodeAt(0);
        if (isDecimal(number)) decimals = true;
        else if (typeof number !== 'number' && typeof number !== 'bigint' &&
            !(extrema && typeof number === 'string')) throw new TypeError('Expected numeric sequence');
        else if (decimals) number = decimal(number);
        else if (single) number = Math.fround(number);
        if (extrema) {
          // Double.CompareTo orders NaN before all numeric values.
          const direction = operation === 'Min' ? -1 : 1;
          if (!count || compareOrdered(number,result,compare,tick)*direction > 0) result = number;
        } else if (decimals) {
          result = decimalOp('+',result,number);
        } else if (wide || typeof number === 'bigint') {
          // Widen *before* addition, check each partial sum, and divide only
          // after the exact integral accumulation for Average.
          wide ??= number > 9223372036854775807n ? 'ulong' : 'long';
          if (typeof number === 'number' && !Number.isSafeInteger(number))
            throw new TypeError('Expected exact 64-bit integer');
          result = fit64(BigInt(result) + BigInt(number),wide,true);
        } else {
          result += number;
          if (checkedInt && (result < -2147483648 || result > 2147483647))
            throw error('OverflowException','Sum exceeds Int32 range');
        }
        count++;
      }
      if (selector===identity && !extrema && isArray(value) && !listStates.has(value) &&
          !Object.hasOwn(value,Symbol.for('csharp.dimensions'))) {
        // No callback needs boxing information. Still read each own element
        // exactly once, in order, and stop on the first failure.
        for (let i=0;i<value.length;i++) {
          tick();
          const item = itemAt(value,i);
          accumulate(typeof item==='number' ? item : copyValue(normalized(item),sourceType ?? type));
        }
      } else {
        for (const item of items(selector === identity ? undefined : input)) accumulate(item);
      }
      if (!count && nullable && operation !== 'Sum') return null;
      if (!count && operation !== 'Sum') throw error('InvalidOperationException','Sequence contains no elements');
      // Single aggregates accumulate in Double and round only the final
      // result. Average divides by the number of non-null contributions.
      if (operation === 'Average') result = decimals ? decimalOp('/',result,count) : Number(result) / count;
      return single ? Math.fround(result) : result;
    }

    function join(inner, outerKey, innerKey, project, mode, comparer) {
      if (inner == null) throw error('ArgumentNullException','Missing inner sequence');
      if (!isSequence(inner)) throw new TypeError('Expected inner sequence');
      requireCallback(outerKey,'outerKeySelector');
      requireCallback(innerKey,'innerKeySelector');
      requireCallback(project,'resultSelector');
      const comparison = equality(comparer,runtime);
      const innerType = context.types?.[1] ?? elementOf(inner,context.innerType);
      const grouped = mode === 'group', reversed = mode === 'right';
      // A right join enumerates the right sequence first, buffering the left.
      // The result selector still receives the original argument order.
      const innerItems = box => values(inner,innerType,box);
      const [drive,buffer,key,bufferKey,driveType,bufferType] = reversed
        ? [innerItems,items,innerKey,outerKey,innerType,element]
        : [items,innerItems,outerKey,innerKey,element,innerType];
      const second = grouped && innerType ? 'IEnumerable<'+innerType+'>' : innerType;
      // Join has one TKey for both selectors. If one returns object, box
      // the other key at its original width before comparing in either
      // direction. A long with value 2 must not match a boxed Int32(2).
      const keyType = context.types?.[2] ??
        [projectionOutput(outerKey,element),projectionOutput(innerKey,innerType)]
          .find(type=>['object','dynamic','ValueType'].includes(simple(type)));
      const methods = element && second && isType?.methodGroups?.get(project);
      const output = context.types?.[3] ?? (methods ? isType.groupOutput(methods,[element,second],isType)
        : selectorType(project,element,second));
      return typed(query(function* (box) {
        const left = {}, right = {};
        const driving = reversed ? right : left, buffered = reversed ? left : right;
        const keyHint = {};
        const select = typedLambda(key,{declared:driveType,box:driving,output:keyHint});
        const combine = typedLambda(project,{declared:element,box:left,output:box},
          grouped ? second : {declared:innerType,box:right});
        let groups,empty,matchType;
        const canonical = groupingKeys(comparison,comparer);
        for (const item of drive(driving)) {
          // Don't start the inner iterator until an outer item exists. An
          // ordinary join can stop immediately when there are no usable keys.
          if (!groups) {
            groups = group(buffer,bufferKey,canonical,bufferType,identity,true,keyType);
            matchType = elementTypes.get(groups);
            empty = Object.freeze(typed([],matchType));
          }
          if (mode === 'inner' && !groups.size) return;
          const selected = normalized(select(item));
          if (keyType) keyHint.declared = keyType;
          const matches = groups.get(canonical(selected,false,keyHint)) ?? empty;
          if (grouped) yield combine(item, matches);
          else if (!matches.length && mode !== 'inner') {
            const missing = matchType ? defaultValue(matchType) : null;
            buffered.type = buffered.declared = matchType;
            yield reversed ? combine(missing,item) : combine(item,missing);
          } else for (const match of values(matches,matchType,buffered))
            yield reversed ? combine(match,item) : combine(item,match);
        }
      }),output);
    }

    switch (key) {
      case 'Zip': return zipped({items,values,element,context,typed,query,elementOf,selectorType,typedLambda,copyValue});
      case 'SequenceEqual': return sequenceEqual({runtime,value,items,values,element,context,elementOf,boxedScalar});
      case 'Any': return (predicate) => {
        if (predicate===undefined) {
          const known = sizes.count(value,true);
          if (known!==undefined) return known!==0;
        }
        for (const _ of matching(predicate)) return true;
        return false;
      };
      case 'All': return (predicate) => {
        requireCallback(predicate,'predicate');
        const box = {};
        const test = typedLambda(predicate,{declared:element,box});
        for (const item of items(box)) if (!test(item)) return false;
        return true;
      };
      case 'TryGetNonEnumeratedCount': return out => sizes.tryGet(value,out);
      case 'LongCount': case 'Count': return (predicate) => {
        const ordered = predicate===undefined && ordering.get(value);
        if (predicate === undefined && !(ordered && key==='LongCount')) {
          const known = sizes.count(value,key === 'LongCount',true);
          if (known !== undefined) return known;
        }
        // Count can ask an ordered iterator for its unsorted source count.
        // LongCount enumerates it, so ordering key selectors still run.
        const rows = ordered && key==='Count' ? ordered.source() : matching(predicate);
        let count = 0;
        for (const _ of rows) count++;
        return count;
      };
      case 'Contains': return (other,comparer) => {
        const {equals} = equality(comparer,runtime);
        other = normalized(other);
        const box = {}, hint = context.argument;
        const actual = hint?.boxedType ?? hint?.type;
        for (const item of items(box)) {
          const declared = element ?? box.declared ?? (box.type && 'object');
          if (comparer == null) {
            if (hint && boxedScalar(item,declared,box.type) !== boxedScalar(other,declared,actual)) continue;
            if (equals(item,other)) return true;
          } else if (equals(item,other,{type:declared,boxedType:box.type},{type:declared,boxedType:actual})) return true;
        }
        return false;
      };
      case 'First': return predicate => find(predicate, undefined, true);
      case 'Last': return predicate => find(predicate, undefined, true, true);
      case 'ElementAt': return index => elementAt(index,true);
      case 'ElementAtOrDefault': return index => elementAt(index,false);
      case 'DefaultIfEmpty': return fallback => {
        const snapshot = fallback === undefined ? undefined : copyValue(fallback,element);
        const fallbackType = context.fallbackType;
        return sizes.derive(typed(query(function* (box) {
          let empty = true;
          for (const item of items(box)) {
            empty = false;
            yield item;
          }
          if (empty) {
            box.type = fallbackType ?? element ?? box.declared;
            yield snapshot === undefined ? fallbackValue(box) : copyValue(snapshot,element);
          }
        }),element),value,n=>Math.max(1,n));
      };
      case 'FirstOrDefault': return (predicate, fallback) => typeof predicate === 'function' ?
        find(predicate, fallback) : find(undefined, predicate ?? fallback);
      case 'LastOrDefault': return (predicate, fallback) => typeof predicate === 'function' ?
        find(predicate, fallback, false, true) : find(undefined, predicate ?? fallback, false, true);
      case 'Where': return predicate => transform(predicate, true);
      case 'Select': return selector => {
        const indexType = isType?.methodGroups?.has(selector) && selector.length <= 1 ? undefined : 'int';
        return transform(selector,false,context.types?.[1] ?? projectionOutput(selector,element,indexType));
      };
      case 'SelectMany': return (selector, project) => {
        requireCallback(selector,project===undefined ? 'selector' : 'collectionSelector');
        if (project!==undefined) requireCallback(project,'resultSelector');
        const childType = context.types?.[1] ?? sequenceElement(null,selectorType(selector,element,'int'));
        const output = project ? context.types?.[2] ?? selectorType(project,element,childType) : childType;
        return typed(query(function* (box) {
          const outer = {}, nested = {};
          const select = typedLambda(selector,{declared:element,box:outer},'int');
          let i = 0;
          for (const item of items(outer)) {
            const inner = selector.length > 1 ? select(item, i) : select(item);
            const innerType = childType ?? elementTypes.get(inner) ?? sequenceElement(inner);
            if (project === undefined) yield* values(inner,innerType,box);
            else {
              const combine = typedLambda(project,{declared:element,box:outer,output:box},
                {declared:innerType,box:nested});
              for (const child of values(inner,innerType,nested)) yield combine(item, child);
            }
            i++;
          }
        }),output);
      };
      case 'Join': return (inner, left, right, project, comparer) => join(inner, left, right, project, 'inner', comparer);
      case 'GroupJoin': return (inner, left, right, project, comparer) => join(inner, left, right, project, 'group', comparer);
      case 'LeftJoin': return (inner, left, right, project, comparer) => join(inner, left, right, project, 'left', comparer);
      case 'RightJoin': return (inner, left, right, project, comparer) => join(inner, left, right, project, 'right', comparer);
      case 'Order': return comparer => order(identity, false, comparer);
      case 'OrderDescending': return comparer => order(identity, true, comparer);
      case 'OrderBy': return (selector, comparer) => order(selector, false, comparer);
      case 'OrderByDescending': return (selector, comparer) => order(selector, true, comparer);
      case 'ThenBy': return (selector, comparer) => order(selector, false, comparer, ordering.get(value));
      case 'ThenByDescending': return (selector, comparer) => order(selector, true, comparer, ordering.get(value));
      case 'OfType': return () => cast(true);
      case 'Cast': return () => cast(false);
      case 'GroupBy': return (selector,...args) => grouping(false,selector,args);
      case 'ToLookup': return (selector,...args) => grouping(true,selector,args);
      case 'Skip': case 'Take': return partition()[key];
      case 'SkipLast': case 'TakeLast':
        if (sizes.indexed.has(value)) return count=>partition().suffix(count,key==='TakeLast');
        break;
      case 'Append': case 'Prepend': return item => {
        const snapshot = copyValue(item,element);
        const actual = context.argument?.boxedType ?? context.argument?.type ?? element;
        return sizes.derive(typed(query(function* (box) {
          if (key === 'Append') yield* items(box);
          box.type = actual;
          yield copyValue(snapshot,element);
          if (key === 'Prepend') yield* items(box);
        }),element),value,n=>n+1);
      };
      case 'Reverse': return () => sizes.derive(typed(query(function* (box) {
        const rows = [], input = {};
        for (const item of items(input)) rows.push({item,type:input.type});
        for (let i=rows.length-1;i>=0;i--) {
          box.type = rows[i].type;
          yield rows[i].item;
        }
      }),element),value);
      case 'Concat': return other => sizes.derive(typed(query(function* (box) {
        yield* items(box);
        yield* values(other,element,box);
      }),element),value,(n,read)=>{
        const second = read(other);
        if (second !== undefined) return n+second;
      });
      case 'Sum': return selector => aggregate('Sum', selector);
      case 'Average': return selector => aggregate('Average', selector);
      case 'Min': return selector => aggregate('Min', selector);
      case 'Max': return selector => aggregate('Max', selector);
      case 'ToDictionary': return function ToDictionary(selector, project, comparer) {
        const pairs = typeof selector !== 'function';
        const fields = tupleFields(sourceType);
        const pairSource = fields?.length === 2 || /KeyValuePair</.test(sourceType) || value instanceof Map;
        if (pairs && (arguments.length > 1 || selector === null && (!pairSource || simple(context.innerType)==='Func')))
          requireCallback(selector,'keySelector');
        if (pairs) comparer = selector;
        else if (typeof project !== 'function') {
          if (arguments.length>2 || simple(context.seedType)==='Func')
            requireCallback(project,'elementSelector');
          comparer = project;
          project = identity;
        }
        const dictionary = generic.classes.Dictionary(undefined, comparer);
        const box = {};
        let keyType, valueType;
        if (pairs) {
          keyType = context.types?.[0] ?? fields?.[0]?.type;
          valueType = context.types?.[1] ?? fields?.[1]?.type;
        } else {
          keyType = context.types?.[1] ?? selectorType(selector,element);
          valueType = context.types?.[2] ?? selectorType(project,element);
          selector = typedLambda(selector,{declared:element,box});
          project = typedLambda(project,{declared:element,box});
        }
        for (const item of values(value,sourceType,box)) {
          let key, entry;
          if (!pairs) {
            key = selector(item);
            entry = project(item);
          } else if (isTuple(item) && item.length === 2) {
            key = item[0];
            entry = item[1];
            keyType ??= tupleSlot(item,'Item1')?.type;
            valueType ??= tupleSlot(item,'Item2')?.type;
          } else {
            // Only read Key and Value from CLR pairs or the fresh entries
            // produced by values(Map). Never inspect host lookalikes.
            const types = pairTypes(item);
            if (!types && !(value instanceof Map)) throw new TypeError('Expected key-value pairs');
            key = item.Key;
            entry = item.Value;
            keyType ??= types?.[0];
            valueType ??= types?.[1];
          }
          if (key == null) throw error('ArgumentNullException','Null dictionary key');
          if (dictionary.has(key)) throw error('ArgumentException','Duplicate dictionary key');
          dictionary.set(key,entry,undefined,valueType);
        }
        if (keyType && valueType) {
          const type = 'Dictionary<'+keyType+','+valueType+'>';
          runtime.tag?.(dictionary,type,'System.Collections.Generic.'+type,'Dictionary');
        }
        return dictionary;
      };
      case 'ToHashSet': return (comparer) => {
        const boxed = ['object','dynamic'].includes(simple(element));
        const result = boxed ? generic.objectSetFactory(undefined,comparer) : generic.classes.HashSet(undefined,comparer);
        if (boxed) {
          const box = {};
          for (const item of items(box)) generic.addObject(result,item,box);
        } else for (const item of items()) result.add(item);
        if (element) runtime.tag?.(result, 'HashSet<' + element + '>', 'HashSet');
        return typed(result, element);
      };
      case 'ToList': return () => {
        const box = {}, types = [];
        function* collect() {
          for (const item of items(box)) {
            if (box.type !== element) types.push([index,box.type]);
            index++;
            yield item;
          }
        }
        let index = 0;
        const result = list(collect());
        for (const [i,type] of types) markBox(result,i,type);
        if (element) Object.defineProperty(result,listElementType,{value:element});
        return result;
      };
      case 'ToArray': return () => {
        const result = [], box = {};
        for (const item of items(box)) {
          result.push(item);
          if (box.type !== element) markBox(result,result.length-1,box.type);
        }
        return typed(result,element);
      };
    }
    if (key === 'CountBy' || key === 'AggregateBy')
      return keyedAggregates({runtime,context,items,element,query,typed,typedLambda,selectorType,normalized,groupingKeys,
        pair:generic.classes.KeyValuePair})[key];
    return linqOperator(key,{items,values,query,typed,element,fallbackValue,tick,callTypes:context.types,
      matching,resultBox:()=>context.result,seedType:()=>context.innerType,copyValue,typedLambda,keySet,
      orderingComparer,orderingKey,compareOrdered});
  }

  function generate(count, selector) {
    if (!Number.isInteger(count) || count < 0 || count > 2147483647)
      throw error('ArgumentOutOfRangeException','Invalid count');
    return sizes.record(query(function* () {
      for (let i = 0; i < count; i++) {
        tick();
        yield selector(i);
      }
    }),count,selector);
  }

  function repeat(value,count,type) {
    const snapshot = copyValue(value,type);
    return typed(generate(count,() => copyValue(snapshot,type)),type);
  }

  const Enumerable = {
    Empty: () => [],
    Range(start, count) {
      if (!Number.isInteger(start) || start < -2147483648 || start > 2147483647 ||
          typeof count !== 'number' || start + count - 1 > 2147483647)
        throw error('ArgumentOutOfRangeException','Range exceeds Int32 bounds');
      return typed(generate(count, i => start + i),'int');
    },
    Repeat: (value,count) => repeat(value,count)
  };
  // Qualified calls and using static share the extension implementations.
  // Select between (TSource defaultValue) and (Func<TSource,bool> predicate)
  // without running the supplied delegate, even for an empty source.
  function isPredicate(value,hint,element) {
    const type = hint?.type;
    if (typeof value!=='function' && !(value==null && simple(type)==='Func')) return false;
    const normalized = name => canonical(name).replace(/\bSystem\.(Func|Action)\b/g,'$1');
    if (type && type!=='var' && type!=='dynamic') {
      if (element && normalized(type)===normalized(element)) return false;
      if (simple(type)!=='Func') return false;
      const signature = typeArguments(type);
      if (signature.length!==2 || simple(signature[1])!=='bool') return false;
      // Func<string,bool> is an object default, not a predicate over object.
      return simple(element)!=='object' || simple(signature[0])==='object';
    }
    const fallback = delegateSignature(element,lookupType,hint?.lambdaOwner);
    if (!fallback && !['object','Delegate','MulticastDelegate'].includes(simple(element))) return true;
    const lambda = hint?.lambda;
    if (lambda) {
      if (lambda.params.length!==1) return false;
      if (lambda.types?.[0]) return normalized(lambda.types[0])===normalized(element);
      if (fallback && fallback.args.length!==1) return true;
      const output = projectionType(value,element);
      if (output && simple(output)!=='bool') return false;
      if (fallback && !output && projectionType(value,...fallback.args)) return false;
      // Relational operators on a delegate are invalid. The parameter here
      // belongs to the default delegate, e.g. funcs.FirstOrDefault(x => x > 0).
      const expr = lambda.body?.expr;
      if (fallback && expr?.kind==='binary' && ['<','>','<=','>='].includes(expr.op) &&
          [expr.left,expr.right].some(x=>x.kind==='name' && x.name===lambda.params[0])) return false;
    }
    const methods = isType?.methodGroups?.get(value);
    if (methods) return methods.some(level=>level.methods.some(m=>m.parameters.length===1 &&
      simple(m.result)==='bool' && [normalized(element),'object'].includes(normalized(m.parameters[0].type))));
    return true;
  }

  function trackResult(fn,context,key,offset=0) {
    return withCallContext(fn,(result,hints,...args)=>{
      const previous = context.result, previousFallback = context.fallbackType;
      if (withFallback.has(key) && (!offset || args[0]!=null)) {
        const count = args.length-offset;
        const element = offset ? context.types?.[0] ?? elementOf(args[0],context.receiverType) : context.element;
        const predicate = key!=='DefaultIfEmpty' && (count===2 || count===1 &&
          isPredicate(args[offset],hints[offset],element));
        if (predicate) requireCallback(args[offset],'predicate');
        const index = offset+(predicate ? 1 : 0);
        const hint = hints[index];
        if (hint && ['object','dynamic'].includes(simple(element))) {
          // Box struct defaults at the call site. A previously boxed value
          // retains identity, including on repeated DefaultIfEmpty passes.
          args[index] = copyValue(args[index],hint.type);
          const actual = hint.boxedType ?? hint.type;
          if (key==='DefaultIfEmpty') context.fallbackType = actual;
          // A matching element overwrites this with its own box in find/single.
          else result.boxedType = actual;
        }
        // Move only callable defaults into the unambiguous second slot.
        if (key!=='DefaultIfEmpty' && count===1 && !predicate && typeof args[offset]==='function') {
          args[offset+1] = args[offset];
          args[offset] = undefined;
        }
      }
      context.result = result;
      try { return fn(...args); }
      finally { context.result = previous; context.fallbackType = previousFallback; }
    });
  }
  function staticMethod(key,context) {
    const fn = (source,...args) => {
      if (source == null) throw error('ArgumentNullException','Missing sequence');
      if (!isSequence(source)) throw new TypeError('Expected a sequence');
      return operator(source,context,key)(...args);
    };
    return elementResults.has(key) || aggregates.has(key) || key==='DefaultIfEmpty' ? trackResult(fn,context,key,1) : fn;
  }
  for (const key of extensions) Enumerable[key] = staticMethod(key,{});
  return { globals: { Enumerable: Object.freeze(Enumerable) }, member, index, deconstruct:generic.deconstruct };
}
