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
      function select(value,insert = true) {
        const key = normalize(value);
        if (first.has(key)) return first.get(key);
        if (insert) first.set(key,value);
        return value;
      }
      select.delete = value => first.delete(normalize(value));
      select.clear = () => first.clear();
      return select;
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
    function hashCode(value) {
      tick();
      const code = value == null ? 0 : hash(value);
      if (!Number.isInteger(code) || (code|0) !== code) throw new TypeError('Expected Int32 hash code');
      return code;
    }
    function select(value,insert = true) {
      const code = hashCode(value);
      const bucket = buckets.get(code);
      if (bucket) for (const other of bucket) if (equals(other,value)) return other;
      if (insert) {
        if (bucket) bucket.push(value);
        else buckets.set(code,[value]);
      }
      return value;
    }
    // A materialized HashSet or Dictionary can remove and then reinsert
    // an equal key, whose new representative must retain its own value.
    select.delete = value => {
      const code = hashCode(value);
      const bucket = buckets.get(code);
      if (!bucket) return;
      const index = bucket.findIndex(item => equals(item, value));
      if (index >= 0) bucket.splice(index, 1);
      if (!bucket.length) buckets.delete(code);
    };
    select.clear = () => buckets.clear();
    return select;
  }};
}
