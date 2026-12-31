import { genericMethod, withCallContext } from '../runtime/host.js';
import { spanAccess } from '../runtime/spans.js';
import { isDecimal } from '../decimal.js';
import { format, registerFormatter } from './system/strings.js';
import { formatDate, formatTimeSpan, isTimeSpan } from './system/dates.js';
import { tupleFields } from '../runtime/tuples.js';
import { simple, typeArguments } from '../runtime/types.js';

const plain = new Set([
  'bool','char','byte','sbyte','short','ushort','int','uint','long','ulong','nint','nuint',
  'IntPtr','UIntPtr','Int128','UInt128','Half','float','double','decimal','Guid','DateTime',
  'DateTimeOffset','TimeSpan','DateOnly','TimeOnly','DayOfWeek','DateTimeKind','Index','Range',
  'StringComparison','StringSplitOptions','MidpointRounding','TimeSpanStyles','TypeCode',
  'PlatformID','EnvironmentVariableTarget','Base64FormattingOptions',
]);

const limit = 1048576;
const charSpan = /^(?:ReadOnly)?Span<(?:char|(?:System\.)?Char)>$/;

function readChars(span,count,tick) {
  if (!charSpan.test(span.type)) throw new TypeError('Expected a character span');
  if (count > limit) throw new RangeError('Interpolated string length limit');
  let text = '';
  for (let i=0;i<count;i++) {
    tick();
    const item = span.at(i).get();
    if (typeof item !== 'string' || item.length !== 1) throw new TypeError('Expected a character');
    text += item;
  }
  return text;
}

// Only consume the interpreter's scalar format data. Custom providers must
// never implicitly dispatch arbitrary host getters or formatting callbacks.
function formatted(value,spec,type,provider) {
  if (provider != null) {
    if (value instanceof Date) return formatDate(value,spec,provider);
    if (isTimeSpan(value)) return formatTimeSpan(value,spec,provider);
    if (typeof value === 'number' || typeof value === 'bigint' || isDecimal(value)) {
      const info = Object.getOwnPropertyDescriptor(provider,'NumberFormat')?.value ?? provider;
      const decimal = Object.getOwnPropertyDescriptor(info,'NumberDecimalSeparator')?.value;
      const group = Object.getOwnPropertyDescriptor(info,'NumberGroupSeparator')?.value;
      if (typeof decimal === 'string' && decimal.length === 1 && typeof group === 'string' && group.length <= 1)
        return format(value,spec,type).replace(/[.,]/g,c=>c==='.' ? decimal : group);
    }
  }
  return format(value,spec,type);
}

function handlerFactory(tick,tag,isType) {
  return function DefaultInterpolatedStringHandler(...args) {
    // The counts are compiler estimates, never allocation requests.
    if (args.length === 1 || args.length > 4 || args.slice(0,2).some(n=>!Number.isInteger(n) || n<0 || n>2147483647))
      throw new TypeError('Expected literal length and formatted count');
    const types = isType?.hostTypes?.get(args[2]);
    let provider = types?.includes('IFormatProvider') ? args[2] : undefined;
    let buffer = spanAccess(args[3]), text = '', length = 0;
    if (args.length === 4 && (!buffer || buffer.type.startsWith('ReadOnly') || !charSpan.test(buffer.type)))
      throw new TypeError('Expected a writable character span');
    function ToString() {
      return buffer ? readChars(buffer,length,tick) : text;
    }
    function Clear() {
      buffer = provider = undefined;
      text = '';
      length = 0;
    }
    function append(value,alignment) {
      tick();
      const width = Math.abs(alignment);
      if (length + Math.max(width,value.length) > limit) throw new RangeError('Interpolated string length limit');
      const part = alignment < 0 ? value.padEnd(width) : value.padStart(width);
      if (buffer && length + part.length > buffer.length) {
        text = ToString();
        buffer = undefined;
      }
      if (buffer) {
        for (let i=0;i<part.length;i++) {
          tick();
          buffer.at(length+i).set(part[i]);
        }
      } else text += part;
      length += part.length;
    }
    function appendFormatted(_,hints,...values) {
      const [value,second,third] = values;
      const alignment = typeof second === 'number' ? second : 0;
      const spec = typeof second === 'number' ? third : second;
      if (!values.length || values.length > 3 || values.length === 3 && typeof second !== 'number' ||
          !Number.isInteger(alignment) || spec != null && typeof spec !== 'string')
        throw new TypeError('Invalid AppendFormatted arguments');
      if (Math.abs(alignment) > limit-length || spec?.length > 1024) throw new RangeError('Interpolated string format limit');
      const type = hints[0]?.boxedType ?? hints[0]?.type;
      const span = spanAccess(value,type);
      append(span ? readChars(span,span.length,tick) : formatted(value,spec,type,provider),alignment);
    }
    const result = Object.freeze({
      AppendLiteral(value) {
        if (typeof value !== 'string') throw new TypeError('Expected a literal string');
        append(value,0);
      },
      AppendFormatted:withCallContext((...values)=>appendFormatted(null,[],...values),appendFormatted),
      ToString, Clear,
      ToStringAndClear() {
        const output = ToString();
        Clear();
        return output;
      },
    });
    registerFormatter(result,ToString);
    tag?.(result,'DefaultInterpolatedStringHandler','System.Runtime.CompilerServices.DefaultInterpolatedStringHandler');
    return result;
  };
}

export function compilerServices({tick,lookupType,tag,isType}) {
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
    classes:{DefaultInterpolatedStringHandler:handlerFactory(tick,tag,isType)},
    member(value,key,info = {}) {
      if (value !== RuntimeHelpers) return;
      if (key === 'GetHashCode') return {result:'int',get:()=>GetHashCode};
      if (key === 'IsReferenceOrContainsReferences')
        return {result:'bool',get:()=>(...args)=>inspect(info.types,info.owner,args)};
    },
  };
}
