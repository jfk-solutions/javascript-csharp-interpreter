import { collections } from './collections.js';
import { deferred, isSequence, iterate, method, read } from './sequence.js';
import { stringComparerKey } from './system/strings.js';
import { typeArguments } from '../runtime/types.js';
import { pairTypes } from './key-value-pair.js';

// Expose an enumerable facade. The underlying map never reaches the script's
// normal dictionary indexer, which would otherwise grant write access.
export function immutable(context) {
  const { tick, defaultValue = () => null } = context;
  const generic = collections(context);
  const tables = new WeakMap();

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
      if (table.has(Key) && table.get(Key) !== Value) throw new Error('Duplicate dictionary key');
      table.set(Key, Value);
    }
    const result = deferred(function* () {
      for (const pair of iterate(table,tick))
        yield generic.classes.KeyValuePair([keyType ?? 'object',valueType ?? 'object'],pair.Key,pair.Value);
    });
    if (keyType && valueType) context.tag?.(result,'ImmutableDictionary<'+keyType+','+valueType+'>','ImmutableDictionary');
    tables.set(result, {table, valueType});
    return result;
  }

  function create(args, [keyType,valueType] = []) {
    if (args.length === 1) return createRange(args[0], undefined, valueType,keyType);
    if (args.length === 2 && stringComparerKey(args[0])) return createRange(args[1], args[0], valueType,keyType);
    throw new TypeError('Expected an optional key comparer and a sequence');
  }

  function lookup(value, key, fallback) {
    const data = tables.get(value);
    if (!data) throw new TypeError('Expected an immutable dictionary');
    if (data.table.has(key)) return data.table.get(key);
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
    return {type:data.valueType,get() {
      if (!data.table.has(key)) throw new Error('Missing dictionary key');
      return data.table.get(key);
    }};
  }
  function member(value, key, options = {}) {
    if (options.index) return index(value,key);
    const data = tables.get(value);
    if (data) {
      const {table} = data;
      if (key === 'GetValueOrDefault') return {result:data.valueType,...read((k, fallback) => lookup(value, k, fallback))};
      if (['Count', 'Keys', 'Values', 'ContainsKey', 'TryGetValue'].includes(key))
        return generic.member(table,key,data.valueType ?
          {...options,receiverType:'Dictionary<object,'+data.valueType+'>'} : options);
    }
    if (value === ImmutableDictionary && key === 'CreateRange')
      return read((...args) => create(args, options.types));
    if (key === 'ToImmutableDictionary' && isSequence(value))
      return read(comparer => createRange(value, comparer, typeArguments(options.receiverType ?? '')[1]));
  }
  return {globals: {ImmutableDictionary}, member, index};
}
