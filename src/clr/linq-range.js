import { fromEndIndex, makeIndex, rangeBounds, startIndex } from '../runtime/range.js';
import { inferOutType, isReference } from '../runtime/references.js';
import { Thrown } from '../runtime/errors.js';

const max = 2147483647;
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype,'size').get;
const setSize = Object.getOwnPropertyDescriptor(Set.prototype,'size').get;
const arrayLength = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),'length').get;

// Keep count metadata separate from the public enumerable. Never dispatch
// Count/Length getters, enumerate the source or run a selector to answer TryGet.
export function sequenceSizes(tick) {
  const counts = new WeakMap(), indexed = new WeakMap(), projections = new WeakSet();
  function record(source,count,selector) {
    counts.set(source,count);
    if (selector) indexed.set(source,selector);
    return source;
  }
  function count(source,wide = false,terminal = false,depth = 0) {
    tick();
    // Count and LongCount on a projection must still run the selector.
    // The cheap length is for indexing, Any and TryGetNonEnumeratedCount.
    if (depth > 64 || terminal && projections.has(source)) return;
    if (Array.isArray(source)) {
      if (!Object.hasOwn(source,Symbol.for('csharp.dimensions'))) return source.length;
      return;
    }
    if (source instanceof Map) return mapSize.call(source);
    if (source instanceof Set) return setSize.call(source);
    if (ArrayBuffer.isView(source) && !(source instanceof DataView)) return arrayLength.call(source);
    const size = counts.get(source);
    if (typeof size !== 'function') return size;
    const result = size(child=>count(child,wide,terminal,depth+1));
    if (!wide && result > max) throw new Thrown({Name:'OverflowException',Message:'Sequence count exceeds Int32 bounds'});
    return result;
  }
  function derive(result,source,adjust = n=>n) {
    return record(result,read=>{
      const n = read(source);
      if (n !== undefined) return adjust(n,read);
    });
  }
  function tryGet(source,out) {
    if (!isReference(out)) throw new TypeError('Expected an out count');
    const n = count(source);
    inferOutType(out,'int');
    out.set(n ?? 0,'int');
    return n !== undefined;
  }
  function project(result,source,select) {
    projections.add(result);
    indexed.set(result,select);
    return derive(result,source);
  }
  return {record,derive,count,tryGet,indexed,project};
}

function valid(value) {
  if (!Number.isInteger(value) || value < 0 || value > max)
    throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid sequence index'});
  return value;
}

export function partitions({value,items,element,typed,query,sizes,tick,direct}) {
  function* interval(box,start,end) {
    if (end <= start) return;
    const n = direct && sizes.count(value);
    if (n !== undefined) {
      end = Math.min(end,n);
      for (let i=start;i<end;i++) { tick(); yield direct(i,box); }
      return;
    }
    let i = 0;
    for (const item of items(box)) {
      if (i++ < start) continue;
      yield item;
      if (i >= end) return;
    }
  }

  // Unknown length: keep only the observed suffix. A huge ^index must
  // never cause an allocation proportional to the requested distance.
  function* tail(box,start,end,left,right) {
    const ring = [], input = {};
    const capacity = left ?? right;
    let length = 0;
    for (const item of items(input)) {
      const index = length++;
      if (left == null && index < start) continue;
      const slot = index % capacity;
      if (left == null && index-start >= capacity) {
        box.type = ring[slot].type;
        yield ring[slot].item;
      }
      ring[slot] = {item,type:input.type};
    }
    if (left != null) {
      const stop = right == null ? Math.min(length,end) : length-right;
      for (let i=Math.max(0,length-left);i<stop;i++) {
        const row = ring[i%capacity];
        box.type = row.type;
        yield row.item;
      }
    }
  }

  function range(start,end) {
    start ??= 0;
    const left = fromEndIndex(start);
    const right = end == null ? 0 : fromEndIndex(end);
    valid(left ?? start);
    valid(right ?? end);
    if (left === 0 || left != null && right != null && left <= right ||
        left == null && right == null && start >= end || right == null && end === 0)
      return typed([],element);
    const result = typed(query(function* (box) {
      if (left == null && !right) return yield* interval(box,start,right === 0 ? Infinity : end);
      const n = sizes.count(value);
      if (n === undefined) return yield* tail(box,start,end,left,right);
      yield* interval(box,left == null ? start : Math.max(0,n-left),right == null ? end : n-right);
    }),element);
    if (direct && left == null && !right)
      sizes.indexed.set(result,(i,box)=>direct(start+i,box));
    return left == null && right == null ?
      sizes.derive(result,value,n=>Math.max(0,Math.min(n,end)-start)) : result;
  }

  return {
    suffix(count,take) {
      if (!Number.isInteger(count) || count < -2147483648 || count > max)
        throw new TypeError('Expected Int32 count');
      if (count<=0) return take ? typed([],element) : value;
      const offset = makeIndex(count,true);
      return take ? range(offset,null) : range(0,offset);
    },
    Take(count) {
      const bounds = rangeBounds(count);
      if (bounds) return range(...bounds);
      if (!Number.isInteger(count) || count < -2147483648) throw new TypeError('Invalid count');
      return range(0,Math.max(0,count));
    },
    Skip(count) {
      if (!Number.isInteger(count) || count < -2147483648) throw new TypeError('Invalid count');
      const start = valid(Math.max(0,count));
      return sizes.derive(range(start,null),value,n=>Math.max(0,n-start));
    },
    *at(index,box) {
      index = startIndex(index) ?? index;
      const distance = fromEndIndex(index);
      if (distance != null) {
        if (!valid(distance)) return;
        const n = sizes.count(value);
        if (n === undefined) return yield* tail(box,index,null,distance,distance-1);
        index = n-distance;
      }
      if (!Number.isInteger(index)) throw new TypeError('Expected integer index');
      if (index >= 0) yield* interval(box,index,index+1);
    }
  };
}
