import { hostCall } from './host.js';
import { simple } from './types.js';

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
  const delegates = new Set(['Func','Action','Predicate','Converter','Comparison','Delegate']);
  const fields = new Set(), indirect = [], synchronous = new WeakSet();
  let hasFileReference = false;
  for (const type of unit.classes) if (type.kind==='delegate') delegates.add(type.name);
  const delegateType = type=>typeof type==='string' && delegates.has(simple(type));
  function delegateCall(callee,scope) {
    if (callee.kind==='call' || callee.kind==='lambda' || callee.name==='Invoke') return true;
    if (callee.kind==='cast') return delegateType(callee.name);
    if (callee.kind==='name') {
      for (let frame=scope;frame;frame=frame.parent)
        if (frame.names.has(callee.name)) return true;
    }
    return fields.has(callee.name);
  }
  function visit(body,name,method,parent) {
    if (!body || body.iterator) return;
    const scope = files && {parent,names:new Set()};
    if (files) {
      for (const param of method.parameters ?? [])
        if (delegateType(param.type)) scope.names.add(param.name);
      // An inferred lambda parameter may itself be a delegate.
      if (method.kind==='lambda') method.params.forEach((name,i)=>{
        const type = method.types?.[i];
        if (!type || delegateType(type)) scope.names.add(name);
      });
    }
    const stack = [body];
    while (stack.length) {
      const node = stack.pop();
      if (node.kind==='function' || node.kind==='lambda') {
        visit(node.body,node.name,node,scope);
        continue;
      }
      if (files && (node.kind==='name' || node.kind==='member') && fileCalls.has(node.name))
        hasFileReference = true;
      if (files && node.kind==='var' && (node.type==='var' || delegateType(node.type)))
        scope.names.add(node.name);
      if (node.kind==='call') {
        const key = node.callee.name;
        const call = {node,body,name,scope};
        if (files) indirect.push(call);
        if (sleep && key==='Sleep' && (!node.callee.target || node.callee.target.name==='Thread') ||
            tcp && tcpCalls.has(key) || files && fileCalls.has(key))
          pending.push(call);
        if (key) {
          if (!callers.has(key)) callers.set(key,[]);
          callers.get(key).push(call);
        }
      }
      const guarded = files && (node.kind==='lock' || node.kind==='unsafe' || synchronous.has(node));
      for (const child of Object.values(node)) if (child && typeof child==='object') {
        if (guarded) synchronous.add(child);
        stack.push(child);
      }
    }
  }
  for (const type of unit.classes) {
    for (const field of type.fields) {
      if (!files || !delegateType(field.type)) continue;
      fields.add(field.name);
      if (field.init) visit(field.init,undefined,field);
    }
    for (const method of type.methods)
      if (method.name!==type.name && !method.refReturn) visit(method.body,method.name,method);
  }
  function propagate(throughDelegate) {
    while (pending.length) {
      const {node,body,name} = pending.pop();
      if (throughDelegate && synchronous.has(node)) continue;
      node.cooperative = true;
      if (body.async || body.cooperative) continue;
      body.cooperative = true;
      if (callers.has(name)) {
        for (const caller of callers.get(name)) pending.push(caller);
        callers.delete(name);
      }
    }
  }
  propagate(false);
  // A delegate may be reassigned, captured or passed to another method.
  // Only a registered suspension yields. Keep these speculative sites out
  // of locks and unsafe blocks, which require the synchronous evaluator.
  if (hasFileReference) {
    for (const call of indirect)
      if (delegateCall(call.node.callee,call.scope)) pending.push(call);
    propagate(true);
  }
}
