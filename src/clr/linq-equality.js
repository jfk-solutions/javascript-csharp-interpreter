import { makeKeySelector } from '../runtime/keys.js';
import { stringComparerKey } from './system/strings.js';

// Validate the comparer at construction, but create a new lookup for every
// enumeration. No member of an arbitrary host object is inspected here.
export function equality(comparer, {tick,structKey,scriptType,isType,member}) {
  if (comparer == null) {
    const keys = () => makeKeySelector(tick,structKey);
    return {keys, equals(a,b) {
      if (a === b || Number.isNaN(a) && Number.isNaN(b)) return true;
      if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') return false;
      const key = keys();
      return key(a) === key(b,false);
    }};
  }
  const normalize = stringComparerKey(comparer);
  if (normalize) return {
    equals: comparer.Equals,
    keys() {
      const first = new Map();
      return (value,insert = true) => {
        const key = normalize(value);
        if (first.has(key)) return first.get(key);
        if (insert) first.set(key,value);
        return value;
      };
    }
  };
  if (!scriptType?.(comparer) || !isType(comparer,'IEqualityComparer'))
    throw new TypeError('Unsupported equality comparer');
  const call = name => member(comparer,name,{call:true,optional:true})?.get();
  const compare = call('Equals'), hash = call('GetHashCode');
  if (typeof compare !== 'function' || typeof hash !== 'function')
    throw new TypeError('Unsupported equality comparer');
  function equals(a,b) {
    tick();
    const result = compare(a,b);
    if (typeof result !== 'boolean') throw new TypeError('Expected boolean comparer result');
    return result;
  }
  return {equals, keys() {
    const buckets = new Map();
    return (value,insert = true) => {
      tick();
      const code = value == null ? 0 : hash(value);
      if (!Number.isInteger(code) || (code|0) !== code) throw new TypeError('Expected Int32 hash code');
      const bucket = buckets.get(code);
      if (bucket) for (const other of bucket) if (equals(other,value)) return other;
      if (insert) {
        if (bucket) bucket.push(value);
        else buckets.set(code,[value]);
      }
      return value;
    };
  }};
}
