import { genericMethod } from '../runtime/host.js';
import { tupleFields } from '../runtime/tuples.js';
import { simple, typeArguments } from '../runtime/types.js';

const plain = new Set([
  'bool','char','byte','sbyte','short','ushort','int','uint','long','ulong','nint','nuint',
  'IntPtr','UIntPtr','Int128','UInt128','Half','float','double','decimal','Guid','DateTime',
  'DateTimeOffset','TimeSpan','DateOnly','TimeOnly','DayOfWeek','DateTimeKind','Index','Range',
  'StringComparison','StringSplitOptions','MidpointRounding','TimeSpanStyles','TypeCode',
  'PlatformID','EnvironmentVariableTarget','Base64FormattingOptions',
]);

export function compilerServices({tick,lookupType}) {
  const identities = new WeakMap(), layouts = new WeakMap(), active = new Set();
  let next = 0;

  function GetHashCode(value) {
    tick();
    if (arguments.length !== 1) throw new TypeError('Expected one object');
    if (value == null) return 0;
    if (typeof value === 'object' || typeof value === 'function') {
      if (!identities.has(value)) identities.set(value,++next & 0x7fffffff);
      return identities.get(value);
    }
    // JS primitives have no reference identity. Avoid retaining arbitrary
    // strings or invoking any user-defined GetHashCode or conversion.
    if (typeof value === 'boolean') return value ? 1 : 2;
    if (typeof value === 'bigint') return Number(BigInt.asIntN(32,value)) || 1;
    if (typeof value === 'number') return (value | 0) || 1;
    if (typeof value !== 'string') throw new TypeError('Unsupported scalar');
    let hash = value.length;
    for (let i=0;i<Math.min(value.length,64);i++) {
      tick();
      hash = Math.imul(hash,31) + value.charCodeAt(i) | 0;
    }
    return hash || 1;
  }

  // Only inspect stored fields. No constructors, property reads or static
  // initialization are needed, even for nested closed generic structs.
  function contains(raw,owner,depth) {
    tick();
    if (depth >= 64) throw new RangeError('RuntimeHelpers type depth limit');
    const underlying = raw.replace(/\?$/,'');
    const alias = owner?.usings?.findLast(u=>u.alias === underlying);
    const type = (alias?.name ?? underlying).replace(/\?$/,'');
    if (type.endsWith(']')) return true;
    if (type.endsWith('*')) return false;
    const tuple = tupleFields(type);
    if (tuple) return tuple.some(field=>contains(field.type,owner,depth+1));
    const cls = lookupType(type,owner);
    if (!cls) {
      const name = simple(type);
      if (/^(?:System\.)?\w+$/.test(type) && plain.has(name)) return false;
      if (/^(?:System\.)?(?:Nullable|ValueTuple)(?:<|$)/.test(type) ||
          /^(?:System\.Collections\.Generic\.)?KeyValuePair</.test(type))
        return typeArguments(type).some(arg=>contains(arg,owner,depth+1));
      // Opaque host types are treated conservatively as references.
      return true;
    }
    if (cls.kind === 'enum') return false;
    if (cls.kind !== 'struct' && !cls.recordStruct) return true;
    if (layouts.has(cls)) return layouts.get(cls);
    if (active.has(cls)) throw new TypeError('Recursive struct layout');
    active.add(cls);
    try {
      const result = cls.fields.some(field=>{
        tick();
        if (field.static || field.property && !field.auto) return false;
        return field.refReturn || field.event || contains(field.type,cls,depth+1);
      });
      layouts.set(cls,result);
      return result;
    } finally { active.delete(cls); }
  }

  function inspect(types,owner,args) {
    if (types?.length !== 1 || args.length) throw new TypeError('Expected one type argument and no values');
    return contains(types[0],owner,0);
  }
  const RuntimeHelpers = Object.freeze({
    GetHashCode,
    IsReferenceOrContainsReferences:genericMethod((types,...args)=>inspect(types,undefined,args)),
  });
  return {
    globals:{RuntimeHelpers},
    member(value,key,info = {}) {
      if (value !== RuntimeHelpers) return;
      if (key === 'GetHashCode') return {result:'int',get:()=>GetHashCode};
      if (key === 'IsReferenceOrContainsReferences')
        return {result:'bool',get:()=>(...args)=>inspect(info.types,info.owner,args)};
    },
  };
}
