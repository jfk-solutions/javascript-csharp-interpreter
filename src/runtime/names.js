import {typePath} from './types.js';

// Encode the arity on every segment so Outer.Inner<T> and Outer<T>.Inner
// remain distinct even though both have one type parameter in metadata.
const segment = (name,arity) => arity ? name + '`' + arity : name;
const pathKey = parts => parts.map(p=>segment(p.name,p.args.length)).join('.');
const openName = (name,arity) => arity ? name+'<'+','.repeat(arity-1)+'>' : name;
function containing(type,format = segment) {
  return [type.namespace,...(type.declaringType?.split('.').map((name,i)=>
    format(name,type.declaringArities?.[i])) ?? [])].filter(Boolean).join('.');
}
function definitionKey(type) {
  return [containing(type),segment(type.name,type.generic?.length)].filter(Boolean).join('.');
}
function fullName(type) {
  return type.closedName ?? [containing(type,openName),openName(type.name,type.generic?.length)]
    .filter(Boolean).join('.');
}

export function names(unit) {
  const qualified = new Map(), short = new Map(), namespaces = new Map();
  for (const type of unit.classes) {
    const key = segment(type.name,type.generic?.length);
    qualified.set(definitionKey(type),type);
    if (!short.has(key)) short.set(key,[]);
    short.get(key).push(type);
    if (type.namespace && !type.declaringType) {
      let node = namespaces;
      for (const part of type.namespace.split('.')) {
        if (!node.has(part)) node.set(part,new Map());
        node = node.get(part);
      }
      node.set(key,type);
    }
  }
  function imports(context) {
    return context?.usings ?? unit.usings;
  }
  function expand(name,context) {
    const key = name.split(/[.<]/,1)[0];
    const alias = imports(context).findLast(u=>u.alias === key);
    return alias ? alias.name + name.slice(key.length) : name;
  }
  function declaring(type) {
    return type.declaringType ? qualified.get(containing(type)) : undefined;
  }
  function nested(parent,key,args) {
    return qualified.get(definitionKey(parent) + '.' + segment(key,args?.length));
  }
  function lookupType(name,context) {
    if (!name) return;
    const path = expand(name,context).replace(/\?$/,'');
    if (path.endsWith(']') || path.startsWith('(')) return;
    const key = pathKey(typePath(path));
    if (context) {
      const parts = definitionKey(context).split('.');
      while (parts.length) {
        const found = qualified.get(parts.join('.') + '.' + key);
        if (found) return found;
        parts.pop();
      }
    }
    const exact = qualified.get(key);
    if (exact) return exact;
    const candidates = new Set();
    for (const u of imports(context)) if (!u.alias && !u.static) {
      const type = qualified.get(u.name + '.' + key);
      if (type) candidates.add(type);
    }
    if (candidates.size > 1) throw new Error('Ambiguous type: ' + path);
    if (candidates.size) return candidates.values().next().value;
    const matches = short.get(key);
    if (matches?.length === 1) return matches[0];
    if (matches?.length) throw new Error('Ambiguous type: ' + path);
  }
  function namespace(path) {
    let node = namespaces;
    for (const part of path.split('.')) {
      node = node.get(part);
      if (!(node instanceof Map)) return;
    }
    return node;
  }
  function namespaceMember(node,key,args) {
    return node.get(segment(key,args?.length));
  }
  function root(name) {
    if (name) {
      const type = lookupType(name);
      if (!type) throw new Error('Expected one matching class');
      const path = expand(name);
      if (!path.includes('<')) return type;
      // Preserve the host's closed argument lists for construction.
      return {...type,closedName:path};
    }
    const matches = unit.classes.filter(c=>!c.declaringType);
    if (matches.length !== 1) throw new Error('Expected one matching class');
    return matches[0];
  }
  return {root,lookupType,namespace,namespaceMember,nested,declaring,expand,imports,fullName};
}
