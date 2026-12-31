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

  return value=>{
    const type = p.scriptType(value);
    if (type && !owners.has(type)) owners.set(type,implicitOwner(type));
    const declaring = owners.get(type);
    if (!declaring && p.disposeExplicit(value)) return;
    // Keep virtual dispatch active for overrides. CLR and host resources
    // without a script declaration still use the ordinary member boundary.
    p.member(value,'Dispose',{call:true,declaring}).get()();
  };
}
