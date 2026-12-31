import { primitiveMatch, simple } from './runtime/types.js';
import { isReference, referenceArgument } from './runtime/references.js';

export { isReference };

const ranges = new Map(Object.entries({
  sbyte:[-128,127], byte:[0,255], short:[-32768,32767], ushort:[0,65535],
  int:[-2147483648,2147483647], uint:[0,4294967295],
  long:[Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER], ulong:[0,Number.MAX_SAFE_INTEGER]
}));

// An omitted initial value denotes out. Explicit null denotes ref for nullable
// and reference types. Unknown application types remain opaque host values.
export function createReference(type, initial) {
  if (typeof type !== 'string' || !(type = type.trim()) || ['void','var'].includes(type))
    throw new TypeError('Expected a reference type name');
  const name = simple(type);
  const nullable = type.endsWith('?') || !(ranges.has(name) ||
    ['nint','nuint','bool','char','float','double','decimal','DateTime','TimeSpan','Guid'].includes(name));
  let current;
  function write(value) {
    if (isReference(value) || value === undefined ||
        (value === null ? !nullable : primitiveMatch(value,type) === false))
      throw new TypeError('Expected a value of type ' + type);
    const range = ranges.get(name);
    if (value !== null && range && (value < range[0] || value > range[1]))
      throw new RangeError('Value outside supported range for ' + type);
    current = value;
  }
  const initialized = arguments.length > 1;
  if (initialized) write(initial);
  return referenceArgument(type,initialized ? 'ref' : 'out',()=>current,write);
}
