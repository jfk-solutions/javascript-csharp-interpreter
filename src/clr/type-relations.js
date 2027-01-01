import { collectionAssignable, scriptAssignable } from '../runtime/assignability.js';

export function typeRelations({sourceNames,declarations,tick,lookupType}) {
  // Reject foreign descriptors before reading any properties from them.
  function subclass(source,target) {
    if (!sourceNames.has(source) || !sourceNames.has(target) || source === target || target.IsInterface) return false;
    if (target.FullName === 'System.Object') return true;
    let depth = 0;
    for (let base = source.BaseType; base; base = base.BaseType) {
      tick();
      if (++depth > 64) throw new RangeError('Inheritance depth limit exceeded');
      if (base === target) return true;
    }
    return false;
  }

  function assignable(target,source) {
    if (!sourceNames.has(source) || !sourceNames.has(target)) return false;
    if (target === source || target.FullName === 'System.Object') return true;
    if (target.IsArray) {
      if (!source.IsArray || target.GetArrayRank() !== source.GetArrayRank()) return false;
      const to = target.GetElementType(), from = source.GetElementType();
      return !to.IsValueType && !from.IsValueType && assignable(to,from);
    }
    if (target.IsConstructedGenericType && target.FullName.startsWith('System.Nullable`1'))
      return target.GenericTypeArguments[0] === source;
    if (!target.IsInterface) return subclass(source,target);
    const cls = declarations.get(source);
    if (target.FullName === 'System.Runtime.CompilerServices.IUnion' && cls?.kind === 'union') return true;
    if (declarations.has(target)) return scriptAssignable(cls,declarations.get(target),lookupType);
    if (target.IsConstructedGenericType && !cls)
      return !!collectionAssignable([sourceNames.get(source)],sourceNames.get(target),lookupType);
    return false;
  }
  return {assignable,subclass};
}
