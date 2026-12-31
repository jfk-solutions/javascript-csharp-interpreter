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
  const groupedImports = new WeakMap(), definitions = new WeakMap();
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
  const keyOf = value=>value.includes('<') ? pathKey(typePath(value)) : value;
  // Sibling directives are not in scope inside a using directive.
  function importPath(u) {
    if (u.globalQualified || !u.namespace) return u.name;
    const prefix = u.namespace.split('.');
    const key = keyOf(u.name);
    while (prefix.length) {
      const start = prefix.join('.')+'.';
      if (namespace(start+key) || qualified.has(start+key) ||
          fileTypes.get(u.sourcePath)?.has(start+key)) return start+u.name;
      prefix.pop();
    }
    return u.name;
  }
  function scopes(context) {
    const usings = imports(context);
    let groups = groupedImports.get(usings);
    if (!groups) {
      groups = {levels:new Map(),aliases:new Set(),statics:[]};
      groupedImports.set(usings,groups);
      for (const u of usings) {
        const scope = u.namespace ?? '';
        if (!groups.levels.has(scope)) groups.levels.set(scope,{aliases:new Map(),imports:[]});
        const group = groups.levels.get(scope);
        const path = importPath(u);
        if (u.alias) {
          groups.aliases.add(u.alias);
          group.aliases.set(u.alias,path);
        } else {
          group.imports.push(keyOf(path));
          if (u.static) groups.statics.push({path,scope});
        }
      }
      // Visible directives form a chain of enclosing namespaces.
      groups.statics.sort((a,b)=>b.scope.length-a.scope.length);
    }
    return groups;
  }
  function expand(name,context) {
    if (name.startsWith('global::')) return name.slice(8);
    const aliases = scopes(context).aliases;
    if (!aliases.size || !aliases.has(name.split(/[.<[?]/,1)[0])) return name;
    return binding(name,context)?.expanded ?? name;
  }
  function declaring(type) {
    return type.declaringType ? indexFor(type).get(containing(type)) : undefined;
  }
  function nested(parent,key,args) {
    return indexFor(parent).get(definitionKey(parent) + '.' + segment(key,args?.length));
  }
  function lookupType(name,context) {
    return binding(name,context)?.type;
  }
  function binding(name,context) {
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
    const absolute = name.startsWith('global::');
    const path = (absolute ? name.slice(8) : name).replace(/\?$/,'');
    if (path.startsWith('(')) return;
    const key = keyOf(path);
    const local = fileTypes.get(context?.sourcePath);
    const find = id=>local?.get(id) ?? qualified.get(id);
    function direct(id) {
      const type = find(id);
      if (type) return {type};
      const space = namespace(id);
      if (space) return {space};
    }
    if (absolute) return {...direct(key),expanded:name.slice(8)};
    const scope = context?.namespace ?? '';
    if (context?.name) {
      let parent = definitionKey(context);
      while (parent.length > scope.length) {
        const type = find(parent+'.'+key);
        if (type) return {type};
        const dot = parent.lastIndexOf('.');
        if (dot < 0) break;
        parent = parent.slice(0,dot);
      }
    }
    const {levels,aliases} = scopes(context);
    const first = aliases.size ? path.split(/[.<[?]/,1)[0] : undefined;
    let level = scope;
    for (;;) {
      const group = levels.get(level);
      const alias = group?.aliases.get(first);
      if (alias) {
        const expanded = alias + name.slice(first.length);
        return {...direct(keyOf(expanded.replace(/\?$/,''))),expanded};
      }
      const match = direct(level ? level+'.'+key : key);
      if (match) return match;
      if (group) {
        let type;
        for (const prefix of group.imports) {
          const candidate = find(prefix+'.'+key);
          if (!candidate) continue;
          if (type && type !== candidate) throw new Error('Ambiguous type: '+path);
          type = candidate;
        }
        if (type) return {type};
      }
      if (!level) break;
      level = level.slice(0,Math.max(0,level.lastIndexOf('.')));
    }
    if (unit.globalUsings && context) return;
    const matches = short.get(key);
    if (matches?.length === 1) return {type:matches[0]};
    if (matches?.length) throw new Error('Ambiguous type: ' + path);
  }
  function namespace(path) {
    if (!namespaces.size || !path.includes('.')) return namespaces.get(path);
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
  return {root,lookupType,namespace,namespaceMember,nested,declaring,expand,imports,fullName,binding,importPath,
    staticImports:context=>scopes(context).statics,namespacePath:node=>namespacePaths.get(node)};
}
