import { Thrown } from '../runtime/errors.js';
import { scalarType } from '../runtime/generics.js';
import { equality } from './linq-equality.js';

function fail(Name, Message) {
  throw new Thrown({Name,Message});
}

export function keyedAggregates({runtime,context,items,element,query,typed,selectorType,normalized,pair}) {
  const {typedLambda = f => f,copyValue = v => v,scriptType} = runtime;
  function infer(value) {
    const type = scriptType?.(value);
    return type?.closedName ?? type?.name ?? scalarType(value) ?? 'object';
  }
  function callback(fn,...types) {
    if (fn == null) fail('ArgumentNullException','Missing selector or accumulator');
    if (typeof fn !== 'function') throw new TypeError('Expected a callback');
    return typedLambda(fn,...types);
  }
  function aggregate(count,selector,seed,combine,comparer) {
    const compare = equality(comparer,runtime);
    const keyType = context.types?.[1] ?? selectorType(selector,element);
    const factory = !count && (typeof seed === 'function' ||
      seed == null && /^(?:System\.)?Func</.test(context.seedType));
    const valueType = count ? 'int' : context.types?.[2] ??
      (factory ? selectorType(seed,keyType) : context.seedType ?? infer(seed));
    const select = callback(selector,element);
    const initial = factory ? callback(seed,keyType) : copyValue(seed,valueType);
    const accumulate = !count && callback(combine,valueType,element);
    const pairType = keyType && valueType && 'KeyValuePair<' + keyType + ',' + valueType + '>';
    return typed(query(function* () {
      // One accumulator per key, in first-seen order. A seed selector runs
      // only for a new key and never again for an equal spelling.
      const canonical = compare.keys(), results = new Map();
      for (const item of items()) {
        const selected = normalized(select(item));
        if (selected == null) fail('ArgumentNullException','Null dictionary key');
        const key = canonical(copyValue(selected,keyType));
        if (count) {
          const previous = results.get(key) ?? 0;
          if (previous === 2147483647) fail('OverflowException','Count exceeds Int32');
          results.set(key,previous + 1);
        } else {
          const previous = results.has(key) ? results.get(key) :
            factory ? initial(copyValue(key,keyType)) : initial;
          const next = accumulate(copyValue(previous,valueType),item);
          results.set(key,copyValue(next,valueType));
        }
      }
      for (const [key,value] of results)
        yield pair([keyType ?? infer(key),valueType ?? infer(value)],key,value);
    }),pairType);
  }
  return {
    CountBy: (selector,comparer) => aggregate(true,selector,0,null,comparer),
    AggregateBy: (selector,seed,combine,comparer) => aggregate(false,selector,seed,combine,comparer)
  };
}
