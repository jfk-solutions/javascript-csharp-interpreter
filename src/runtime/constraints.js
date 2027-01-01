import {simple,typeArguments} from './types.js';
import {canonical,projection,widening} from './generics.js';
import {scriptAssignable} from './assignability.js';
import {exceptionBase,exceptionNames} from './errors.js';
import {setsRequired} from '../semantics/required.js';

const valueTypes = new Set([...widening.keys(),'bool','Guid','DateTime','DateTimeOffset','TimeSpan','DateOnly','TimeOnly','ValueTuple','KeyValuePair','Index','Range']);
const isValue = (type,cls)=>cls ? cls.kind==='struct' || cls.kind==='union' || cls.kind==='enum' || cls.recordStruct :
  valueTypes.has(simple(type)) || type.startsWith('(');

// Follow the same CLR hierarchy used by catch clauses. Resolve script bases
// first so a local declaration named InvalidOperationException cannot inherit
// System.Exception merely by sharing its name.
function exceptionName(type) {
  if (!type || !/Exception\??$/.test(type)) return;
  const name = type.replace(/^(?:global::)?System(?:\.\w+)*\./,'').replace(/\?$/,'');
  if (name==='Exception' || exceptionBase(name)) return name;
}
function exceptionAssignable(actual,cls,target,lookupType,tick) {
  for (let depth=0;cls;depth++) {
    tick();
    if (depth>=64) throw new RangeError('Constraint depth limit');
    if (!cls.base) return false;
    actual = cls.base;
    cls = lookupType(actual,cls.baseLexical ?? cls);
  }
  for (let name=exceptionName(actual);name;name=exceptionBase(name))
    if (name===target) return true;
  return false;
}

function constructible(type,cls,lookupType) {
  if (cls && !cls.methods.some(m=>m.name===cls.name && !m.static && !m.parameters.length && setsRequired(m))) {
    const seen=new Set();
    for (let current=cls;current;current=current.base && lookupType(current.base,current.baseLexical ?? current)) {
      if (seen.has(current) || seen.size>=256 || current.fields.some(field=>field.required)) return false;
      seen.add(current);
    }
  }
  if (isValue(type,cls)) return true;
  if (!cls) return ['object','List','Dictionary','HashSet','Stack','Queue','StringBuilder','Random'].includes(simple(type)) ||
    exceptionNames.includes(exceptionName(type));
  if (cls.static || cls.modifiers?.includes('abstract') || !['class','record'].includes(cls.kind)) return false;
  const ctors = cls.methods.filter(m=>m.name===cls.name && !m.static);
  return !ctors.length || ctors.some(m=>!m.parameters.length && (!m.modifiers || m.modifiers.includes('public')));
}

// Inspect declarations only. Probing a rejected overload must not run a
// constructor, a static initializer or any user-defined conversion.
export function satisfiesConstraints(declaration,owner,lookupType,tick) {
  if (!declaration.constraints?.length) return true;
  const visited = new Map();
  function unmanaged(name,cls,depth=0) {
    tick();
    if (depth>=64) throw new RangeError('Constraint depth limit');
    if (name.endsWith('*')) return true;
    if (name.endsWith('?') || !isValue(name,cls)) return false;
    if (!cls) return !name.startsWith('(') && typeArguments(name).every(t=>unmanaged(t,lookupType(t,owner),depth+1));
    if (cls.kind==='enum') return true;
    if (visited.has(cls)) return visited.get(cls);
    visited.set(cls,false);
    const result = cls.fields.every(f=>f.static || unmanaged(f.type,lookupType(f.type,cls),depth+1));
    visited.set(cls,result);
    return result;
  }
  return declaration.constraints.every(({parameter,types})=>{
    const actual = declaration.closedTypes?.[declaration.generic.indexOf(parameter)];
    if (!actual) return false;
    const cls = lookupType(actual,owner);
    const value = isValue(actual,cls);
    if (cls?.modifiers?.includes('ref') && !types.includes('allows ref struct')) return false;
    return types.every(bound=>{
      tick();
      switch (bound) {
        case 'class': case 'class?': return !value && simple(actual)!=='Nullable';
        case 'struct': return value && !actual.endsWith('?');
        case 'new()': return constructible(actual,cls,lookupType);
        case 'unmanaged': return unmanaged(actual,cls);
        // Nullable warnings do not remove a candidate from overload resolution.
        case 'notnull': case 'default': case 'allows ref struct': return true;
      }
      const desired = lookupType(bound,owner);
      if (desired) return scriptAssignable(cls,desired,lookupType);
      const exception = exceptionName(bound);
      if (exception) return exceptionAssignable(actual,cls,exception,lookupType,tick);
      const target = simple(bound);
      if (actual===canonical(bound) || target==='object') return true;
      if (target==='Enum') return cls?.kind==='enum';
      if (target==='ValueType') return value;
      if (target==='IUnion' && cls?.kind==='union') return true;
      if (target==='Delegate' || target==='MulticastDelegate')
        return cls?.kind==='delegate' || ['Func','Action','Predicate','Converter'].includes(simple(actual));
      if (cls) return cls.bases.some(b=>canonical(b)===canonical(bound));
      const args = typeArguments(bound);
      const projected = projection(target,actual);
      if (projected) return !args.length || projected.join(',')===args.map(canonical).join(',');
      if (target==='IEquatable' || target==='IComparable')
        return (value || simple(actual)==='string') && (!args.length || canonical(args[0])===actual);
      return target==='IFormattable' && value && !['bool','char'].includes(simple(actual));
    });
  });
}
