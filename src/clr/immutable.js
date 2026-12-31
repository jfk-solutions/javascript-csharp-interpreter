import { collections } from './collections.js';
import { deferred, isSequence, iterate, read } from './sequence.js';
import { stringComparerKey } from './system/strings.js';
import { simple, typeArguments } from '../runtime/types.js';
import { withCallContext } from '../runtime/host.js';
import { Thrown } from '../runtime/errors.js';
import { equality } from './linq-equality.js';
import { pairTypes } from './key-value-pair.js';

// Expose an enumerable facade. The underlying map never reaches the script's
// normal dictionary indexer, which would otherwise grant write access.
export function immutable(context) {
  const { tick, defaultValue = () => null } = context;
  const generic = collections(context);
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
    if (!data) return;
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
  }
  return {globals: {ImmutableDictionary}, member, index};
}
