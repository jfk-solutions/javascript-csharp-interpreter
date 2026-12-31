import {referenceArgument} from './references.js';
import {tupleFields} from './tuples.js';

// Positional patterns, declarations and assignments use the same user
// Deconstruct overload. Resolve it before falling back to a positional record.
export function deconstruction(p) {
  function fields(value,count,items) {
    const type = p.scriptType(value);
    if (!type) return;
    const methods = type.methods.filter(m=>m.name === 'Deconstruct' && !m.static &&
      m.parameters.length === count && m.parameters.every(arg=>arg.modifier === 'out'));
    if (methods.length>1) throw new TypeError('Ambiguous Deconstruct method');
    const method = methods[0];
    const names = method?.params ?? (type.kind === 'record' ? type.methods.find(m=>m.primary)?.params : null);
    if (!names || names.length !== count) return;
    items?.forEach(({label},i)=>{
      if (label && label!==names[i]) throw new Error('Invalid positional label '+label);
    });
    if (!method) return names.map(name=>p.member(value,name));
    const slots = method.parameters.map(({type,modifier})=>{
      let current;
      return referenceArgument(type,modifier,()=>current,v=>{current=v;},p.signal);
    });
    p.call(p.member(value,'Deconstruct',{call:true}).get(),slots,[]);
    return slots;
  }
  function unpack(value,count,sourceType) {
    if (Array.isArray(value) && value.length===count)
      return {values:value,types:tupleFields(sourceType)?.map(field=>field.type)};
    const slots = fields(value,count);
    if (slots) return {values:slots.map(slot=>slot.get()),types:slots.map(slot=>slot.type)};
    const clr = p.deconstruct(value);
    if (clr?.values.length === count) return clr;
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
