import { makeKeySelector } from '../runtime/keys.js';
import { stringComparerKey } from './system/strings.js';

// Validate the comparer at construction, but create a new lookup for every
// enumeration. No member of an arbitrary host object is inspected here.
export function equality(comparer, {tick,structKey,scriptType,isType,member,call:invoke}) {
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
  function apply(fn,args,hints) {
    if (!invoke || !hints) return fn(...args);
    Object.defineProperty(args,Symbol.for('csharp.hints'),{value:hints});
    return invoke(fn,args);
  }
  function equals(a,b,left,right) {
    tick();
    const result = apply(compare,[a,b],left || right ? [left,right] : undefined);
    if (typeof result !== 'boolean') throw new TypeError('Expected boolean comparer result');
    return result;
  }
  function keys(typed,mutable = false) {
    const buckets = new Map();
    function hashCode(value,hint) {
      tick();
      const code = value == null ? 0 : apply(hash,[value],hint && [hint]);
      if (!Number.isInteger(code) || (code|0) !== code) throw new TypeError('Expected Int32 hash code');
      return code;
    }
    function select(value,insert = true,box) {
      // LINQ snapshots each incoming slot. Equal JS primitives may be unequal
      // to the script comparer, so use the bucket entry itself as a token.
      const hint = typed && box ? {type:box.declared,boxedType:box.type} : undefined;
      const code = hashCode(value,hint);
      const bucket = buckets.get(code);
      if (bucket) for (const other of bucket) {
        if (typed ? equals(other.value,value,other.hint,hint) : equals(other,value)) return other;
      }
      const entry = mutable ? {value,hint,code} : typed ? {value,hint} : value;
      if (insert) {
        if (mutable) {
          if (bucket) bucket.add(entry);
          else buckets.set(code,new Set([entry]));
        } else if (bucket) bucket.push(entry);
        else buckets.set(code,[entry]);
      }
      return entry;
    }
    if (mutable) {
      // The collection already resolved the key. Removal must not invoke
      // user-supplied GetHashCode or Equals again after changing the table.
      select.drop = entry => {
        const bucket = buckets.get(entry.code);
        if (bucket?.delete(entry) && !bucket.size) buckets.delete(entry.code);
      };
      select.clear = () => buckets.clear();
    }
    if (typed) return select;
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
  }
  return {equals,keys:()=>keys(false),typedKeys:()=>keys(true),mutableKeys:()=>keys(true,true)};
}
