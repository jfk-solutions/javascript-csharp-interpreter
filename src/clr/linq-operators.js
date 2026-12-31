import { Thrown } from '../runtime/errors.js';
import { isSequence } from './sequence.js';
import { markBox } from '../runtime/boxing.js';

function invalid(Message) {
  throw new Thrown({ Name: 'InvalidOperationException', Message });
}

function required(value, name) {
  if (value == null) throw new Thrown({ Name: 'ArgumentNullException', Message: 'Missing ' + name });
  return value;
}

export const operatorNames = [
  'Single','SingleOrDefault','Aggregate','Chunk','DistinctBy','ExceptBy','IntersectBy','UnionBy',
  'MinBy','MaxBy','SkipWhile','TakeWhile','SkipLast','TakeLast','Union','Intersect'
];

export function linqOperator(key,{
  items, values, query, typed, element, fallbackValue, callTypes, seedType, matching, resultBox,
  copyValue, typedLambda, keySet, orderingComparer, orderingKey, compareOrdered
}) {
  function callback(value, ...types) {
    if (typeof required(value, 'callback') !== 'function') throw new TypeError('Expected a callback');
    return typedLambda(value, ...types);
  }

  function single(args, allowDefault) {
    if (args.length > (allowDefault ? 2 : 1)) throw new TypeError('Invalid Single argument count');
    const filtered = args.length && (!allowDefault || args.length === 2 ||
      typeof args[0] === 'function' || /^(?:System\.)?Func</.test(seedType()));
    if (filtered && typeof required(args[0],'callback') !== 'function')
      throw new TypeError('Expected a callback');
    let found = false, result;
    const box = {};
    for (const item of matching(filtered ? args[0] : undefined,box)) {
      const output = resultBox();
      if (output) output.boxedType = box.type;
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
    return typed(query(function* (box) {
      const seen = keySet(comparer, element);
      if (intersect) {
        for (const item of values(other, element)) seen.add(item);
        for (const item of items(box)) if (seen.delete(item)) yield item;
      } else {
        for (const item of items(box)) if (seen.add(item)) yield item;
        for (const item of values(other, element, box)) if (seen.add(item)) yield item;
      }
    }), element);
  }

  function byKey(operation, other, selector, comparer) {
    if (operation !== 'distinct' && !isSequence(required(other, 'second sequence')))
      throw new TypeError('Expected a sequence');
    const select = callback(selector,element);
    const keyType = callTypes?.[1];
    keySet(comparer,keyType);
    return typed(query(function* (box) {
      const seen = keySet(comparer,keyType);
      // ExceptBy and IntersectBy take a second sequence of keys. UnionBy
      // takes actual elements and must not enumerate them before the first.
      if (operation === 'except' || operation === 'intersect')
        for (const key of values(other,keyType)) seen.add(key);
      for (const item of items(box)) {
        const key = select(item);
        if (operation === 'intersect' ? seen.delete(key) : seen.add(key)) yield item;
      }
      if (operation === 'union')
        for (const item of values(other,element,box)) if (seen.add(select(item))) yield item;
    }),element);
  }

  function extremum(selector, comparer, direction) {
    const select = callback(selector,element), compare = orderingComparer(comparer);
    let found = false, best, bestKey;
    for (const item of items()) {
      const key = orderingKey(select(item),compare);
      // Keep the first item on ties, including the all-null case. Otherwise
      // both MinBy and MaxBy prefer a non-null key over a null one.
      if (!found || key != null && (bestKey == null || direction * compareOrdered(key,bestKey,compare) > 0)) {
        found = true;
        best = item;
        bestKey = key;
      }
    }
    if (found) return best;
    if (fallbackValue() == null) return null;
    invalid('Sequence contains no elements');
  }

  function Chunk(size) {
    if (!Number.isInteger(size) || size <= 0 || size > 2147483647)
      throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid chunk size'});
    return typed(query(function* () {
      let chunk = [];
      const box = {};
      for (const item of items(box)) {
        chunk.push(item);
        if (box.type !== element) markBox(chunk,chunk.length-1,box.type);
        if (chunk.length === size) {
          yield typed(chunk,element);
          chunk = [];
        }
      }
      if (chunk.length) yield typed(chunk,element);
    }),element && element + '[]');
  }

  function prefix(predicate,take) {
    const test = callback(predicate,element,'int');
    return typed(query(function* (box) {
      let index = 0, testing = true;
      for (const item of items(box)) {
        if (testing) {
          testing = predicate.length > 1 ? test(item,index) : test(item);
          index++;
          if (take && !testing) return;
          if (!take && testing) continue;
        }
        yield item;
      }
    }),element);
  }

  function suffix(count,take) {
    if (!Number.isInteger(count) || count < -2147483648 || count > 2147483647)
      throw new TypeError('Expected Int32 count');
    return typed(query(function* (box) {
      if (count <= 0) {
        if (!take) yield* items(box);
        return;
      }
      // Grow only as data arrives. A large count must not allocate a huge
      // array for a short source.
      const ring = [], hints = [], current = {};
      let next = 0;
      for (const item of items(current)) {
        if (ring.length === count && !take) {
          box.type = hints[next];
          yield ring[next];
        }
        ring[next] = item;
        hints[next] = current.type;
        next = (next + 1) % count;
      }
      if (take) for (let i=0; i<ring.length; i++) {
        const index = (next+i) % ring.length;
        box.type = hints[index];
        yield ring[index];
      }
    }),element);
  }

  switch (key) {
    case 'Single': return (...args) => single(args, false);
    case 'SingleOrDefault': return (...args) => single(args, true);
    case 'Aggregate': return Aggregate;
    case 'Chunk': return Chunk;
    case 'DistinctBy': return (selector,comparer) => byKey('distinct',null,selector,comparer);
    case 'ExceptBy': return (keys,selector,comparer) => byKey('except',keys,selector,comparer);
    case 'IntersectBy': return (keys,selector,comparer) => byKey('intersect',keys,selector,comparer);
    case 'UnionBy': return (other,selector,comparer) => byKey('union',other,selector,comparer);
    case 'MinBy': return (selector,comparer) => extremum(selector,comparer,-1);
    case 'MaxBy': return (selector,comparer) => extremum(selector,comparer,1);
    case 'SkipWhile': return predicate => prefix(predicate,false);
    case 'TakeWhile': return predicate => prefix(predicate,true);
    case 'SkipLast': return count => suffix(count,false);
    case 'TakeLast': return count => suffix(count,true);
    case 'Union': return (other, comparer) => combineSets(other, comparer, false);
    case 'Intersect': return (other, comparer) => combineSets(other, comparer, true);
  }
}
