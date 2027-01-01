import { primitiveMatch, simple } from './runtime/types.js';
import { isReference, referenceArgument } from './runtime/references.js';
import { compact } from './integer.js';

export { isReference };

const ranges = new Map(Object.entries({
  sbyte:[-128,127], byte:[0,255], short:[-32768,32767], ushort:[0,65535],
  int:[-2147483648,2147483647], uint:[0,4294967295],
  long:[-(1n<<63n),(1n<<63n)-1n], ulong:[0n,(1n<<64n)-1n]
}));

// An omitted initial value denotes out. Explicit null denotes ref for nullable
// and reference types. Unknown application types remain opaque host values.
export function createReference(type, initial) {
  if (typeof type !== 'string' || !(type = type.trim()) || ['void','var'].includes(type))
    throw new TypeError('Expected a reference type name');
  const underlying = /^(?:System\.)?Nullable<(.+)>$/.exec(type)?.[1];
  const name = simple(underlying ?? type);
  const wide = name === 'long' || name === 'ulong';
  const nullable = underlying !== undefined || type.endsWith('?') || !(ranges.has(name) ||
    ['nint','nuint','bool','char','float','double','decimal','DateTime','TimeSpan','Guid'].includes(name));
  let current;
  function write(value) {
    // The cell declares signedness. The magnitude of a host bigint alone
    // cannot distinguish positive Int64 values from UInt64 values.
    if (wide && value !== null) {
      if (typeof value !== 'bigint' && !Number.isInteger(value))
        throw new TypeError('Expected a value of type ' + type);
      if (typeof value === 'number' && !Number.isSafeInteger(value))
        throw new RangeError('Use bigint for an exact ' + type + ' value');
    } else if (isReference(value) || value === undefined ||
        (value === null ? !nullable : primitiveMatch(value,type) === false)) {
      throw new TypeError('Expected a value of type ' + type);
    }
    const range = ranges.get(name);
    if (value !== null && range && (value < range[0] || value > range[1]))
      throw new RangeError('Value outside supported range for ' + type);
    current = wide && typeof value === 'bigint' ? compact(value) : value;
  }
  const initialized = arguments.length > 1;
  if (initialized) write(initial);
  return referenceArgument(type,initialized ? 'ref' : 'out',()=>current,write);
}
