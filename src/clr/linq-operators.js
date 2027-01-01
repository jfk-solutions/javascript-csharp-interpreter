import { Thrown } from '../runtime/errors.js';
import { isSequence } from './sequence.js';
import { markBox } from '../runtime/boxing.js';
import { makeTuple } from '../runtime/tuples.js';

function invalid(Message) {
  throw new Thrown({ Name: 'InvalidOperationException', Message });
}

function required(value, name) {
  if (value == null) throw new Thrown({ Name: 'ArgumentNullException', Message: 'Missing ' + name });
  return value;
}

export const operatorNames = [
  'Single','SingleOrDefault','Aggregate','Chunk','Index','Shuffle','DistinctBy','ExceptBy','IntersectBy','UnionBy',
  'MinBy','MaxBy','SkipWhile','TakeWhile','SkipLast','TakeLast','Union','Intersect','Distinct','Except'
];

export const indexedType = element => '(int Index,' + (element ?? 'object') + ' Item)';

export function linqOperator(key,{
  items, values, query, typed, element, fallbackValue, callTypes, seedType, matching, resultBox, tick,
  copyValue, typedLambda, keySet, orderingComparer, orderingKey, compareOrdered
}) {
  function callback(value, ...types) {
    if (typeof required(value, 'callback') !== 'function') throw new TypeError('Expected a callback');
    return typedLambda(value, ...types);
  }

  function single(args, allowDefault) {
    if (args.length > (allowDefault ? 2 : 1)) throw new TypeError('Invalid Single argument count');
    // Callable defaults arrive as (undefined, defaultValue). Only the first
    // slot is ever a predicate. matching handles predicate validation.
    const filtered = args.length && (!allowDefault || typeof args[0]==='function');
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
    const fallbackIndex = filtered || args.length===2 ? 1 : 0;
    return args.length > fallbackIndex ? copyValue(args[fallbackIndex], element) : fallbackValue(box);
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

  function combineSets(operation,other,comparer,selector) {
    if (operation !== 'distinct' && !isSequence(required(other, 'second sequence')))
      throw new TypeError('Expected a sequence');
    const projected = arguments.length === 4;
    if (projected && typeof required(selector,'callback') !== 'function')
      throw new TypeError('Expected a callback');
    const keyType = projected ? callTypes?.[1] : element;
    const createSet = keySet(comparer,keyType);
    return typed(query(function* (box) {
      const seen = createSet();
      const keyBox = projected ? {} : box;
      const select = projected && typedLambda(selector,{declared:element,box,output:keyBox});
      // ExceptBy and IntersectBy take a second sequence of keys. UnionBy
      // takes actual elements and must not enumerate them before the first.
      if (operation === 'except' || operation === 'intersect')
        for (const key of values(other,keyType,box)) seen.add(key,box);
      for (const item of items(box)) {
        const key = select ? select(item) : item;
        if (operation === 'intersect' ? seen.delete(key,keyBox) : seen.add(key,keyBox)) yield item;
      }
      if (operation === 'union')
        for (const item of values(other,element,box))
          if (seen.add(select ? select(item) : item,keyBox)) yield item;
    }),element);
  }

  function extremum(selector, comparer, direction) {
    const select = callback(selector,element), compare = orderingComparer(comparer);
    let found = false, best, bestKey;
    for (const item of items()) {
      const key = orderingKey(select(item),compare,tick);
      // Keep the first item on ties, including the all-null case. Otherwise
      // both MinBy and MaxBy prefer a non-null key over a null one.
      if (!found || key != null && (bestKey == null || direction * compareOrdered(key,bestKey,compare,tick) > 0)) {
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

  function Index() {
    if (arguments.length) throw new TypeError('Invalid Index argument count');
    return typed(query(function* () {
      let index = 0;
      const box = {};
      for (const item of items(box)) {
        if (index > 2147483647)
          throw new Thrown({Name:'OverflowException',Message:'Index exceeds Int32 bounds'});
        yield makeTuple([index++,item],[
          {name:'Index',type:'int'},
          {name:'Item',type:element ?? 'object',boxedType:box.type !== element ? box.type : undefined}
        ],copyValue);
      }
    }),indexedType(element));
  }

  function Shuffle() {
    if (arguments.length) throw new TypeError('Invalid Shuffle argument count');
    return typed(query(function* (box) {
      const pool = [], input = {};
      for (const item of items(input)) {
        if (pool.length === 2147483647)
          throw new Thrown({Name:'OverflowException',Message:'Sequence exceeds Int32 bounds'});
        pool.push({item,type:input.type});
      }
      // Draw without replacement. Keep each boxed type with its value, and
      // shuffle only as far as the consumer advances this enumeration.
      while (pool.length) {
        tick();
        const index = Math.floor(Math.random() * pool.length);
        const row = pool[index];
        pool[index] = pool[pool.length - 1];
        pool.pop();
        box.type = row.type;
        yield row.item;
      }
    }),element);
  }

  function prefix(predicate,take) {
    if (typeof required(predicate,'callback') !== 'function') throw new TypeError('Expected a callback');
    return typed(query(function* (box) {
      // The declared element can be object. Bind each enumeration's current
      // boxed type so equal JS values (1, 1L, 1U) remain distinguishable.
      const test = typedLambda(predicate,{declared:element,box},'int');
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
    case 'Index': return Index;
    case 'Shuffle': return Shuffle;
    case 'DistinctBy': return (selector,comparer) => combineSets('distinct',null,comparer,selector);
    case 'ExceptBy': return (keys,selector,comparer) => combineSets('except',keys,comparer,selector);
    case 'IntersectBy': return (keys,selector,comparer) => combineSets('intersect',keys,comparer,selector);
    case 'UnionBy': return (other,selector,comparer) => combineSets('union',other,comparer,selector);
    case 'MinBy': return (selector,comparer) => extremum(selector,comparer,-1);
    case 'MaxBy': return (selector,comparer) => extremum(selector,comparer,1);
    case 'SkipWhile': return predicate => prefix(predicate,false);
    case 'TakeWhile': return predicate => prefix(predicate,true);
    case 'SkipLast': return count => suffix(count,false);
    case 'TakeLast': return count => suffix(count,true);
    case 'Distinct': return comparer => combineSets('distinct',null,comparer);
    case 'Except': return (other,comparer) => combineSets('except',other,comparer);
    case 'Union': return (other,comparer) => combineSets('union',other,comparer);
    case 'Intersect': return (other,comparer) => combineSets('intersect',other,comparer);
  }
}
