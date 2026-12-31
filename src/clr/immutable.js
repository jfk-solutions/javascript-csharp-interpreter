import { collections } from './collections.js';
import { deferred, isSequence, iterate, method, read } from './sequence.js';
import { stringComparerKey } from './system/strings.js';
import { typeArguments } from '../runtime/types.js';

// Expose an enumerable facade. The underlying map never reaches the script's
// normal dictionary indexer, which would otherwise grant write access.
export function immutable(context) {
  const { tick, defaultValue = () => null } = context;
  const generic = collections(context);
  const tables = new WeakMap();

  function createRange(source, comparer, valueType) {
    const table = generic.classes.Dictionary(comparer);
    for (const pair of iterate(source, tick)) {
      if (pair == null || !Object.hasOwn(pair, 'Key') || !Object.hasOwn(pair, 'Value'))
        throw new TypeError('Expected key-value pairs');
      const { Key, Value } = pair;
      if (table.has(Key) && table.get(Key) !== Value) throw new Error('Duplicate dictionary key');
      table.set(Key, Value);
    }
    const result = deferred(() => iterate(table, tick));
    tables.set(result, {table, valueType});
    return result;
  }

  function create(args, valueType) {
    if (args.length === 1) return createRange(args[0], undefined, valueType);
    if (args.length === 2 && stringComparerKey(args[0])) return createRange(args[1], args[0], valueType);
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
  function member(value, key, options = {}) {
    const data = tables.get(value);
    if (data) {
      const {table} = data;
      if (options.index) return {get() {
        if (!table.has(key)) throw new Error('Missing dictionary key');
        return table.get(key);
      }};
      if (key === 'GetValueOrDefault') return read((k, fallback) => lookup(value, k, fallback));
      if (['Count', 'Keys', 'Values', 'ContainsKey', 'TryGetValue'].includes(key))
        return generic.member(table, key, options);
    }
    if (value === ImmutableDictionary && key === 'CreateRange')
      return read((...args) => create(args, options.types?.[1]));
    if (key === 'ToImmutableDictionary' && isSequence(value))
      return read(comparer => createRange(value, comparer, typeArguments(options.receiverType ?? '')[1]));
  }
  return {globals: {ImmutableDictionary}, member};
}
