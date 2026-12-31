import {inlineLength} from '../language/inline-layout.js';
import {cell,replaceCell} from './bindings.js';
import {Thrown,makeException} from './errors.js';

// Element zero is the declared field itself. All other elements live in
// private, lazily allocated cells, so aliases and spans share one location
// without allocating the full capacity of every nested default struct.
export function inlineArrays({objects,lookupType,tick,coerce,copyValue,defaultValue}) {
  const descriptions = new WeakMap(), storage = new WeakMap();

  function describe(cls) {
    if (cls?.kind !== 'struct') return;
    if (descriptions.has(cls)) return descriptions.get(cls);
    const length = inlineLength(cls,lookupType);
    let description;
    if (length !== undefined) {
      if (Number.isNaN(length)) throw new RangeError('Invalid inline array length');
      const fields = cls.fields.filter(f=>!f.static && (!f.property || f.auto));
      const [field] = fields;
      if (fields.length !== 1 || field.property || field.refReturn || field.bufferSize || field.event)
        throw new TypeError('An inline array requires one instance field');
      description = {length,element:field.type,field};
    }
    descriptions.set(cls,description);
    return description;
  }

  function access(value) {
    const info = objects.get(value);
    if (!info || info.static) return;
    const cls = info.chain[0];
    const layout = describe(cls);
    if (!layout) return;
    const {length,element,field} = layout;
    function at(index) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= length)
        throw new Thrown(makeException('IndexOutOfRangeException','Inline array index outside bounds.'));
      if (index === 0) {
        const first = info.fields.get(field);
        first.typeOwner = field.lexical ?? cls;
        return first;
      }
      let slots = storage.get(value);
      if (!slots) storage.set(value,slots = new Map());
      let slot = slots.get(index);
      if (!slot) {
        tick();
        slot = cell(defaultValue(element,cls),element,coerce);
        slot.typeOwner = field.lexical ?? cls;
        slots.set(index,slot);
      }
      return slot;
    }
    return {length,element,at,tick,defaultValue:type=>defaultValue(type ?? element,cls),copyValue};
  }

  // The caller has already copied all declared fields, including slot zero.
  function copy(source,target,depth = 0) {
    const slots = storage.get(source);
    if (!slots) return;
    const result = new Map();
    for (const [index,slot] of slots) {
      tick();
      const ref = cell(copyValue(slot.get(),slot.type,depth+1),slot.type,coerce);
      ref.typeOwner = slot.typeOwner;
      if (slot.boxedType) ref.boxedType = slot.boxedType;
      result.set(index,ref);
    }
    storage.set(target,result);
  }
  function overwrite(target,source) {
    const current = storage.get(target), incoming = storage.get(source);
    if (!current && !incoming) return;
    const dest = access(target);
    if (current) for (const [index,slot] of current) {
      tick();
      const next = incoming?.get(index);
      replaceCell(slot,next ? next.get() : dest.defaultValue(),next?.boxedType);
    }
    if (incoming) for (const [index,slot] of incoming) {
      if (current?.has(index)) continue;
      tick();
      replaceCell(dest.at(index),slot.get(),slot.boxedType);
    }
  }
  return {describe,access,copy,overwrite};
}
