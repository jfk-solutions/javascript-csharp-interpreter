const requiresImplementation = new Set([
  'public','protected','internal','private','extern','virtual','override','sealed','new','abstract'
]);

// Only the optional form of a defining partial declaration is removed.
// Implementations have already been merged by the declaration parser.
export function erasable(method) {
  return !!method.partial && !method.body && method.result==='void' &&
    !method.explicitInterface && !method.refReturn &&
    !method.modifiers?.some(m=>requiresImplementation.has(m)) &&
    !method.parameters.some(p=>p.modifier==='out');
}

// Conditional calls disappear before evaluating even the receiver. Resolve
// method groups from declarations and local cell metadata only. In particular,
// never obtain a bound method via member(), reference() or staticObject().
// A caller resolving a contextual invocation may also accept a delegate
// field or local. Omission checks continue to see method groups only.
export function conditionalTargets(p,includeValue) {
  const optional = new WeakMap();
  function partials(type,name) {
    if (!type.partial) return;
    let table = optional.get(type);
    if (!table) {
      optional.set(type,table = new Map());
      for (const method of type.methods) if (erasable(method)) {
        if (!table.has(method.name)) table.set(method.name,[]);
        table.get(method.name).push(method);
      }
    }
    return table.get(name);
  }

  function local(locals,name) {
    for (let frame=locals;frame;frame=frame.parent) {
      const slot = frame.bindings.get(name);
      if (slot) return slot;
    }
  }

  function base(type) {
    return type?.base && p.lookupType(type.base,type.baseLexical ?? type);
  }

  // Keep the declaring type so overload resolution can use the appropriate
  // parameter names, constants and inherited Conditional attributes.
  function levels(type,name,mode) {
    const groups = [];
    for (let depth=0;type;type=base(type)) {
      if (++depth>64) throw new RangeError('Conditional method inheritance limit');
      p.tick();
      const field = type.fields.find(f=>f.name===name && !f.explicitInterface &&
          (mode===undefined || !!f.static===mode));
      if (field) {
        if (!groups.length && includeValue?.(field,field.lexical ?? type)) groups.push({owner:type,field});
        return groups.length ? groups : null;
      }
      const instance = mode===true ? undefined : p.methodsFor(type,name,false);
      const statics = mode===false ? undefined : p.methodsFor(type,name,true);
      const omitted = partials(type,name)?.filter(m=>mode===undefined || !!m.static===mode);
      let methods = instance && statics ? instance.concat(statics) : instance ?? statics;
      if (omitted?.length) methods = methods ? methods.concat(omitted) : omitted;
      if (methods?.length) groups.push({owner:type,methods});
    }
    return groups;
  }

  function staticPath(node,locals) {
    const path = [];
    while (node?.kind==='member' || node?.kind==='name') {
      if (node.receiver || node.optional) return;
      p.tick();
      path.push(node.name+(node.typeArgs?.length ? '<'+node.typeArgs.join(',')+'>' : ''));
      if (node.kind==='name') {
        if (!node.global && !node.aliasRoot && local(locals,node.name)) return;
        return (node.global ? 'global::' : '')+path.reverse().join('.');
      }
      node = node.target;
    }
  }

  return function resolve(node,locals) {
    const callee = node.kind==='call' ? node.callee : node;
    const {name,target} = callee;
    const declaring = locals.declaring ?? p.scriptType(locals.receiver);
    const owner = locals.owner ?? declaring;
    if (callee.kind==='name') {
      const slot = local(locals,name);
      if (slot?.localMethod) return [{owner,methods:[slot.localMethod]}];
      if (slot) return includeValue?.(slot,owner,true) ? [{owner,slot}] : undefined;
      for (let type=declaring;type;type=type.enclosing) {
        const groups = levels(type,name,type===declaring ? undefined : true);
        if (!groups) return;
        if (groups.length) return groups;
      }
      const imports = [];
      for (const {path} of p.staticImports(owner)) {
        const type = p.lookupType('global::'+path,owner);
        if (type) imports.push(...(levels(type,name,true) ?? []));
      }
      return imports.length ? imports : undefined;
    }
    if (callee.kind!=='member') return;
    let type, isStatic = false;
    if (target.receiver) type = target.name==='base' ? base(declaring) : declaring;
    else {
      const hint = p.staticHint(target,locals);
      if (hint?.type) type = p.lookupType(hint.type,hint.typeOwner ?? owner);
      else {
        const path = staticPath(target,locals);
        if (path) type = p.lookupType(path,owner);
        isStatic = true;
      }
    }
    if (!type) return;
    const groups = levels(type,name,isStatic);
    return groups?.length ? groups : undefined;
  };
}
