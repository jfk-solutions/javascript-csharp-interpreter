import { collectionAssignable, scriptAssignable } from '../runtime/assignability.js';
import { projection } from '../runtime/generics.js';

const generic = 'System.Collections.Generic';
const arrayInterfaces = new Set(['IEnumerable','IList','ICollection','IReadOnlyList','IReadOnlyCollection']);
const covariant = new Set(['IEnumerable','IReadOnlyList','IReadOnlyCollection']);
const legacyInterfaces = new Set(['IEnumerable','IList','ICollection','IDictionary']);
const legacyLists = new Set(['IList','ArrayList']);
const legacyDictionaries = new Set(['IDictionary','Hashtable','SortedList']);
const genericDictionaries = new Set(['Dictionary','SortedList','SortedDictionary','ConcurrentDictionary']);
const reduced = new Map([
  ['System.SByte','System.Byte'], ['System.UInt16','System.Int16'], ['System.UInt32','System.Int32'],
  ['System.UInt64','System.Int64'], ['System.UIntPtr','System.IntPtr']
]);

function collectionKind(type) {
  if (type.Namespace && ![generic,'System.Collections.Concurrent','System.Collections.Immutable'].includes(type.Namespace))
    return;
  return type.Name.split('`',1)[0];
}

function legacyCollection(target,source,sourceName) {
  const list = target==='IList', dictionary = target==='IDictionary';
  if (source.IsArray || source.FullName==='System.Array') return !dictionary;
  if (source.FullName==='System.String') return target==='IEnumerable';
  if (!source.IsGenericType) {
    if (source.Namespace && source.Namespace!=='System.Collections') return false;
    if (legacyLists.has(source.Name)) return !dictionary;
    if (legacyDictionaries.has(source.Name)) return !list;
    return !list && !dictionary && ['ICollection','Stack','Queue'].includes(source.Name);
  }
  const kind = collectionKind(source);
  if (!kind) return false;
  if (kind==='List') return !dictionary;
  if (genericDictionaries.has(kind)) return !list;
  if (list || dictionary) return false;
  if (['Queue','Stack','ConcurrentQueue','ConcurrentStack','BlockingCollection'].includes(kind)) return true;
  return target==='IEnumerable' && (kind==='IEnumerable' || !!projection('IEnumerable',sourceName));
}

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

  // CLR vectors implement all five interfaces even for covariant element
  // conversions. Ordinary IList<T> and ICollection<T> remain invariant.
  function arrayElement(target,source,depth) {
    if (target===source) return true;
    if (target.IsValueType || source.IsValueType)
      return target.IsPrimitive && source.IsPrimitive &&
        (reduced.get(target.FullName) ?? target.FullName)===(reduced.get(source.FullName) ?? source.FullName);
    return assignable(target,source,depth+1);
  }

  function assignable(target,source,depth=0) {
    if (!sourceNames.has(source) || !sourceNames.has(target)) return false;
    if (target === source || target.FullName === 'System.Object') return true;
    if (depth>64) throw new RangeError('Type relationship depth limit exceeded');
    tick();
    if (target.IsArray) {
      if (!source.IsArray || target.GetArrayRank() !== source.GetArrayRank()) return false;
      return arrayElement(target.GetElementType(),source.GetElementType(),depth);
    }
    if (target.IsConstructedGenericType && target.FullName.startsWith('System.Nullable`1'))
      return target.GenericTypeArguments[0] === source;
    const cls = declarations.get(source);
    if (!declarations.has(target) && !cls) {
      if ((!target.Namespace || target.Namespace==='System.Collections') && legacyInterfaces.has(target.Name))
        return legacyCollection(target.Name,source,sourceNames.get(source));
      if (target.IsConstructedGenericType && (!target.Namespace || target.Namespace===generic)) {
        const kind = collectionKind(target);
        const [to] = target.GenericTypeArguments;
        if (arrayInterfaces.has(kind) && source.IsArray)
          return target.Name===kind+'`1' && source.GetArrayRank()===1 && arrayElement(to,source.GetElementType(),depth);
        if (source.FullName==='System.String')
          return target.Name==='IEnumerable`1' && to.FullName==='System.Char';
        if (source.IsConstructedGenericType && collectionKind(source)) {
          if (covariant.has(kind) && target.Name===kind+'`1' && source.Name.endsWith('`1') &&
              (target.Name===source.Name || projection(kind,sourceNames.get(source)))) {
            const [from] = source.GenericTypeArguments;
            return to===from || !to.IsValueType && !from.IsValueType && assignable(to,from,depth+1);
          }
          if (target.IsInterface || kind==='IReadOnlySet')
            return !!collectionAssignable([sourceNames.get(source)],sourceNames.get(target),lookupType);
        }
      }
    }
    if (!target.IsInterface) return subclass(source,target);
    if (target.FullName === 'System.Runtime.CompilerServices.IUnion' && cls?.kind === 'union') return true;
    if (declarations.has(target)) return scriptAssignable(cls,declarations.get(target),lookupType);
    return false;
  }
  return {assignable,subclass};
}
