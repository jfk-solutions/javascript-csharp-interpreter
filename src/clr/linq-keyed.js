import { Thrown } from '../runtime/errors.js';
import { scalarType } from '../runtime/generics.js';
import { equality } from './linq-equality.js';
import { entryBoxes, pairTypes } from './key-value-pair.js';

function fail(Name, Message) {
  throw new Thrown({Name,Message});
}

export function keyedAggregates({runtime,context,items,element,query,typed,typedLambda,selectorType,normalized,groupingKeys,pair}) {
  const {copyValue = v => v,scriptType} = runtime;
  function infer(value) {
    const type = scriptType?.(value);
    return type?.closedName ?? type?.name ?? scalarType(value) ?? 'object';
  }
  function validate(fn) {
    if (fn == null) fail('ArgumentNullException','Missing selector or accumulator');
    if (typeof fn !== 'function') throw new TypeError('Expected a callback');
  }
  function aggregate(count,selector,seed,combine,comparer) {
    const compare = equality(comparer,runtime);
    const keyType = context.types?.[1] ?? selectorType(selector,element);
    const factory = !count && (typeof seed === 'function' ||
      seed == null && /^(?:System\.)?Func</.test(context.seedType));
    const valueType = count ? 'int' : context.types?.[2] ??
      (factory ? selectorType(seed,keyType) : context.seedType ?? infer(seed));
    validate(selector);
    if (factory) validate(seed);
    if (!count) validate(combine);
    const snapshot = factory ? undefined : copyValue(seed,valueType);
    const seedBox = context.seedBox ?? context.seedType;
    const pairType = keyType && valueType && 'KeyValuePair<' + keyType + ',' + valueType + '>';
    return typed(query(function* () {
      // One accumulator per key, in first-seen order. A seed selector runs
      // only for a new key and never again for an equal spelling.
      const canonical = groupingKeys(compare,comparer), results = new Map();
      const input = {}, keyHint = {}, previous = {}, output = {};
      const select = typedLambda(selector,{declared:element,box:input,output:keyHint});
      const initial = factory && typedLambda(seed,{declared:keyType,box:keyHint,output:previous});
      const accumulate = !count && typedLambda(combine,{declared:valueType,box:previous,output},
        {declared:element,box:input});
      for (const item of items(input)) {
        const selected = normalized(select(item));
        if (selected == null) fail('ArgumentNullException','Null dictionary key');
        keyHint.declared = keyType ?? keyHint.declared;
        const key = copyValue(selected,keyHint.declared);
        const token = canonical(key,true,keyHint);
        // A comparer may use an opaque token. Retain the first actual key
        // and its box separately from the evolving accumulator.
        let row = results.get(token);
        if (!row) {
          const value = factory ? initial(copyValue(key,keyHint.declared)) : snapshot;
          row = {key,keyBox:keyHint.type,value,valueBox:factory ? previous.type : seedBox};
          results.set(token,row);
        }
        if (count) {
          if (row.value === 2147483647) fail('OverflowException','Count exceeds Int32');
          row.value++;
        } else {
          previous.type = row.valueBox;
          const next = accumulate(copyValue(row.value,valueType),item);
          row.value = copyValue(next,valueType);
          row.valueBox = output.type;
        }
      }
      for (const {key,value,keyBox,valueBox} of results.values()) {
        const entry = pair([keyType ?? infer(key),valueType ?? infer(value)],key,value);
        const [k,v] = pairTypes(entry);
        if (k === 'object' || v === 'object')
          entryBoxes.set(entry,{Key:k === 'object' ? keyBox : undefined,Value:v === 'object' ? valueBox : undefined});
        yield entry;
      }
    }),pairType);
  }
  return {
    CountBy: (selector,comparer) => aggregate(true,selector,0,null,comparer),
    AggregateBy: (selector,seed,combine,comparer) => aggregate(false,selector,seed,combine,comparer)
  };
}
