import {cell,scope,withInitScope} from './bindings.js';
import {withExceptionFrame,Thrown,makeException} from './errors.js';

export function recordCloner(p,{objects,cloneStorage,withEntry,allocate,bodyValue,lifetime}) {
  const {lookupType,resume,convert:coerce,tick,copyValue} = p;
  const plans = new WeakMap();
  return function clone(value) {
    const source = objects.get(value), type = source?.chain[0];
    if (type?.kind !== 'record' || type.recordStruct || source.static) return cloneStorage(value);
    // Record classes dispatch the copy through the actual runtime type.
    // A one-argument overload accepting object is not a copy constructor.
    let copies = plans.get(type);
    if (copies === undefined) {
      copies = source.chain.map(cls=>cls.kind === 'record' && cls.methods.find(m=>
        m.name === cls.name && !m.static && !m.primary && m.parameters.length === 1 &&
        !m.parameters[0].modifier && lookupType(m.parameters[0].type,m.lexical ?? cls) === cls));
      if (!copies.some(Boolean)) copies = null;
      plans.set(type,copies);
    }
    if (!copies) return cloneStorage(value);

    return withEntry(source.entry,()=>{
      const target = allocate(type,false);
      function copyLevel(index,original) {
        const cls = source.chain[index], ctor = copies[index];
        let frame;
        if (ctor) {
          frame = scope(null,target.receiver);
          frame.declaring = cls;
          frame.owner = ctor.lexical ?? cls;
          frame.bindings.set(ctor.params[0],cell(original,ctor.parameters[0].type,coerce));
        }
        if (source.chain[index+1]?.kind === 'record') {
          const init = ctor?.initializer;
          const parent = init ? p.argumentsList(init.args,frame,init,cls.base)[0] : original;
          resume(()=>copyLevel(index+1,parent));
        }
        // Explicit copy constructors start with zeroed storage. Only the
        // synthesized copy at a given level copies that level's fields.
        if (ctor) return withExceptionFrame(lifetime,ctor.name,()=>withInitScope(frame,()=>bodyValue(ctor.body,frame)));
        const fields = objects.get(original)?.fields;
        if (!fields) throw new Thrown(makeException('NullReferenceException','Missing source record'));
        for (const field of cls.fields) if (!field.static) {
          tick();
          const ref = fields.get(field);
          const copy = cell(copyValue(ref.get(),field.type),field.type,coerce);
          copy.boxedType = ref.boxedType;
          target.fields.set(field,copy);
        }
      }
      resume(()=>copyLevel(0,value));
      target.initializing = false;
      return target.receiver;
    });
  };
}
