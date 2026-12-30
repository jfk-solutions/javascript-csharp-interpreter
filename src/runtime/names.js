// Imported aliases can name either a type or an entire namespace.
export function names(unit) {
  const qualified = new Map(), short = new Map(), namespaces = new Map();
  const fullName = c=>[c.namespace,c.declaringType,c.name].filter(Boolean).join('.');
  for (const type of unit.classes) {
    const path = fullName(type);
    if (!qualified.has(path)) qualified.set(path,[]);
    qualified.get(path).push(type);
    if (!short.has(type.name)) short.set(type.name,[]);
    short.get(type.name).push(type);
    if (type.namespace && !type.declaringType) {
      let node = namespaces;
      for (const part of type.namespace.split('.')) {
        if (!node.has(part)) node.set(part,new Map());
        node = node.get(part);
      }
      node.set(type.name,type);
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
  function lookupType(name,context) {
    if (!name) return;
    const path = expand(name,context).replace(/\?$/,'');
    let key = '', depth = 0, arity = 0;
    for (const char of path) {
      if (char === '<') { if (!depth++) arity = 1; }
      else if (char === '>') depth--;
      else if (char === ',' && depth === 1) arity++;
      else if (!depth) {
        if (char === '.') arity = 0;
        key += char;
      }
    }
    const pick = list=>list?.find(c=>(c.generic?.length ?? 0) === arity);
    if (context) {
      const parts = fullName(context).split('.');
      while (parts.length) {
        const found = pick(qualified.get(parts.join('.') + '.' + key));
        if (found) return found;
        parts.pop();
      }
    }
    const exact = pick(qualified.get(key));
    if (exact) return exact;
    const candidates = new Set();
    for (const u of imports(context)) if (!u.alias && !u.static) {
      const type = pick(qualified.get(u.name + '.' + key));
      if (type) candidates.add(type);
    }
    if (candidates.size > 1) throw new Error('Ambiguous type: ' + key);
    if (candidates.size) return candidates.values().next().value;
    const matches = short.get(key);
    if (matches?.length === 1) return matches[0];
    if (matches?.length) throw new Error('Ambiguous type: ' + key);
  }
  function namespace(path) {
    let node = namespaces;
    for (const part of path.split('.')) {
      if (!(node instanceof Map)) return;
      node = node.get(part);
    }
    return node;
  }
  function root(name) {
    const matches = unit.classes.filter(c=>name
      ? c.name === name || fullName(c) === name : !c.declaringType);
    if (matches.length !== 1) throw new Error('Expected one matching class');
    return matches[0];
  }
  return {root,lookupType,namespace,expand,imports,fullName};
}
