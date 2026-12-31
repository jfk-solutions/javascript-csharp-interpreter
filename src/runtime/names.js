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
  const fileTypes = new Map(), namespacePaths = new WeakMap();
  const aliases = new WeakMap(), definitions = new WeakMap();
  let remaining = 4096;
  // A file's private definitions overlay the shared index. Keep nested
  // lookups in the index of the actual parent, even when it is shadowed.
  function indexFor(type) {
    if (!type.fileLocal) return qualified;
    if (!fileTypes.has(type.sourcePath)) fileTypes.set(type.sourcePath,new Map());
    return fileTypes.get(type.sourcePath);
  }
  for (const type of unit.classes) {
    const key = segment(type.name,type.generic?.length);
    const index = indexFor(type);
    index.set(definitionKey(type),type);
    if (index === qualified) {
      if (!short.has(key)) short.set(key,[]);
      short.get(key).push(type);
    }
    if (type.namespace && !type.declaringType) {
      let node = namespaces;
      let path = '';
      for (const part of type.namespace.split('.')) {
        path += part + '.';
        if (!node.has(part)) node.set(part,new Map());
        node = node.get(part);
        namespacePaths.set(node,path);
      }
    }
  }
  function imports(context) {
    return context?.usings ?? unit.globalUsings ?? unit.usings;
  }
  function expand(name,context) {
    const usings = imports(context);
    let map = aliases.get(usings);
    if (!map) {
      aliases.set(usings,map = new Map());
      for (const u of usings) if (u.alias) map.set(u.alias,u);
    }
    if (!map.size) return name;
    const key = name.split(/[.<]/,1)[0];
    const alias = map.get(key);
    return alias ? alias.name + name.slice(key.length) : name;
  }
  function declaring(type) {
    return type.declaringType ? indexFor(type).get(containing(type)) : undefined;
  }
  function nested(parent,key,args) {
    return indexFor(parent).get(definitionKey(parent) + '.' + segment(key,args?.length));
  }
  function lookupType(name,context) {
    if (!name) return;
    // Definition resolution depends on lexical scope (including source file
    // and aliases). Cache misses too, without retaining unbounded type names.
    // Closing a generic type and its instantiation limits remain separate.
    const scope = context ?? unit;
    const cache = definitions.get(scope);
    if (cache?.has(name)) return cache.get(name);
    const result = resolve(name,context);
    if (remaining && name.length <= 256) {
      if (cache) cache.set(name,result);
      else definitions.set(scope,new Map([[name,result]]));
      remaining--;
    }
    return result;
  }
  function resolve(name,context) {
    const path = expand(name,context).replace(/\?$/,'');
    if (path.endsWith(']') || path.startsWith('(')) return;
    const key = path.includes('<') ? pathKey(typePath(path)) : path;
    const local = fileTypes.get(context?.sourcePath);
    const find = key=>local?.get(key) ?? qualified.get(key);
    if (context) {
      const parts = (context.name ? definitionKey(context) : context.namespace ?? '').split('.').filter(Boolean);
      while (parts.length) {
        const found = find(parts.join('.') + '.' + key);
        if (found) return found;
        parts.pop();
      }
    }
    const exact = find(key);
    if (exact) return exact;
    const candidates = new Set();
    for (const u of imports(context)) if (!u.alias && !u.static) {
      const type = find(u.name + '.' + key);
      if (type) candidates.add(type);
    }
    if (candidates.size > 1) throw new Error('Ambiguous type: ' + path);
    if (candidates.size) return candidates.values().next().value;
    if (unit.globalUsings && context) return;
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
  function namespaceMember(node,key,args,context) {
    const member = segment(key,args?.length);
    const path = namespacePaths.get(node) + member;
    return node.get(member) ?? fileTypes.get(context?.sourcePath)?.get(path) ?? qualified.get(path);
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
    const matches = unit.classes.filter(c=>!c.declaringType && !c.fileLocal);
    if (matches.length !== 1) throw new Error('Expected one matching class');
    return matches[0];
  }
  return {root,lookupType,namespace,namespaceMember,nested,declaring,expand,imports,fullName,
    namespacePath:node=>namespacePaths.get(node)};
}
