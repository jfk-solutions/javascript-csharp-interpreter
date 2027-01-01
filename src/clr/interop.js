import { Thrown } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { simple } from '../runtime/types.js';
import { isDecimal } from '../decimal.js';
import { layouts } from '../runtime/layout.js';
import { platform } from './platform.js';

// Unmanaged layouts with default packing 8 and ANSI char fields.
// No host object properties, native handles or memory contents are consulted.
const LayoutKind = Object.freeze({ Sequential: 0, Explicit: 2, Auto: 3 });
function invalid(message) {
  throw new Thrown({ Name:'ArgumentException', Message:'Marshal layout: ' + message });
}

function scalarType(value, hint) {
  if (isDecimal(value)) return 'decimal';
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'string' && simple(hint) === 'char' && value.length === 1) return 'char';
  if (typeof value === 'number' || typeof value === 'bigint') {
    if (hint && !['object','Object','System.Object','dynamic','var'].includes(hint)) return hint;
    if (typeof value === 'bigint') return 'long';
    if (!Number.isSafeInteger(value)) return 'double';
    return value >= -2147483648 && value <= 2147483647 ? 'int' : 'long';
  }
  invalid('Expected a numeric value, type descriptor or struct');
}

export function interop(context) {
  const support = platform(context);
  const resolve = layouts(context,invalid);
  function sizeMethod(types, owner) {
    function size([hint], ...args) {
      context.tick();
      if (types.length > 1 || args.length > 1 || (!types.length && !args.length))
        invalid('Expected one type or value');
      if (!args.length) return resolve(types[0], owner).size;
      const [value] = args;
      if (value == null)
        throw new Thrown({Name:'ArgumentNullException', Message:'Marshal.SizeOf requires a non-null value'});
      const descriptor = context.descriptorType(value);
      if (descriptor !== undefined) {
        if (types.length) invalid('Type descriptors require the non-generic overload');
        return resolve(descriptor, owner).size;
      }
      const declaration = context.scriptType(value);
      const type = declaration ?? scalarType(value, types[0] ?? hint);
      if (types.length && declaration && context.lookupType(types[0], owner) !== declaration)
        invalid('Value does not match the specified struct');
      return resolve(type, owner).size;
    }
    return withArgumentTypes((...args) => size([], ...args), size);
  }
  function offsetMethod(types,owner) {
    return (...args)=>{
      context.tick();
      if (types.length>1 || args.length!==2-types.length)
        throw new Thrown({Name:'ArgumentException',Message:'Marshal.OffsetOf requires a type and field name'});
      const field = args.at(-1);
      if (field==null || !types.length && args[0]==null)
        throw new Thrown({Name:'ArgumentNullException',Message:'Marshal.OffsetOf requires a type and field name'});
      const type = types.length ? types[0] : context.descriptorType(args[0]);
      if (type!==undefined && typeof field==='string') {
        const offset = resolve(type,owner).offsets?.get(field);
        if (offset!==undefined) return offset;
      }
      throw new Thrown({Name:'ArgumentException',Message:'Marshal.OffsetOf requires an instance field'});
    };
  }
  const Marshal = Object.freeze({ SizeOf: sizeMethod([]),OffsetOf:offsetMethod([]) });
  return {
    ...support,
    globals: { ...support.globals, Marshal, LayoutKind },
    member(value, key, info = {}) {
      if (value === Marshal && key === 'SizeOf')
        return { result:'int', get:() => sizeMethod(info.types ?? [], info.owner) };
      if (value === Marshal && key === 'OffsetOf')
        return { result:'nint', get:() => offsetMethod(info.types ?? [], info.owner) };
      return support.member?.(value, key, info);
    },
  };
}
