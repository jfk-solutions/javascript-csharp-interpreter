import {cell,replaceCell} from './bindings.js';
import {composite,compositeKinds} from './composites.js';
import {simple} from './types.js';
import {makeKeySelector} from './keys.js';
import {tupleSlot} from './tuples.js';
import {boxedAt,markBox} from './boxing.js';
import {Thrown,makeException} from './errors.js';

// Script value semantics use storage cells. Copying must not invoke accessors,
// constructors, conversions or arbitrary host properties.
export function scriptValues(objects,lookupType,coerce,tick,getInline) {
  const isStruct = type=>type.kind==='struct' || type.kind==='union' || type.recordStruct;
  // A ref to a field denotes the location, even when the entire containing
  // struct is replaced. Transfer the already copied payload into those cells
  // without running conversions twice or mutating a boxed reference.
  coerce.overwrite = (value,next,type)=>{
    const target = objects.get(value);
    if (!target || target.static || !isStruct(target.chain[0])) return false;
    const source = objects.get(next);
    if (!source || source.static || source.chain[0] !== target.chain[0]) return false;
    if (type && (['object','dynamic','ValueType','IUnion'].includes(simple(type)) ||
        lookupType(type)?.kind==='interface')) return false;
    if (source===target) return true;
    if (target.entry !== source.entry) {
      target.entry = source.entry;
      target.methods.clear();
    }
    for (const [field,ref] of target.fields) {
      tick();
      const incoming = source.fields.get(field);
      if (ref.fork) target.fields.set(field,incoming.fork());
      else replaceCell(ref,incoming.get(),incoming.boxedType);
    }
    getInline?.()?.overwrite(value,next);
    return true;
  };
  function checkEquality(cls) {
    // The ordinary field list cannot describe inline array contents. As of
    // .NET 9 ValueType rejects its built-in comparison and hash routines.
    if (getInline?.()?.describe(cls)) throw new Thrown(makeException('NotSupportedException',
      'Calling built-in Equals() or GetHashCode() on type marked as InlineArray is invalid.'));
  }
  function structKey(value) {
    const info = objects.get(value);
    if (!info || info.static || !isStruct(info.chain[0]) && info.chain[0].kind!=='record') return;
    checkEquality(info.chain[0]);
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
      let copy;
      if (field.bufferSize) {
        const data = ref.get().map(value=>{tick();return value;});
        Object.defineProperty(data,Symbol.for('csharp.arrayType'),{value:ref.type});
        copy = cell(data,ref.type,coerce);
      } else copy = ref.fork ? ref.fork() : cell(copyValue(ref.get(),field.type,depth+1),field.type,coerce);
      if (!ref.fork && ref.boxedType) copy.boxedType = ref.boxedType;
      fields.set(field,copy);
    }
    objects.set(receiver,{receiver,fields,chain:source.chain,entry:source.entry,methods:new Map(),static:false,initializing:false});
    getInline?.()?.copy(source.receiver,receiver,depth);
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
    if (a && typeof a === 'object') checkEquality(objects.get(a)?.chain[0]);
    if (a===b || Number.isNaN(a) && Number.isNaN(b)) return true;
    if (a==null || b==null || typeof a!=='object' || typeof b!=='object') return false;
    const key = makeKeySelector(tick,structKey);
    return key(a)===key(b,false);
  }
  return {copyValue,structKey,clone,valueEquals};
}
