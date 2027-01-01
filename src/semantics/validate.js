import {simple} from '../runtime/types.js';

function fail(code,owner,message,node) {
  const error = new SyntaxError(code+': '+message);
  error.code = code;
  if (owner.sourcePath) error.sourcePath = owner.sourcePath;
  if (node?.location) error.location = Object.freeze({...node.location});
  throw error;
}

function setsRequired(method) {
  return method.attributes?.some(attr=>
    /^(?:global::)?(?:System\.Diagnostics\.CodeAnalysis\.)?SetsRequiredMembers(?:Attribute)?$/.test(
      attr.aliasTarget ?? attr.name));
}

// Work only with declarations. Never evaluate an argument or run a type
// initializer to determine which constructor could satisfy the contract.
function exempt(ctors,node) {
  if (!ctors.some(setsRequired)) return false;
  const possible = ctors.filter(({parameters:p})=>p.filter(x=>!x.init && x.modifier!=='params').length<=node.args.length &&
    (p.length>=node.args.length || p.at(-1)?.modifier==='params'));
  if (possible.length>1 && !node.names?.some(Boolean)) {
    const exact = possible.filter(({parameters:p})=>p.length===node.args.length && p.every((param,i)=>{
      const arg = node.args[i];
      if (arg.kind!=='literal' || arg.value==null) return false;
      const actual = arg.numericType ?? ({string:'string',boolean:'bool',number:'int'})[typeof arg.value];
      return simple(param.type)===actual;
    }));
    if (exact.length===1) return setsRequired(exact[0]);
  }
  // Don't reject a valid call when the static argument type is unknown.
  return possible.some(setsRequired);
}

function requiredChecks(unit,lookup) {
  const cache = new WeakMap();
  for (const owner of unit.classes) for (const field of owner.fields) {
    if (!field.required) continue;
    if (field.static || field.event || field.modifiers.includes('const'))
      fail('CS0106',owner,'Invalid required modifier on '+field.name);
    if (field.readonly || field.property && !field.set && !field.accessors?.set)
      fail('CS9034',owner,'Required member '+owner.name+'.'+field.name+' must be settable');
    const setter = field.accessors?.set?.modifiers ?? [];
    if (owner.modifiers?.includes('public') && (!field.public ||
        setter.some(x=>['private','protected','internal'].includes(x))))
      fail('CS9032',owner,'Required member '+owner.name+'.'+field.name+' must be as visible as its containing type');
  }
  function contract(cls) {
    if (cache.has(cls)) return cache.get(cls);
    const seen = new Set(), fields = new Map();
    for (let type=cls;type && !seen.has(type);type=type.base && lookup(type.base,type.baseLexical ?? type)) {
      if (seen.size>=256) throw new RangeError('Required member inheritance limit');
      seen.add(type);
      for (const field of type.fields) if (field.required && !fields.has(field.name)) fields.set(field.name,type);
    }
    const result = {fields,ctors:cls.methods.filter(m=>!m.static && m.name===cls.name)};
    cache.set(cls,result);
    return result;
  }
  return (node,expected,owner)=>{
    const name = node.name || expected;
    if (!name || name==='var' || node.sizes || node.anonymous || name.endsWith('[]')) return;
    const cls = lookup(name,owner);
    if (!cls) return;
    const {fields,ctors} = contract(cls);
    if (!fields.size || exempt(ctors,node)) return;
    const assigned = new Set(node.init?.filter(item=>item.kind==='assign' && item.left.kind==='name')
      .map(item=>item.left.name));
    for (const [member,type] of fields) if (!assigned.has(member))
      fail('CS9035',owner,"Required member '"+type.name+'.'+member+"' must be set in the object initializer",node);
  };
}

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
        } else if (node.kind==='new') checkNew(node,type,owner);
        for (const [key,value] of Object.entries(node)) {
          if (['owner','lexical','declaring','enclosing','attributes','usings'].includes(key)) continue;
          add(value);
        }
    }
  }
}

// Run once per compilation before opening an entry or running module code.
export function validateSemantics(unit,lookup) {
  const checkNew = unit.classes.some(c=>c.fields.some(f=>f.required)) && requiredChecks(unit,lookup);
  for (const cls of unit.classes) {
    for (const method of cls.methods) if (checkNew || method.refReturn)
      inspect(method.lexical ?? cls,method,method.body,method.result,checkNew);
    for (const field of cls.fields) {
      if (checkNew) inspect(field.lexical ?? cls,field,field.init,field.type,checkNew);
      if (checkNew || field.refReturn) inspect(field.lexical ?? cls,field,field.get,field.type,checkNew);
      if (checkNew) inspect(field.lexical ?? cls,field,field.set,'void',checkNew);
    }
  }
}
