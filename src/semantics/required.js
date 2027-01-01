import {simple,typeArguments} from '../runtime/types.js';
import {fail} from './diagnostic.js';

export function setsRequired(method) {
  return method.attributes?.some(attr=>
    /^(?:global::)?(?:System\.Diagnostics\.CodeAnalysis\.)?SetsRequiredMembers(?:Attribute)?$/.test(
      attr.aliasTarget ?? attr.name));
}

// Work only with declarations. Never evaluate an argument or run a type
// initializer to determine which constructor could satisfy the contract.
function exempt(ctors,args,chain=false) {
  if (!ctors.some(setsRequired)) return false;
  const named=args.some(arg=>arg.argName);
  const possible = ctors.filter(({parameters:p})=>{
    if (args.length>p.length && p.at(-1)?.modifier!=='params') return false;
    if (!named) return p.filter(x=>!x.init && x.modifier!=='params').length<=args.length;
    const supplied=new Set();
    for (const [i,arg] of args.entries()) {
      const param=arg.argName ? p.find(x=>(x.definitionName ?? x.name)===arg.argName) : p[i] ?? p.at(-1);
      if (!param || supplied.has(param) && param.modifier!=='params') return false;
      supplied.add(param);
    }
    return p.every(param=>supplied.has(param) || param.init || param.modifier==='params');
  });
  if (possible.length>1) {
    const exact = possible.filter(({parameters:p})=>p.length===args.length && args.every((arg,i)=>{
      const param=arg.argName ? p.find(x=>(x.definitionName ?? x.name)===arg.argName) : p[i];
      if (arg.kind!=='literal' || arg.value==null) return false;
      const actual = arg.numericType ?? ({string:'string',boolean:'bool',number:'int'})[typeof arg.value];
      return simple(param.type)===actual;
    }));
    if (exact.length===1) return setsRequired(exact[0]);
  }
  // Don't reject a valid call when the static argument type is unknown.
  return chain ? possible.length>0 && possible.every(setsRequired) : possible.some(setsRequired);
}

export function requiredChecks(unit,lookup) {
  const cache = new WeakMap();
  // An internal containing type also limits the effective visibility of
  // public nested types. Protected nested types can escape the assembly.
  function exported(owner) {
    const seen=new Set();
    while (owner && !seen.has(owner)) {
      seen.add(owner);
      const flags=owner.modifiers;
      if (!flags.includes('public') && !(flags.includes('protected') && !flags.includes('private'))) return false;
      if (!owner.declaringType) return true;
      owner=lookup(owner.declaringType,owner);
    }
    return false;
  }
  function accessible(flags,owner) {
    return flags.includes('public') || !exported(owner) && flags.includes('internal') && !flags.includes('private');
  }
  for (const owner of unit.classes) for (const field of owner.fields) {
    if (!field.required) continue;
    if (field.static || field.event || field.modifiers.includes('const'))
      fail('CS0106',owner,'Invalid required modifier on '+field.name);
    if (field.readonly || field.property && !field.set && !field.accessors?.set)
      fail('CS9034',owner,'Required member '+owner.name+'.'+field.name+' must be settable');
    const setter = field.accessors?.set?.modifiers ?? [];
    if (!accessible(field.modifiers,owner) ||
        setter.some(x=>['private','protected','internal'].includes(x)) && !accessible(setter,owner))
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
    const ctors=cls.methods.filter(m=>!m.static && m.name===cls.name);
    const result = {fields,ctors,hasExemption:ctors.some(setsRequired)};
    cache.set(cls,result);
    return result;
  }
  for (const owner of unit.classes) {
    const base=owner.base && lookup(owner.base,owner.baseLexical ?? owner);
    const parent=base && contract(base);
    const own=contract(owner);
    if (own.hasExemption || parent?.hasExemption) {
      for (const ctor of own.ctors.length ? own.ctors : [{}]) {
        if (setsRequired(ctor)) continue;
        const init=ctor.initializer;
        const target=init?.target==='this' ? own : parent;
        if (target?.hasExemption && exempt(target.ctors,init?.args ?? [],true))
          fail('CS9039',owner,'Constructor chaining to SetsRequiredMembers must also carry the attribute',ctor);
      }
    }
    if (!parent) continue;
    const inherited=parent.fields;
    if (!inherited.size) continue;
    for (const member of [...owner.fields,...owner.methods]) {
      if (member.explicitInterface || !inherited.has(member.name) || member.name===owner.name && member.parameters) continue;
      if (member.property && member.modifiers?.includes('override')) {
        if (!member.required) fail('CS9030',owner,'Override of '+member.name+' must also be required',member);
      } else fail('CS9031',owner,'Cannot hide inherited required member '+member.name,member);
    }
  }
  const constrained=unit.classes.some(c=>c.constraints?.some(rule=>rule.types.includes('new()')));
  function checkType(name,owner,node,method) {
    if (!constrained || !name?.includes('<')) return;
    const args=typeArguments(name);
    if (!args.length) return;
    for (const arg of args) if (arg.includes('<')) checkType(arg,owner,node,method);
    const generic=lookup(name,owner);
    if (!generic || generic.generic.length!==args.length) return;
    for (const rule of generic.constraints ?? []) {
      if (!rule.types.includes('new()')) continue;
      const actual=args[generic.generic.indexOf(rule.parameter)];
      if (!actual || owner.generic?.includes(actual) || method?.generic?.includes(actual)) continue;
      const cls=lookup(actual,owner);
      if (!cls) continue;
      const {fields,ctors}=contract(cls);
      if (fields.size && !ctors.some(c=>!c.parameters.length && setsRequired(c)))
        fail('CS9040',owner,actual+' has required members and cannot satisfy new() on '+generic.name,node);
    }
  }
  function checkNew(node,expected,owner,method) {
    const name = node.name || expected;
    if (!name || name==='var' || node.sizes || node.anonymous || name.endsWith('[]')) return;
    if (owner.generic?.includes(name) || method?.generic?.includes(name)) return;
    checkType(name,owner,node,method);
    const cls = lookup(name,owner);
    if (!cls) return;
    const {fields,ctors} = contract(cls);
    if (!fields.size || exempt(ctors,node.args)) return;
    const assigned = new Set();
    for (const item of node.init ?? []) {
      if (item.kind!=='assign' || item.left.kind!=='name') continue;
      const member=item.left.name;
      if (fields.has(member) && item.right.kind==='array' && item.right.initializer)
        fail('CS9036',owner,'A nested initializer does not assign required member '+member,item);
      assigned.add(member);
    }
    for (const [member,type] of fields) if (!assigned.has(member))
      fail('CS9035',owner,"Required member '"+type.name+'.'+member+"' must be set in the object initializer",node);
  }
  return {type:checkType,creation:checkNew};
}
