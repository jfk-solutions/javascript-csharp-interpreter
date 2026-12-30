import { formatDate } from './dates.js';

const limit = 1048576;
function size(value, max = limit) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new RangeError('String length or index out of range');
  return value;
}
function checked(value) {
  size(value.length);
  return value;
}

function formatNumber(number, spec) {
  if (!spec || /^[gGrR]$/.test(spec)) return String(number);
  const match = /^([XxDdFfNn])(\d{0,3})$/.exec(spec);
  if (!match) throw new TypeError('Unsupported number format ' + spec);
  const [, code, precision] = match;
  const digits = precision ? Number(precision) : 0;
  if (code === 'x' || code === 'X') {
    const hex = (number < 0 ? number >>> 0 : number).toString(16).padStart(digits, '0');
    return code === 'x' ? hex : hex.toUpperCase();
  }
  if (code === 'd' || code === 'D')
    return (number < 0 ? '-' : '') + Math.abs(number).toString().padStart(digits, '0');
  const fixed = number.toFixed(precision ? digits : 2);
  if (code === 'f' || code === 'F') return fixed;
  const [whole, fraction] = fixed.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '');
}

// Never coerce an arbitrary host object via its JS toString/valueOf.
export function format(value, spec) {
  if (typeof spec !== 'string') spec = '';
  if (spec.length > 1024) throw new RangeError('Format string limit');
  if (value == null) return '';
  if (typeof value === 'string') return checked(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return formatNumber(value, spec);
  if (value instanceof Date) return checked(formatDate(value, spec));
  throw new TypeError('Expected a scalar value');
}

export function composite(pattern, ...values) {
  if (typeof pattern !== 'string') throw new TypeError('Expected a format string');
  checked(pattern);
  if (values.length === 1 && Array.isArray(values[0])) values = values[0];
  let length = pattern.length;
  return pattern.replace(/\{\{|\}\}|\{(\d+)(?:,(-?\d+))?(?::([^{}]*))?\}/g, (part, index, width, spec) => {
    if (part === '{{' || part === '}}') return part[0];
    if (Number(index) >= values.length) throw new RangeError('Invalid format argument');
    const text = format(values[Number(index)], spec);
    const pad = Math.abs(Number(width ?? 0));
    length += Math.max(text.length, pad) - part.length;
    size(length);
    return Number(width) < 0 ? text.padEnd(pad) : text.padStart(pad);
  });
}

export const StringComparison = {
  CurrentCulture: 0, CurrentCultureIgnoreCase: 1, InvariantCulture: 2,
  InvariantCultureIgnoreCase: 3, Ordinal: 4, OrdinalIgnoreCase: 5,
};
const normalize = (s, mode) => mode === 1 || mode === 3 || mode === 5 ? s.toUpperCase() : s;
function equals(a, b, mode) {
  return a === b || (typeof a === 'string' && typeof b === 'string' && normalize(a, mode) === normalize(b, mode));
}

function join(tick, separator, ...args) {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  let result = '';
  size(values.length);
  for (let i = 0; i < values.length; i++) {
    tick();
    result = checked(result + (i ? format(separator) : '') + format(values[i]));
  }
  return result;
}

export function strings(tick) {
  return Object.freeze({
    Empty: '', IsNullOrEmpty: s => s == null || s === '',
    IsNullOrWhiteSpace: s => s == null || s.trim() === '',
    Equals: equals, Join: (...args) => join(tick, ...args),
    Concat: (...args) => join(tick, '', ...args), Format: composite,
  });
}

export function newString(tick, value, count) {
  if (Array.isArray(value)) return join(tick, '', value);
  if (count === undefined) return format(value);
  if (typeof value !== 'string' || value.length !== 1) throw new TypeError('Expected a character');
  return value.repeat(size(count));
}

function trim(text, chars, left, right) {
  const set = new Set(chars.flat());
  const skip = c => set.size ? set.has(c) : /\s/.test(c);
  let start = 0, end = text.length;
  if (left) while (start < end && skip(text[start])) start++;
  if (right) while (end > start && skip(text[end - 1])) end--;
  return text.slice(start, end);
}

export function stringMember(s, key, tick) {
  checked(s);
  const substring = (start = 0, count = s.length - start) =>
    s.slice(size(start, s.length), start + size(count, s.length - start));
  const members = {
    Length: s.length,
    Equals: (other, mode) => equals(s, other, mode),
    Contains: (value, mode) => normalize(s, mode).includes(normalize(value, mode)),
    StartsWith: (value, mode) => normalize(s, mode).startsWith(normalize(value, mode)),
    EndsWith: (value, mode) => normalize(s, mode).endsWith(normalize(value, mode)),
    Substring: substring, AsSpan: substring, ToCharArray: (...args) => substring(...args).split(''),
    IndexOf: (value, start) => s.indexOf(value, start), LastIndexOf: (value, start) => s.lastIndexOf(value, start),
    Trim: (...chars) => trim(s, chars, true, true),
    TrimStart: (...chars) => trim(s, chars, true, false),
    TrimEnd: (...chars) => trim(s, chars, false, true),
    ToLower: () => checked(s.toLowerCase()), ToUpper: () => checked(s.toUpperCase()),
    PadLeft: (width, c) => s.padStart(size(width), c), PadRight: (width, c) => s.padEnd(size(width), c),
    Remove(start, count = s.length - start) {
      size(start, s.length);
      return s.slice(0, start) + s.slice(start + size(count, s.length - start));
    },
    Replace(oldValue, replacement) {
      if (typeof oldValue !== 'string' || !oldValue) throw new TypeError('Expected a non-empty string');
      const text = format(replacement);
      let length = s.length;
      return s.replaceAll(oldValue, () => {
        tick();
        length += text.length - oldValue.length;
        size(length);
        return text;
      });
    },
    Split(separator) {
      if (separator != null && typeof separator !== 'string') throw new TypeError('Expected a separator');
      const parts = s.split(separator ?? /\s/, 100001);
      if (parts.length > 100000) throw new RangeError('String split limit');
      for (let i = 0; i < parts.length; i++) tick();
      return parts;
    },
  };
  members.ToLowerInvariant = members.ToLower;
  members.ToUpperInvariant = members.ToUpper;
  if (Object.hasOwn(members, key)) return members[key];
}
