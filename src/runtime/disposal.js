// A using statement dispatches IDisposable.Dispose through the class that
// mapped the interface. A derived 'new Dispose' only changes that mapping
// when the derived class lists IDisposable (or a derived interface) again.
export function disposal(p) {
  const owners = new WeakMap();

  function disposable(name,scope) {
    const type = p.expand(name,scope).replace(/^global::/,'');
    return type === 'IDisposable' || type === 'System.IDisposable';
  }

  function declaresContract(owner) {
    const interfaces = new Set([owner]);
    for (const type of interfaces) {
      for (const name of type.bases) {
        p.tick();
        if (disposable(name,type)) return true;
        const base = p.lookupType(name,type);
        if (base?.kind === 'interface') interfaces.add(base);
        if (interfaces.size > 256) throw new RangeError('Interface traversal limit');
      }
    }
    return false;
  }

  function implicitOwner(type) {
    let mapped = false;
    for (let owner=type;owner && owner.kind !== 'interface';
        owner=owner.base && p.lookupType(owner.base,owner.baseLexical ?? owner)) {
      p.tick();
      mapped ||= declaresContract(owner);
      if (!mapped) continue;
      let found = false;
      for (const method of owner.methods) {
        if (method.name !== 'Dispose' || method.static || method.params.length || method.generic?.length) continue;
        if (method.explicitInterface) {
          if (disposable(method.explicitInterface,method.lexical ?? owner)) return;
        } else if (method.modifiers.includes('public')) found = true;
      }
      if (found) return owner;
    }
  }

  return (value,enumerator=false)=>{
    const type = p.scriptType(value);
    // A ref struct enumerator can use the Dispose pattern even without
    // IDisposable. Prefer its accessible pattern to an explicit mapping.
    if (enumerator && type?.modifiers.includes('ref') && type.methods.some(method=>
        method.name==='Dispose' && !method.static && !method.explicitInterface &&
        method.result==='void' && !method.generic?.length &&
        (method.modifiers.includes('public') || method.modifiers.includes('internal')) &&
        method.parameters.every(param=>param.init || param.modifier==='params'))) {
      return p.member(value,'Dispose',{call:true}).get()();
    }
    if (type && !owners.has(type)) owners.set(type,implicitOwner(type));
    const declaring = owners.get(type);
    if (!declaring && p.disposeExplicit(value)) return;
    // Ordinary script enumerators need the actual interface contract.
    // Host enumerators expose cleanup explicitly as an optional own member.
    if (enumerator && type && !declaring) return;
    // Keep virtual dispatch active for overrides. CLR and host resources
    // without a script declaration still use the ordinary member boundary.
    p.member(value,'Dispose',{call:true,declaring,optional:enumerator})?.get()();
  };
}
