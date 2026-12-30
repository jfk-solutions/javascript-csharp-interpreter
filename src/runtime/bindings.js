import {convert} from './types.js';

export const blocked = new Set(['constructor','prototype','__proto__','caller','callee','arguments']);
export const own = (o,k) => o != null && !blocked.has(k) && Object.hasOwn(o,k);
export const read = value => ({get:()=>value});
export function scope(parent,receiver = parent?.receiver) {
  return {parent,receiver,bindings:new Map(),result:parent?.result,yields:parent?.yields,checked:parent?.checked};
}
export function cell(value,type) {
  return {type,get:()=>value,set:v=>{ value = convert(v,type); }};
}
export function declare(locals,name,value,type,constant = false) {
  if (locals.bindings.has(name)) throw new Error('Duplicate local ' + name);
  const ref = cell(value,type);
  if (constant) delete ref.set;
  locals.bindings.set(name,ref);
  return ref;
}
export function hostReference(target,key,readonly = false) {
  if (typeof target !== 'object' || !own(target,key)) return;
  const descriptor = Object.getOwnPropertyDescriptor(target,key);
  return {
    get() {
      const value = target[key];
      return typeof value === 'function' ? (...args)=>Reflect.apply(value,target,args) : value;
    },
    set(value) {
      if (readonly || (!descriptor.set && (!descriptor.writable || typeof descriptor.value === 'function')))
        throw new Error('Read-only member: ' + key);
      target[key] = value;
    }
  };
}

export function select(methods,args,names,isType) {
  let best;
  for (const method of methods) {
    const params = method.parameters;
    const rest = params.at(-1)?.modifier === 'params';
    if (!rest && args.length > params.length) continue;
    const values = [], supplied = new Set();
    let score = -Math.abs(params.length - args.length), valid = true;
    for (let i=0;i<args.length;i++) {
      const index = names?.[i] ? params.findIndex(p=>p.name === names[i]) : i;
      if (index < 0 || supplied.has(index)) { valid = false; break; }
      supplied.add(index);
      values[index] = args[i];
      const type = params[index]?.type;
      if (type && type !== 'object' && isType(args[i],type)) score += 4;
    }
    if (!valid) continue;
    if (rest) {
      const i = params.length-1;
      if (values.length !== params.length || !Array.isArray(values[i])) values[i] = values.slice(i);
      supplied.add(i);
      score--;
    }
    if (params.some((p,i)=>!supplied.has(i) && !p.init)) continue;
    if (!best || score > best.score) best = {method,values,supplied,score};
  }
  if (!best) throw new Error('Unknown method or wrong argument count: ' + (methods[0]?.name ?? 'constructor'));
  return best;
}

export function bind(locals,selection,evaluate) {
  const {method,values,supplied} = selection;
  method.parameters.forEach(({name,type,init,modifier},i)=>{
    const value = supplied.has(i) ? values[i] : evaluate(init,locals,type);
    if (['ref','out','in'].includes(modifier) && value?.[Symbol.for('csharp.ref')])
      locals.bindings.set(name,value);
    else declare(locals,name,value,type);
  });
}
