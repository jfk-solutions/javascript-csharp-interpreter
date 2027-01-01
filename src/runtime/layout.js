import {simple} from './types.js';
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
  if (size) return {size, alignment:key === 'Guid' ? 4 : Math.min(size,8)};
}

function attributeName(attribute) {
  return (attribute.aliasTarget ?? attribute.name).split('.').at(-1).replace(/Attribute$/, '');
}

// Inspect the attribute AST directly. Layout settings may not execute script
// methods, invoke getters or require a static initializer to run.
function settings(type, tick, lookupType,invalid) {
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
      invalid(managed ? 'Expected an unmanaged sequential struct' : 'Expected a non-generic sequential struct');
    if (cache.has(type)) return cache.get(type);
    if (active.has(type)) invalid('Recursive struct layout');
    if (active.size >= 64) throw new RangeError('Struct layout nesting limit');
    active.add(type);
    try {
      const options = settings(type, tick, lookupType,invalid);
      let offset = 0, alignment = 1;
      for (const field of type.fields) {
        tick();
        if (field.static || (field.property && !field.auto)) continue;
        if (options.length && (offset || field.property)) invalid('Inline arrays require one instance field');
        if (field.event || field.refReturn || !managed && (field.bufferSize || field.modifiers?.includes('fixed')))
          invalid('Unsupported field storage');
        for (const attr of field.attributes) {
          tick();
          if (['FieldOffset','MarshalAs','FixedBuffer'].includes(attributeName(attr)))
            invalid('Unsupported field layout attribute');
        }
        const item = resolve(field.type, type, true);
        const boundary = Math.min(item.alignment, options.pack);
        alignment = Math.max(alignment, boundary);
        let count = 1;
        if (field.bufferSize) {
          count = field.bufferSize.value;
          if (field.bufferSize.kind!=='literal' || !Number.isSafeInteger(count) || count<=0)
            invalid('Expected a positive fixed buffer size');
        }
        offset = align(offset, boundary) + item.size * count;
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
