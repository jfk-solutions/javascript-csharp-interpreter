import { canonical } from './generics.js';

const diagnostics = 'System.Diagnostics';
const conditional = /^(?:global::)?(System\.Diagnostics\.)?Conditional(?:Attribute)?$/;

function recognized(attr,scope,p) {
  if (attr.target && attr.target !== 'method') return false;
  const name = attr.aliasTarget ?? attr.name;
  const match = conditional.exec(name);
  if (!match) return false;
  if (!match[1] && (name.startsWith('global::') ||
      !p.imports(scope).some(u=>!u.static && !u.alias && u.name===diagnostics))) return false;
  // A script declaration can shadow either spelling of the framework attribute.
  function shadows(spelling) {
    const cls = p.lookupType(spelling,scope);
    if (!cls) return false;
    // Single-file lookup also supports unique short names for host entry
    // selection. An unrelated namespace must not hide an imported attribute.
    const ns = cls.namespace;
    return !!match[1] || !ns || scope?.namespace===ns || scope?.namespace?.startsWith(ns+'.') ||
      p.imports(scope).some(u=>!u.alias && (u.name===ns || u.static && u.name===ns+'.'+cls.declaringType));
  }
  return !shadows(name) && (name.endsWith('Attribute') || !shadows(name+'Attribute'));
}

function base(owner,p) {
  return owner?.base && p.lookupType(owner.base,owner.baseLexical ?? owner);
}

function constantField(node,owner,scope,p) {
  const find = type=>type?.fields?.find(f=>f.name===node.name && f.modifiers?.includes('const'));
  if (node.kind==='member') {
    const parts = [];
    let item = node.target;
    while (item?.kind==='member') {
      parts.push(item.name);
      item = item.target;
    }
    if (item?.kind!=='name') return;
    const type = p.lookupType([...parts,item.name].reverse().join('.'),scope);
    const field = find(type);
    if (field) return {field,type};
    return;
  }
  for (let type=owner,depth=0; type && depth<64; type=base(type,p),depth++) {
    const field = find(type);
    if (field) return {field,type};
  }
  for (const directive of p.imports(scope)) {
    if (!directive.static) continue;
    const type = p.lookupType(directive.name,scope);
    const field = find(type);
    if (field) return {field,type};
  }
}

// Read only syntax. Calling the evaluator here could initialize a class or
// invoke a getter merely to decide whether to omit a call.
export {symbolName as constantString};
function symbolName(node,owner,scope,p,budget = {nodes:128,characters:1_000_000}) {
  if (!node || --budget.nodes<0) return;
  if (node.kind==='literal' && typeof node.value==='string' && !node.numericType)
    return node.value;
  if (node.kind==='name' || node.kind==='member') {
    const found = constantField(node,owner,scope,p);
    if (found) return symbolName(found.field.init,found.type,found.field.lexical ?? found.type,p,budget);
  }
  const read = child=>symbolName(child,owner,scope,p,budget);
  if (node.kind==='binary' && node.op==='+') {
    const left = read(node.left), right = read(node.right);
    if (left!==undefined && right!==undefined && (budget.characters-=left.length+right.length)>=0)
      return left+right;
  }
  if (node.kind==='interpolate') {
    let value = '';
    for (const item of node.parts) {
      const part = typeof item==='string' ? item : read(item.expr);
      if (part===undefined || (budget.characters-=part.length)<0) return;
      value += part;
    }
    return value;
  }
}

// Follow only the overridden signature. A same-named overload or a new
// virtual method starts a different slot and has its own conditional status.
function signature(method,owner,p) {
  const scope = method.lexical ?? owner;
  return method.parameters.map(param=>{
    const root = param.type.split(/[.<?\[]/,1)[0];
    const alias = p.imports(scope).findLast(u=>u.alias===root);
    const source = alias ? alias.name+param.type.slice(root.length) : param.type;
    const type = canonical(source.replace(/^global::/,'')).replace(/^(string|object)\?$/,'$1')
      .replace(/[\p{L}_][\p{L}\p{N}_]*/gu,token=>{
        const index = method.generic?.indexOf(token) ?? -1;
        return index<0 ? token : '!'+index;
      });
    return (param.modifier==='params' ? '' : param.modifier ?? '')+':'+type;
  });
}
function overridden(method,owner,p) {
  const shape = signature(method,owner,p);
  for (let type=base(owner,p),depth=0; type && depth<64; type=base(type,p),depth++) {
    for (const candidate of type.methods) {
      if (candidate.name!==method.name || candidate.static || candidate.explicitInterface ||
          candidate.generic?.length!==method.generic?.length || candidate.parameters.length!==shape.length) continue;
      if (!signature(candidate,type,p).every((part,i)=>part===shape[i])) continue;
      if (candidate.modifiers?.some(m=>m==='virtual' || m==='abstract' || m==='override'))
        return {method:candidate,owner:type};
      return;
    }
  }
}

export function conditionalAttributes(p) {
  const cache = new WeakMap();
  return function conditions(method,owner) {
    if (cache.has(method)) return cache.get(method);
    const symbols = new Set();
    let current = {method,owner};
    for (let depth=0; current && depth<64; depth++) {
      const member = current.method;
      const scope = member.lexical ?? current.owner;
      for (const attr of member.attributes ?? []) {
        if (!recognized(attr,scope,p)) continue;
        const name = symbolName(attr.args[0],current.owner,scope,p,{nodes:128,characters:1_000_000});
        if (name!==undefined) symbols.add(name);
      }
      if (!member.modifiers?.includes('override')) break;
      current = overridden(member,current.owner,p);
    }
    const result = symbols.size ? Object.freeze([...symbols]) : undefined;
    cache.set(method,result);
    return result;
  };
}
