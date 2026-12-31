import { Thrown } from '../runtime/errors.js';
import { isSequence } from './sequence.js';

function invalid(Message) {
  throw new Thrown({ Name: 'InvalidOperationException', Message });
}

function required(value, name) {
  if (value == null) throw new Thrown({ Name: 'ArgumentNullException', Message: 'Missing ' + name });
  return value;
}

export function linqOperators({
  items, values, query, typed, element, fallbackValue, callTypes, seedType,
  copyValue, typedLambda, keySet
}) {
  function callback(value, ...types) {
    if (typeof required(value, 'callback') !== 'function') throw new TypeError('Expected a callback');
    return typedLambda(value, ...types);
  }

  function single(args, allowDefault) {
    if (args.length > (allowDefault ? 2 : 1)) throw new TypeError('Invalid Single argument count');
    const filtered = args.length && (!allowDefault || args.length === 2 ||
      typeof args[0] === 'function' || /^(?:System\.)?Func</.test(seedType()));
    const predicate = filtered && callback(args[0], element);
    let found = false, result;
    for (const item of items()) {
      if (predicate && !predicate(item)) continue;
      // Stop as soon as the second match is known. Returning or throwing
      // here also disposes a script iterator with a pending finally block.
      if (found) invalid(filtered ? 'Sequence contains more than one matching element' :
        'Sequence contains more than one element');
      found = true;
      result = item;
    }
    if (found) return result;
    if (!allowDefault) invalid(filtered ? 'Sequence contains no matching element' : 'Sequence contains no elements');
    const fallbackIndex = filtered ? 1 : 0;
    return args.length > fallbackIndex ? copyValue(args[fallbackIndex], element) : fallbackValue();
  }

  function Aggregate(...args) {
    if (args.length < 1 || args.length > 3) throw new TypeError('Invalid Aggregate argument count');
    const seeded = args.length > 1;
    const accumulatorType = seeded ? callTypes?.[1] ?? seedType() : element;
    const combine = callback(args[seeded ? 1 : 0], accumulatorType, element);
    const project = args.length === 3 && callback(args[2], accumulatorType);
    let initialized = seeded;
    let result = seeded ? copyValue(args[0], accumulatorType) : undefined;
    for (const item of items()) {
      result = initialized ? copyValue(combine(result, item), accumulatorType) : item;
      initialized = true;
    }
    if (!initialized) invalid('Sequence contains no elements');
    return project ? project(result) : result;
  }

  function combineSets(other, comparer, intersect) {
    if (!isSequence(required(other, 'second sequence'))) throw new TypeError('Expected a sequence');
    // Validate the comparer now, but keep the mutable set local to each
    // enumeration, including two overlapping enumerators of the same query.
    keySet(comparer, element);
    return typed(query(function* () {
      const seen = keySet(comparer, element);
      if (intersect) {
        for (const item of values(other, element)) seen.add(item);
        for (const item of items()) if (seen.delete(item)) yield item;
      } else {
        for (const item of items()) if (seen.add(item)) yield item;
        for (const item of values(other, element)) if (seen.add(item)) yield item;
      }
    }), element);
  }

  return {
    Single: (...args) => single(args, false),
    SingleOrDefault: (...args) => single(args, true),
    Aggregate,
    Union: (other, comparer) => combineSets(other, comparer, false),
    Intersect: (other, comparer) => combineSets(other, comparer, true)
  };
}
