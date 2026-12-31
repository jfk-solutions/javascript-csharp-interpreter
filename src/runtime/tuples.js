import {composite,compositeKinds} from './composites.js';
import {typeArguments} from './types.js';

export const isTuple = value=>compositeKinds.get(value) === 'tuple';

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

export function makeTuple(items,fields,copyValue) {
  fields.forEach(({type,name},i)=>{
    // Access through this so copied property descriptors use the new storage.
    const access = {
      get() { return this[i]; },
      set(value) { this[i] = copyValue(value,type); }
    };
    Object.defineProperty(items,'Item'+(i+1),access);
    if (name && !/^Item\d+$/.test(name) && !(name in items))
      Object.defineProperty(items,name,access);
  });
  return composite(items,'tuple');
}
