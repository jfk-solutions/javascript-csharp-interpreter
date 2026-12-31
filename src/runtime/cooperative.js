// Mark direct sleep calls and their named callers. Only a registered sleep
// or a suspended script body actually yields at a marked call site.
export function markCooperative(unit) {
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
        if (key==='Sleep' && (!node.callee.target || node.callee.target.name==='Thread'))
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
