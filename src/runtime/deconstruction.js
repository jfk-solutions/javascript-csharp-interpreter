import {referenceArgument} from './references.js';
import {isTuple,tupleFields} from './tuples.js';

// Positional patterns, declarations and assignments use the same user
// Deconstruct overload. Resolve it before falling back to a positional record.
export function deconstruction(p) {
  function fields(value,count,items,sourceType,owner) {
    const type = p.scriptType(value);
    const methods = type?.methods.filter(m=>m.name === 'Deconstruct' && !m.static &&
      m.parameters.length === count && m.parameters.every(arg=>arg.modifier === 'out')) ?? [];
    if (methods.length>1) throw new TypeError('Ambiguous Deconstruct method');
    const method = methods[0];
    function checkLabels(names) {
      items?.forEach(({label},i)=>{
        if (label && label!==names[i]) throw new Error('Invalid positional label '+label);
      });
    }
    if (!method) {
      const names = type?.kind === 'record' && type.methods.find(m=>m.primary)?.params;
      if (names?.length === count) {
        checkLabels(names);
        return names.map(name=>p.member(value,name));
      }
      const pair = p.deconstruct(value);
      if (pair?.values.length === count) return pair.values.map((v,i)=>({get:()=>v,type:pair.types[i]}));
      if (!p.extensionDeconstruct || isTuple(value)) return;
    }
    // Implicit out types are filled in by the selected method's parameter
    // binder. Keep the cells for their declared types and boxing metadata.
    const slots = Array.from({length:count},(_,i)=>({type:method?.parameters[i].type ?? 'var'}));
    const outputs = slots.map(slot=>{
      let current;
      const output = referenceArgument(slot.type,'out',()=>current,v=>{current=v;},p.signal,slot);
      slot.get = output.get;
      return output;
    });
    if (method) {
      checkLabels(method.params);
      p.call(p.member(value,'Deconstruct',{call:true}).get(),outputs,[]);
    } else {
      const extension = p.extensionDeconstruct(value,sourceType,owner,outputs);
      if (!extension) return;
      checkLabels(extension.names);
      extension.invoke();
    }
    return slots;
  }
  function unpack(value,count,sourceType,owner) {
    const slots = fields(value,count,undefined,sourceType,owner);
    if (slots) return {values:slots.map(slot=>slot.get()),types:slots.map(slot=>slot.type)};
    if (Array.isArray(value) && value.length===count)
      return {values:value,types:tupleFields(sourceType)?.map(field=>field.type)};
    throw new TypeError('Expected tuple with '+count+' elements');
  }
  // Capture the LHS locations in source order before touching the RHS.
  // Finish all nested deconstructions before writing the first location.
  function prepare(node,locals) {
    const outputs = [], assignments = [];
    for (const step of node.items) {
      if (step.kind==='var') outputs.push(step);
      else {
        const {left,right} = step.expr;
        const ref = p.reference(left,locals);
        const name = '$location'+right.name;
        assignments.push({ref,name,expr:{...step.expr,left:{kind:'name',name}}});
      }
    }
    return {outputs,commit() {
      const frame = p.scope(locals);
      for (const {ref,name,expr} of assignments) {
        frame.bindings.set(name,ref);
        p.evaluate(expr,frame);
      }
    }};
  }
  return {fields,unpack,prepare};
}
