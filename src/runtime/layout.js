import {simple} from './types.js';
import {constantInteger} from '../language/constant-integer.js';
import {inlineLength} from '../language/inline-layout.js';

// Compute sizes from declarations only. Managed storage and marshaled
// storage have different widths for bool and char.
const widths = new Map(Object.entries({
  byte:1, sbyte:1, char:1, short:2, ushort:2, int:4, uint:4, bool:4, float:4,
  long:8, ulong:8, double:8, decimal:16, Guid:16,
}));
const intMax = 2147483647;
const align = (n, boundary) => Math.ceil(n / boundary) * boundary;

function scalar(name,managed) {
  if (!/^(?:System\.)?\w+$/.test(name)) return;
  const key = simple(name);
  const size = managed && key==='bool' ? 1 : managed && key==='char' ? 2 : widths.get(key);
  if (size) return {size, alignment:key === 'Guid' ? 4 : Math.min(size,8),scalar:key};
}

function attributeName(attribute) {
  return (attribute.aliasTarget ?? attribute.name).split('.').at(-1).replace(/Attribute$/, '');
}

// Inspect the attribute AST directly. Layout settings may not execute script
// methods, invoke getters or require a static initializer to run.
function settings(type, tick, lookupType,invalid) {
  let found = false, explicit = false;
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
    if (!(kind?.kind === 'member' && ['Sequential','Explicit'].includes(kind.name) &&
      ['member','name'].includes(kind.target.kind) && kind.target.name === 'LayoutKind'))
      invalid('Expected sequential or explicit layout');
    explicit = kind.name==='Explicit';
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
  if (length && explicit) invalid('Inline arrays require sequential layout');
  return {pack, size:options.get('Size') ?? 0,length,explicit};
}

export function layouts({lookupType, tick},invalid,managed=false) {
  const cache = new WeakMap(), active = new Set();

  function resolve(name, owner, field = false) {
    if (typeof name !== 'string') return structure(name);
    if (!managed && /[<>\[\]?*()]/.test(name)) invalid('Unsupported field or type');
    if (managed && /[\[\]?*()]/.test(name)) invalid('Unsupported field or type');
    const alias = owner?.usings?.findLast(u => u.alias === name);
    const raw = alias?.name ?? name;
    const declaration = lookupType(raw, owner);
    if (!declaration) return scalar(raw.replace(/^global::/,''),managed) ?? invalid('Unsupported type ' + raw);
    if ((managed || field) && declaration.kind === 'enum') {
      const base = declaration.base ?? 'int';
      if (/^(?:s?byte|u?short|u?int|u?long)$/.test(simple(base))) return scalar(base) ?? invalid('Invalid enum base');
    }
    return structure(declaration);
  }

  function structure(type) {
    if (!(type?.kind==='struct' || managed && type?.recordStruct) ||
        type.generic.length && !(managed && type.closedTypes) || type.modifiers.includes('ref'))
      invalid(managed ? 'Expected an unmanaged struct' : 'Expected a non-generic struct');
    if (cache.has(type)) return cache.get(type);
    if (active.has(type)) invalid('Recursive struct layout');
    if (active.size >= 64) throw new RangeError('Struct layout nesting limit');
    active.add(type);
    try {
      const options = settings(type, tick, lookupType,invalid);
      if (options.explicit && type.generic.length) invalid('Generic structs cannot use explicit layout');
      const offsets = managed ? undefined : new Map();
      const members = managed ? undefined : [];
      let offset = 0, alignment = 1;
      for (const field of type.fields) {
        tick();
        if (field.static || (field.property && !field.auto)) continue;
        if (options.length && (offset || field.property)) invalid('Inline arrays require one instance field');
        if (field.event || field.refReturn || !managed && field.modifiers?.includes('fixed') && !field.bufferSize)
          invalid('Unsupported field storage');
        let declared;
        for (const attr of field.attributes) {
          tick();
          const name = attributeName(attr);
          if (name==='FieldOffset') {
            const [arg] = attr.args;
            if (!options.explicit || declared!==undefined || attr.args.length!==1 ||
                arg?.kind!=='literal' || !Number.isInteger(arg.value) || arg.value<0 || arg.value>intMax)
              invalid('Expected one literal field offset on an explicit layout');
            declared=arg.value;
          } else if (['MarshalAs','FixedBuffer'].includes(name))
            invalid('Unsupported field layout attribute');
        }
        if (options.explicit && declared===undefined) invalid('Missing field offset');
        const item = resolve(field.type, type, true);
        const boundary = Math.min(item.alignment, options.pack);
        alignment = Math.max(alignment, boundary);
        let count = 1;
        if (field.bufferSize) {
          count = constantInteger(field.bufferSize,type,{nodes:128,lookupType});
          if (!Number.isSafeInteger(count) || count<=0)
            invalid('Expected a positive fixed buffer size');
        }
        let size = item.size * count;
        if (!managed && field.bufferSize && (item.scalar==='bool' || item.scalar==='char')) {
          // A C# fixed buffer is a compiler-generated struct with one field
          // and an explicit size in managed bytes. For non-blittable types
          // the marshaller converts just that field, leaving the rest padding.
          const width = item.scalar==='bool' ? 1 : 2;
          size = Math.max(item.size, width*count);
          count = 1;
        }
        const start = declared ?? align(offset,boundary);
        members?.push({field,offset:start,layout:item,count,size});
        offsets?.set(field.property ? '<'+field.name+'>k__BackingField' : field.name,start);
        // Explicit layouts can list overlapping fields in any order.
        offset = Math.max(offset,start + size);
        if (offset > intMax) invalid('Struct size exceeds Int32');
      }
      if (options.length && !offset) invalid('Inline arrays require one instance field');
      // Repeated elements use the aligned unmanaged stride, including for
      // packed and nested arrays. Never materialize the individual elements.
      const stride = options.size ? Math.max(offset, options.size) : Math.max(1, align(offset, alignment));
      const count = options.length ?? 1;
      if (stride > Math.floor(intMax/count)) invalid('Struct size exceeds Int32');
      const size = stride * count;
      const result = {size, alignment, offsets, members, declaration:type, count, stride,explicit:options.explicit};
      cache.set(type, result);
      return result;
    } finally { active.delete(type); }
  }
  return resolve;
}
