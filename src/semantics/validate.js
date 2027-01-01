import {fail} from './diagnostic.js';
import {requiredChecks,setsRequired} from './required.js';

function escaping(node,locals) {
  while (node?.kind==='unary' && node.op==='ref') node=node.arg;
  if (node?.kind==='conditional') return escaping(node.yes,locals) ?? escaping(node.no,locals);
  return node?.kind==='name' ? locals.get(node.name)?.escape : undefined;
}

function inspect(owner,method,body,expected,checkNew) {
  const seen = new WeakSet(), pending = [];
  function push(node,locals,type,result,byRef) {
    if (node && typeof node==='object') pending.push({node,locals,type,result,byRef});
  }
  function parameters(method) {
    const locals = new Map();
    for (const p of method?.parameters ?? []) {
      const restricted = p.scoped || p.modifier==='out' && !p.attributes?.some(a=>
        /(?:^|\.)UnscopedRef(?:Attribute)?$/.test(a.aliasTarget ?? a.name));
      const escape = restricted ? 'CS9075' : ['ref','in','out'].includes(p.modifier) ? undefined : 'CS8166';
      locals.set(p.name,{type:p.type,escape});
    }
    return locals;
  }
  push(body,parameters(method),expected,expected,method?.refReturn);
  while (pending.length) {
    const {node,locals,type,result,byRef} = pending.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    const add = (child,hint)=>push(child,locals,hint,result,byRef);
    switch (node.kind) {
      case 'block': {
        const scope = new Map(locals);
        for (let i=node.items.length-1;i>=0;i--) push(node.items[i],scope,undefined,result,byRef);
        break;
      }
      case 'var': {
        if (checkNew) checkNew.type(node.type,owner,node,method);
        const alias = node.modifier==='ref' || node.modifier==='ref readonly';
        const escape = alias ? (node.scoped || escaping(node.init,locals) ? 'CS8157' : undefined) : 'CS8168';
        locals.set(node.name,{type:node.type,escape});
        add(node.init,node.type);
        break;
      }
      case 'return': {
        const code = byRef && escaping(node.expr,locals);
        if (code) fail(code,owner,'Cannot return a reference to local or scoped storage in '+owner.name+'.'+method.name,node);
        add(node.expr,result);
        break;
      }
      case 'lambda': case 'function':
        push(node.body,parameters(node),node.result,node.result,node.refReturn || node.modifier?.startsWith('ref'));
        break;
      case 'conditional':
        add(node.test); add(node.yes,type); add(node.no,type);
        break;
      case 'assign':
        add(node.left); add(node.right,node.left.kind==='name' ? locals.get(node.left.name)?.type : undefined);
        break;
      default:
        if (!checkNew) {
          if (!['if','try','while','for','foreach','do','using','switch','lock','checked','label'].includes(node.kind) && node.kind) break;
        } else if (node.kind==='new') checkNew.creation(node,type,owner,method);
        for (const [key,value] of Object.entries(node)) {
          if (['owner','lexical','declaring','enclosing','attributes','usings'].includes(key)) continue;
          add(value);
        }
    }
  }
}

// Run once per compilation before opening an entry or running module code.
export function validateSemantics(unit,lookup) {
  const hasRequired = unit.classes.some(c=>c.fields.some(f=>f.required));
  const checks = (hasRequired || unit.classes.some(c=>c.methods.some(m=>m.name===c.name && setsRequired(m)))) &&
    requiredChecks(unit,lookup);
  const checkNew = hasRequired && checks;
  for (const cls of unit.classes) {
    for (const method of cls.methods) if (checkNew || method.refReturn) {
      if (checkNew) {
        checkNew.type(method.result,method.lexical ?? cls,method,method);
        for (const param of method.parameters)
          checkNew.type(param.type,method.lexical ?? cls,param,method);
      }
      inspect(method.lexical ?? cls,method,method.body,method.result,checkNew);
    }
    for (const field of cls.fields) {
      if (checkNew) checkNew.type(field.type,field.lexical ?? cls,field);
      if (checkNew) inspect(field.lexical ?? cls,field,field.init,field.type,checkNew);
      if (checkNew || field.refReturn) inspect(field.lexical ?? cls,field,field.get,field.type,checkNew);
      if (checkNew) inspect(field.lexical ?? cls,field,field.set,'void',checkNew);
    }
  }
}
