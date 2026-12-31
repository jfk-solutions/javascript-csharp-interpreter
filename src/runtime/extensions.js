import {read} from './bindings.js';

const hints = Symbol.for('csharp.hints');

// Keep declarations separate from static storage. Resolving competing
// extensions must not initialize every class with a matching member.
export function extensions(classes,callback,invoke) {
  const index = new Map(), owners = new WeakMap();
  for (const type of classes) for (const method of type.methods) {
    if (!method.parameters[0]?.extension) continue;
    if (!index.has(method.name)) index.set(method.name,[]);
    index.get(method.name).push(method);
    owners.set(method,type);
  }
  return function extensionMember(target,key,context) {
    const name = context.index ? 'this' : key;
    const methods = index.get(name), getters = index.get('get_'+name), setters = index.get('set_'+name);
    if (!methods && !getters && !setters) return;
    function dispatch(group,args,names,result) {
      const values = [target,...args];
      Object.defineProperty(values,hints,{value:[{type:context.receiverType},...(args[hints] ?? [])]});
      return invoke(null,group,values,names && [undefined,...names],result,owners);
    }
    if (methods) return read(callback((args,names,result)=>dispatch(methods,args,names,result)));
    const args = context.index ? [key] : [];
    return {
      get:()=>dispatch(getters ?? [],args),
      set:setters ? value=>dispatch(setters,[...args,value]) : undefined
    };
  };
}
