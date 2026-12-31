import {cell} from './bindings.js';
import {composite,compositeKinds} from './composites.js';
import {simple} from './types.js';
import {makeKeySelector} from './keys.js';
import {tupleSlot} from './tuples.js';
import {boxedAt,markBox} from './boxing.js';

// Script value semantics use storage cells. Copying must not invoke accessors,
// constructors, conversions or arbitrary host properties.
export function scriptValues(objects,lookupType,coerce,tick) {
  const isStruct = type=>type.kind==='struct' || type.kind==='union' || type.recordStruct;
  function structKey(value) {
    const info = objects.get(value);
    if (!info || info.static || !isStruct(info.chain[0]) && info.chain[0].kind!=='record') return;
    tick();
    const key = [info.chain[0],...Array.from(info.fields.values(),field=>field.get())];
    if (info.chain[0].kind==='union') {
      // Compact boxed numbers share a JS representation (1 and 1L).
      const field = info.chain[0].fields.find(f=>f.name==='Value');
      const payload = info.fields.get(field);
      if (payload?.get()!=null) key.push(simple(payload.boxedType));
    }
    return key;
  }
  function copyStorage(source,depth) {
    const receiver = Object.create(null);
    const fields = new Map();
    for (const [field,ref] of source.fields) {
      tick();
      const copy = ref.fork ? ref.fork() : cell(copyValue(ref.get(),field.type,depth+1),field.type,coerce);
      if (!ref.fork && ref.boxedType) copy.boxedType = ref.boxedType;
      fields.set(field,copy);
    }
    objects.set(receiver,{receiver,fields,chain:source.chain,entry:source.entry,methods:new Map(),static:false,initializing:false});
    return receiver;
  }
  function copyValue(value,declared,depth=0) {
    const info = objects.get(value);
    const tuple = compositeKinds.get(value)==='tuple';
    if (!tuple && (!info || info.static || !isStruct(info.chain[0]))) return value;
    if (depth>=64) throw new RangeError('Value nesting limit');
    // Assigning an already boxed value to a reference copies the reference.
    if (declared && ['object','dynamic','ValueType','IUnion'].includes(simple(declared))) return value;
    if (declared && !tuple && lookupType(declared)?.kind==='interface') return value;
    tick();
    if (!tuple) return copyStorage(info,depth);
    const result = [];
    for (const key of Object.getOwnPropertyNames(value)) {
      if (key==='length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value,key);
      const index = Number(key);
      const slot = Number.isInteger(index) && tupleSlot(value,'Item'+(index+1));
      if ('value' in descriptor) descriptor.value = copyValue(descriptor.value,slot?.type,depth+1);
      Object.defineProperty(result,key,descriptor);
      if (slot) {
        const boxed = boxedAt(value,index);
        if (boxed) markBox(result,index,boxed);
      }
    }
    return composite(result,'tuple');
  }
  function clone(value) {
    const source = objects.get(value);
    if (!source || source.static) throw new TypeError('Expected script record');
    return copyStorage(source,0);
  }
  function valueEquals(a,b) {
    if (a===b || Number.isNaN(a) && Number.isNaN(b)) return true;
    if (a==null || b==null || typeof a!=='object' || typeof b!=='object') return false;
    const key = makeKeySelector(tick,structKey);
    return key(a)===key(b,false);
  }
  return {copyValue,structKey,clone,valueEquals};
}
