import { Thrown } from '../runtime/errors.js';
import { withArgumentTypes } from '../runtime/host.js';
import { simple } from '../runtime/types.js';
import { isDecimal } from '../decimal.js';
import { inlineLength } from '../language/inline-layout.js';
import { platform } from './platform.js';

// Unmanaged sequential layout with default packing 8 and ANSI char fields.
// No host object properties, native handles or memory contents are consulted.
const LayoutKind = Object.freeze({ Sequential: 0, Explicit: 2, Auto: 3 });
const widths = new Map(Object.entries({
  byte:1, sbyte:1, char:1, short:2, ushort:2, int:4, uint:4, bool:4, float:4,
  long:8, ulong:8, double:8, decimal:16, Guid:16,
}));
const intMax = 2147483647;
const align = (n, boundary) => Math.ceil(n / boundary) * boundary;

function invalid(message) {
  throw new Thrown({ Name:'ArgumentException', Message:'Marshal.SizeOf: ' + message });
}

function scalar(name) {
  if (!/^(?:System\.)?\w+$/.test(name)) return;
  const key = simple(name);
  const size = widths.get(key);
  if (size) return {size, alignment:key === 'Guid' ? 4 : Math.min(size,8)};
}

function attributeName(attribute) {
  return (attribute.aliasTarget ?? attribute.name).split('.').at(-1).replace(/Attribute$/, '');
}

// Inspect the attribute AST directly. Layout settings may not execute script
// methods, invoke getters or require a static initializer to run.
function settings(type, tick, lookupType) {
  let found = false;
  const length = inlineLength(type,lookupType);
  if (Number.isNaN(length)) invalid('Invalid inline array length');
  const options = new Map();
  for (const attr of type.attributes) {
    tick();
    const name = attributeName(attr);
    if (name !== 'StructLayout') continue;
    if (found) invalid('Duplicate StructLayout');
    found = true;
    const [kind, ...args] = attr.args;
    if (!(kind?.kind === 'member' && kind.name === 'Sequential' &&
      ['member','name'].includes(kind.target.kind) && kind.target.name === 'LayoutKind'))
      invalid('Only LayoutKind.Sequential is supported');
    for (const arg of args) {
      tick();
      if (arg.kind !== 'assign' || arg.op !== '=' || arg.left.kind !== 'name' ||
          arg.right.kind !== 'literal' || !Number.isInteger(arg.right.value))
        invalid('Expected literal Pack or Size');
      const key = arg.left.name, value = arg.right.value;
      if (!['Pack','Size'].includes(key) || options.has(key) || value < 0 || value > intMax)
        invalid('Invalid StructLayout option');
      options.set(key, value);
    }
  }
  const pack = options.get('Pack') || 8;
  if (pack > 128 || (pack & (pack - 1))) invalid('Invalid packing size');
  if (length && options.get('Size')) invalid('Inline arrays cannot have an explicit size');
  return {pack, size:options.get('Size') ?? 0,length};
}

function layouts({lookupType, tick}) {
  const cache = new WeakMap(), active = new Set();

  function resolve(name, owner, field = false) {
    if (typeof name !== 'string') return structure(name);
    if (/[<>\[\]?*()]/.test(name)) invalid('Unsupported field or type');
    const alias = owner?.usings.findLast(u => u.alias === name);
    const raw = alias?.name ?? name;
    const declaration = lookupType(raw, owner);
    if (!declaration) return scalar(raw) ?? invalid('Unsupported type ' + raw);
    if (field && declaration.kind === 'enum') {
      const base = declaration.base ?? 'int';
      if (/^(?:s?byte|u?short|u?int|u?long)$/.test(simple(base))) return scalar(base) ?? invalid('Invalid enum base');
    }
    return structure(declaration);
  }

  function structure(type) {
    if (type?.kind !== 'struct' || type.generic.length || type.modifiers.includes('ref'))
      invalid('Expected a non-generic sequential struct');
    if (cache.has(type)) return cache.get(type);
    if (active.has(type)) invalid('Recursive struct layout');
    if (active.size >= 64) throw new RangeError('Struct layout nesting limit');
    active.add(type);
    try {
      const options = settings(type, tick, lookupType);
      let offset = 0, alignment = 1;
      for (const field of type.fields) {
        tick();
        if (field.static || (field.property && !field.auto)) continue;
        if (options.length && (offset || field.property)) invalid('Inline arrays require one instance field');
        if (field.event || field.refReturn || field.bufferSize || field.modifiers?.includes('fixed'))
          invalid('Unsupported field storage');
        for (const attr of field.attributes) {
          tick();
          if (['FieldOffset','MarshalAs','FixedBuffer'].includes(attributeName(attr)))
            invalid('Unsupported field layout attribute');
        }
        const item = resolve(field.type, type, true);
        const boundary = Math.min(item.alignment, options.pack);
        alignment = Math.max(alignment, boundary);
        offset = align(offset, boundary) + item.size;
        if (offset > intMax) invalid('Struct size exceeds Int32');
      }
      if (options.length && !offset) invalid('Inline arrays require one instance field');
      // Repeated elements use the aligned unmanaged stride, including for
      // packed and nested arrays. Never materialize the individual elements.
      const stride = options.size ? Math.max(offset, options.size) : Math.max(1, align(offset, alignment));
      const count = options.length ?? 1;
      if (stride > Math.floor(intMax/count)) invalid('Struct size exceeds Int32');
      const size = stride * count;
      const result = {size, alignment};
      cache.set(type, result);
      return result;
    } finally { active.delete(type); }
  }
  return resolve;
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
  invalid('Expected a numeric value, type descriptor or sequential struct');
}

export function interop(context) {
  const support = platform(context);
  const resolve = layouts(context);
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
  const Marshal = Object.freeze({ SizeOf: sizeMethod([]) });
  return {
    ...support,
    globals: { ...support.globals, Marshal, LayoutKind },
    member(value, key, info = {}) {
      if (value === Marshal && key === 'SizeOf')
        return { result:'int', get:() => sizeMethod(info.types ?? [], info.owner) };
      return support.member?.(value, key, info);
    },
  };
}
