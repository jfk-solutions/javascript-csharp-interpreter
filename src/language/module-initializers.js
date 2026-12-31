const compiler = 'System.Runtime.CompilerServices';

// Project analysis and execution must agree about implicit entry points.
// Recognize the framework attribute only, never an arbitrary suffix match.
export function moduleInitializers(classes, imports, lookupType) {
  const entries = [];
  for (const owner of classes) {
    for (const method of owner.methods) {
      if (!method.attributes?.length) continue;
      const scope = method.lexical ?? owner;
      const marked = method.attributes.some(attr=>{
        if (attr.target && attr.target !== 'method') return false;
        const name = (attr.aliasTarget ?? attr.name).replace(/^global::/,'').replace(/Attribute$/,'');
        if (name === compiler + '.ModuleInitializer') return true;
        return name === 'ModuleInitializer' &&
          imports(scope).some(u=>!u.alias && !u.static && u.name === compiler) &&
          !lookupType('ModuleInitializerAttribute',scope) && !lookupType('ModuleInitializer',scope);
      });
      if (marked) entries.push({owner,method});
    }
  }
  return entries;
}

export function validateInitializers(entries) {
  for (const {owner,method} of entries) {
    if (!method.static || method.parameters.length || method.generic?.length ||
        owner.generic?.length || owner.declaringArities?.some(Boolean) ||
        method.result !== 'void' || !method.body ||
        !method.modifiers.some(m=>m === 'internal' || m === 'public') ||
        method.modifiers.includes('private'))
      throw new TypeError('Invalid module initializer: '+owner.name+'.'+method.name);
  }
}
