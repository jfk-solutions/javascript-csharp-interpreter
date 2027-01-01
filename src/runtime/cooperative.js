import { hostCall } from './host.js';

const tcpCalls = new Set(['Connect','Read','Write','ReadByte','WriteByte']);
const fileCalls = new Set(['ReadAllText','ReadAllBytes','ReadAllLines']);

// Names only identify possible suspension sites. Register the actual bound
// CLR methods per session so unrelated script or host calls stay synchronous.
export function cooperativeCalls(host) {
  const methods = new WeakMap(), pending = new WeakSet();
  function register(receiver,name,implementation) {
    methods.set(host.bind(receiver[name],receiver),implementation);
  }
  function suspend(task) {
    pending.add(task);
    return task;
  }
  function call(fn,args,context) {
    const implementation = methods.get(fn);
    const result = hostCall(implementation ?? fn,args,context.types,context);
    return implementation && result instanceof Promise ? suspend(result) : result;
  }
  return {register,call,suspend,suspended:value=>pending.has(value)};
}

// Include named callers transitively, even when they precede the helper.
export function markCooperative(unit,{sleep,tcp,files}) {
  const callers = new Map(), pending = [];
  function visit(body,name) {
    if (!body || body.iterator) return;
    const stack = [body];
    while (stack.length) {
      const node = stack.pop();
      if (node.kind==='function' || node.kind==='lambda') {
        visit(node.body,node.name);
        continue;
      }
      if (node.kind==='call' && node.callee.name) {
        const key = node.callee.name;
        const call = {node,body,name};
        if (sleep && key==='Sleep' && (!node.callee.target || node.callee.target.name==='Thread') ||
            tcp && tcpCalls.has(key) || files && fileCalls.has(key))
          pending.push(call);
        if (!callers.has(key)) callers.set(key,[]);
        callers.get(key).push(call);
      }
      for (const child of Object.values(node)) if (child && typeof child==='object') stack.push(child);
    }
  }
  for (const type of unit.classes) for (const method of type.methods) {
    if (method.name!==type.name && !method.refReturn) visit(method.body,method.name);
  }
  while (pending.length) {
    const {node,body,name} = pending.pop();
    node.cooperative = true;
    if (body.async || body.cooperative) continue;
    body.cooperative = true;
    if (callers.has(name)) {
      pending.push(...callers.get(name));
      callers.delete(name);
    }
  }
}
