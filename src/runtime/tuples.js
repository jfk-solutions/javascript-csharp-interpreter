import {composite,compositeKinds} from './composites.js';
import {simple,typeArguments} from './types.js';
import {boxedAt,markBox} from './boxing.js';

export const isTuple = value=>compositeKinds.get(value) === 'tuple';
// A tuple copy shares the field accessors, but has independent positional
// storage. Only accessors created here can supply field metadata.
const slots = new WeakMap();
export function tupleSlot(tuple,key) {
  return slots.get(Object.getOwnPropertyDescriptor(tuple,key)?.get);
}

// The parser separates each element name from its type with a single space.
// Split only top-level commas, preserving nested tuples and array ranks.
export function tupleFields(name) {
  if (!name?.startsWith('(') || !name.endsWith(')')) return;
  return typeArguments('<'+name.slice(1,-1)+'>').map(part=>{
    const label = / ([\p{L}\p{N}\p{M}_]+)$/u.exec(part);
    return label ? {type:part.slice(0,label.index),name:label[1]} : {type:part};
  });
}

// Labels belong to the declaration through which a tuple is accessed. A ref
// parameter or a differently named array can view the same positional storage.
export function tupleField(type,key) {
  const fields = tupleFields(type);
  if (!fields) return;
  const index = /^Item[1-9]\d*$/.test(key) ? Number(key.slice(4))-1 : fields.findIndex(f=>f.name===key);
  if (fields[index]) return {key:'Item'+(index+1),type:fields[index].type};
}

export function tupleReference(tuple,declared,key) {
  const field = tupleField(declared,key);
  const slot = tupleSlot(tuple,field?.key ?? key);
  if (!slot) return;
  const {index,copyValue} = slot;
  const type = field?.type ?? slot.type;
  const boxed = ['object','dynamic','ValueType'].includes(simple(type));
  return {
    type,
    get:()=>tuple[index],
    set(value,sourceType,boxedType) {
      tuple[index] = copyValue(value,type);
      if (boxed) markBox(tuple,index,boxedType ?? sourceType);
    },
    get boxedType() { return boxed ? boxedAt(tuple,index) : undefined; },
    set boxedType(hint) { if (boxed) markBox(tuple,index,hint); }
  };
}

export function makeTuple(items,fields,copyValue) {
  fields.forEach(({type,name,boxedType},i)=>{
    // Access through this so copied property descriptors use the new storage.
    const access = {
      get() { return this[i]; },
      set(value) {
        this[i] = copyValue(value,type);
        markBox(this,i,undefined);
      }
    };
    slots.set(access.get,{index:i,type,copyValue});
    if (boxedType) markBox(items,i,boxedType);
    Object.defineProperty(items,'Item'+(i+1),access);
    if (name && !/^Item\d+$/.test(name) && !(name in items))
      Object.defineProperty(items,name,access);
  });
  return composite(items,'tuple');
}
