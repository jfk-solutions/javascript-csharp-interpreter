import { collections, list } from './collections.js';
import { integer, isSequence, iterate, method } from './sequence.js';

const identity = item => item;
const ordering = new WeakMap();

function order(sequence, selector, descending, tick, previous) {
  const directions = [...(previous?.directions ?? []), descending];
  const rows = Array.from(sequence, (item, index) => {
    const key = selector(item);
    if (key != null && !['string','number','boolean'].includes(typeof key))
      throw new TypeError('Expected a scalar ordering key');
    const keys = previous ? previous.rows[index].keys.slice() : [];
    keys.push(key);
    return { item, keys };
  });
  rows.sort((a, b) => {
    for (let i = 0; i < directions.length; i++) {
      tick();
      const x = a.keys[i], y = b.keys[i];
      if (x === y) continue;
      const delta = x == null ? -1 : y == null ? 1 : x < y ? -1 : 1;
      return directions[i] ? -delta : delta;
    }
    return 0;
  });
  const result = rows.map(row => row.item);
  ordering.set(result, { rows, directions });
  return result;
}

function group(items, selector, project = identity) {
  const groups = new Map();
  for (const item of items) {
    const key = selector(item);
    if (!groups.has(key)) {
      const values = [];
      Object.defineProperty(values, 'Key', { value: key });
      groups.set(key, values);
    }
    groups.get(key).push(project(item));
  }
  return groups;
}

function* flatten(value, tick, rank) {
  for (const item of iterate(value, tick)) {
    if (rank > 1) yield* flatten(item, tick, rank - 1);
    else yield item;
  }
}

// Materialize each stage to keep callbacks inside the current execution budget.
export function linq({ tick, isType }) {
  const generic = collections({ tick });
  function member(value, key, context = {}) {
    if (!isSequence(value)) return;
    const instance = generic.member(value, key, context);
    if (instance) return instance;
    const items = () => flatten(value, tick, value[Symbol.for('csharp.dimensions')]?.length ?? 1);
    const type = context.types?.[0];

    function transform(callback, filter) {
      const result = [];
      let index = 0;
      for (const item of items()) {
        const output = callback.length > 1 ? callback(item, index) : callback(item);
        if (!filter || output) result.push(filter ? item : output);
        index++;
      }
      return result;
    }

    function first(predicate, fallback, strict) {
      for (const item of items()) if (!predicate || predicate(item)) return item;
      if (strict) throw new Error('Sequence contains no matching element');
      return fallback;
    }

    function aggregate(operation, selector = identity) {
      let result = 0, count = 0;
      for (const item of items()) {
        const number = selector(item);
        if (typeof number !== 'number') throw new TypeError('Expected numeric sequence');
        if (operation === 'Min') result = count ? Math.min(result, number) : number;
        else if (operation === 'Max') result = count ? Math.max(result, number) : number;
        else result += number;
        count++;
      }
      if (!count && operation !== 'Sum') throw new Error('Sequence contains no elements');
      return operation === 'Average' ? result / count : result;
    }

    function except(other) {
      const seen = new Set(iterate(other, tick)), result = [];
      for (const item of items()) {
        if (seen.has(item)) continue;
        seen.add(item);
        result.push(item);
      }
      return result;
    }

    function join(inner, outerKey, innerKey, project, grouped) {
      const groups = group(iterate(inner, tick), innerKey), result = [];
      for (const item of items()) {
        const key = outerKey(item);
        const matches = key == null ? [] : groups.get(key) ?? [];
        if (grouped) result.push(project(item, matches));
        else for (const match of iterate(matches, tick)) result.push(project(item, match));
      }
      return result;
    }

    return method({
      Any(predicate) {
        for (const item of items()) if (!predicate || predicate(item)) return true;
        return false;
      },
      All(predicate) {
        for (const item of items()) if (!predicate(item)) return false;
        return true;
      },
      Count(predicate) {
        let count = 0;
        for (const item of items()) if (!predicate || predicate(item)) count++;
        return count;
      },
      Contains(other) {
        for (const item of items()) if (item === other) return true;
        return false;
      },
      First: predicate => first(predicate, undefined, true),
      DefaultIfEmpty(fallback = null) {
        const values = Array.from(items());
        return values.length ? values : [fallback];
      },
      FirstOrDefault: (predicate, fallback = null) => typeof predicate === 'function' ?
        first(predicate, fallback) : first(undefined, predicate ?? fallback),
      Where: predicate => transform(predicate, true),
      Select: selector => transform(selector, false),
      SelectMany(selector, project = (_, item) => item) {
        const result = [];
        let i = 0;
        for (const item of items()) {
          const inner = selector.length > 1 ? selector(item, i) : selector(item);
          for (const child of iterate(inner, tick)) result.push(project(item, child));
          i++;
        }
        return result;
      },
      Join: (inner, left, right, project) => join(inner, left, right, project, false),
      GroupJoin: (inner, left, right, project) => join(inner, left, right, project, true),
      OrderBy: selector => order(items(), selector, false, tick),
      OrderByDescending: selector => order(items(), selector, true, tick),
      ThenBy: selector => order(items(), selector, false, tick, ordering.get(value)),
      ThenByDescending: selector => order(items(), selector, true, tick, ordering.get(value)),
      OfType: () => transform(item => item != null && isType(item, type), true),
      Cast: () => transform(item => {
        if (item != null && !isType(item, type)) throw new TypeError('Invalid cast to ' + type);
        return item;
      }, false),
      GroupBy: (selector, project) => Array.from(group(items(), selector, project).values()),
      Skip(count) {
        if (!Number.isSafeInteger(count)) throw new TypeError('Invalid count');
        return transform((item, index) => index >= count, true);
      },
      Take(count) {
        if (!Number.isSafeInteger(count)) throw new TypeError('Invalid count');
        const result = [];
        if (count > 0) for (const item of items()) {
          result.push(item);
          if (result.length === count) break;
        }
        return result;
      },
      Distinct: () => except([]),
      Except: except,
      Concat: other => [...items(), ...iterate(other, tick)],
      Sum: selector => aggregate('Sum', selector),
      Average: selector => aggregate('Average', selector),
      Min: selector => aggregate('Min', selector),
      Max: selector => aggregate('Max', selector),
      ToList: () => list(items()),
      ToArray: () => Array.from(items())
    }, key);
  }

  function generate(count, selector) {
    integer(count);
    const result = [];
    for (let i = 0; i < count; i++) {
      tick();
      result.push(selector(i));
    }
    return result;
  }

  const Enumerable = {
    Empty: () => [],
    Range(start, count) {
      if (!Number.isSafeInteger(start)) throw new TypeError('Invalid starting number');
      return generate(count, i => start + i);
    },
    Repeat: (value, count) => generate(count, () => value)
  };
  return { globals: { Enumerable }, member };
}
