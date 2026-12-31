import { formatDate, isTimeSpan, formatTimeSpan } from './dates.js';
import {isIndex,isRange} from '../../runtime/range.js';
import { formatCalendar } from './calendar.js';
import { formatGuid, guidType, isGuidString } from './guid.js';
import { Thrown, isException, makeException } from '../../runtime/errors.js';
import { isDecimal, decimalParts, decimalText } from '../../decimal.js';
import { formatVersion } from '../version.js';
import { isArray, isDeferred, iterate, itemAt } from '../sequence.js';
import { withArgumentTypes } from '../../runtime/host.js';

const limit = 1048576;
const formatters = new WeakMap();
// Optional CLR modules can register a formatter for a specific immutable
// instance. Do not look up ToString or any other method on host objects.
export function registerFormatter(value,formatter) {
  formatters.set(value,formatter);
}
function size(value, max = limit) {
  if (!Number.isInteger(value) || value < 0 || value > max) throw new RangeError('String length or index out of range');
  return value;
}
function checked(value) {
  size(value.length);
  return value;
}

const integerWidths = new Map([
  ['sbyte',8],['byte',8],['SByte',8],['Byte',8],
  ['short',16],['ushort',16],['Int16',16],['UInt16',16],
  ['int',32],['uint',32],['Int32',32],['UInt32',32],
  ['long',64],['ulong',64],['Int64',64],['UInt64',64],
]);
function integerWidth(type) {
  if (typeof type !== 'string') return;
  return integerWidths.get(type.replace(/^System\./,'').replace(/\?$/,''));
}
const groupDigits = text => text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// Keep all input digits until rounding. Converting even just the mantissa to
// Number loses the last few digits of Int64, UInt64 and Decimal.
function significantDigits(text, scale, code, digits) {
  const fixed = code.toUpperCase() === 'E';
  if (!fixed && scale === 0 && (!digits || text.length <= digits)) return text;
  const significant = fixed ? digits + 1 : digits;
  let exponent = text === '0' ? 0 : text.length - 1 - scale;
  let rounded = text.slice(0, significant);
  if (text[significant] >= '5') {
    rounded = String(BigInt(rounded) + 1n);
    if (rounded.length > significant) {
      exponent++;
      rounded = rounded.slice(0, significant);
    }
  }
  const fraction = fixed ? rounded.slice(1).padEnd(digits,'0') : rounded.slice(1).replace(/0+$/, '');
  if (!fixed && exponent >= -4 && exponent < digits) {
    const compact = rounded[0] + fraction;
    if (exponent < 0) return '0.' + '0'.repeat(-exponent - 1) + compact;
    const point = exponent + 1;
    return compact.length <= point ? compact.padEnd(point,'0') :
      compact.slice(0,point) + '.' + compact.slice(point);
  }
  const letter = code === code.toLowerCase() ? 'e' : 'E';
  return rounded[0] + (fraction ? '.' + fraction : '') +
    letter + (exponent < 0 ? '-' : '+') + String(Math.abs(exponent)).padStart(fixed ? 3 : 2,'0');
}

function formatInteger(value, spec, width) {
  if (value < -0x8000000000000000n || value > 0xffffffffffffffffn)
    throw new RangeError('Outside Int64 and UInt64 range');
  if (!spec) return String(value);
  const sign = value < 0n ? '-' : '';
  const whole = (value < 0n ? -value : value).toString();
  const custom = /^(#,##)?(0+)(?:\.(0*)(#*))?$/.exec(spec);
  if (custom) {
    const fraction = custom[3] ?? '';
    if (fraction.length + (custom[4]?.length ?? 0) > 100) throw new RangeError('Format precision limit');
    const padded = whole.padStart(custom[2].length,'0');
    return sign + (custom[1] ? groupDigits(padded) : padded) + (fraction ? '.' + fraction : '');
  }
  const match = /^([XxBbDdGgRrEeNnFfPpCc])(\d{0,3})$/.exec(spec);
  if (!match) throw new TypeError('Unsupported number format ' + spec);
  const [,code,precision] = match;
  const kind = code.toUpperCase();
  const digits = Number(precision);
  if (kind === 'X' || kind === 'B') {
    const unsigned = value < 0n ? BigInt.asUintN(width,value) : value;
    const text = unsigned.toString(kind === 'X' ? 16 : 2).padStart(digits,'0');
    return code === 'X' ? text.toUpperCase() : text;
  }
  if (kind === 'D') return sign + whole.padStart(digits,'0');
  if (digits > 100) throw new RangeError('Format precision limit');
  if (kind === 'G' || kind === 'R' || kind === 'E')
    return sign + significantDigits(whole,0,code,kind === 'E' && !precision ? 6 : digits);
  const places = precision ? digits : 2;
  const fraction = places ? '.' + '0'.repeat(places) : '';
  if (kind === 'F') return sign + whole + fraction;
  const scaled = kind === 'P' && whole !== '0' ? whole + '00' : whole;
  const grouped = groupDigits(scaled) + fraction;
  if (kind === 'C') return sign ? '(¤' + grouped + ')' : '¤' + grouped;
  return sign + grouped + (kind === 'P' ? ' %' : '');
}

// For fixed-point formats the display scale is independent of Decimal's
// 96-bit storage. In particular P must also work for decimal.MaxValue.
function fixedDecimal(coefficient, scale, places, minimum, percent, grouping, zeroes) {
  if (places > 100) throw new RangeError('Format precision limit');
  const shift = places + (percent ? 2 : 0) - scale;
  const factor = 10n ** BigInt(Math.abs(shift));
  // Decimal display rounds midpoints away from zero (unlike Math.Round).
  const units = shift < 0 ? (coefficient + factor / 2n) / factor : coefficient * factor;
  const digits = units.toString().padStart(places + 1,'0');
  const point = digits.length - places;
  let whole = digits.slice(0,point);
  if (!zeroes && whole === '0') whole = '';
  whole = whole.padStart(zeroes,'0');
  const fraction = digits.slice(point).replace(/0+$/,'').padEnd(minimum,'0');
  const text = (grouping ? groupDigits(whole) : whole) + (fraction ? '.' + fraction : '');
  return {text,zero:units === 0n};
}

function customDecimal(magnitude, scale, negative, spec) {
  const sections = spec.split(';');
  if (sections.length > 3) throw new RangeError('Too many numeric format sections');
  const literal = s => s.replace(/'([^']*)'|"([^"]*)"|\\(.)/g,'$1$2$3');
  const render = (section, value, minus, zeroSection) => {
    const match = /^([^0#]*)([#0,]+)(?:\.(0*)(#*))?([^0#]*)$/.exec(section);
    if (!match) {
      if (section === sections[2] && !/[#0]/.test(section)) return literal(section);
      throw new Thrown({Name:'FormatException', Message:'Unsupported decimal format'});
    }
    const [,prefix,whole,required = '',optional = '',suffix] = match;
    const places = required.length + optional.length;
    const group = whole.includes(',');
    const zeroes = whole.replace(/[^0]/g,'').length;
    const result = fixedDecimal(value,scale,places,required.length,section.includes('%'),group,zeroes);
    if (result.zero && zeroSection) return render(zeroSection,0n,false);
    return (minus && !result.zero ? '-' : '') + literal(prefix) + result.text + literal(suffix);
  };
  const customNegative = negative && sections[1];
  return render(customNegative || sections[0],magnitude,negative && !customNegative,sections[2]);
}

function formatDecimal(value, spec) {
  if (!spec || /^[gGrR]$/.test(spec)) return decimalText(value);
  const {coefficient,scale} = decimalParts(value);
  const negative = coefficient < 0n;
  const magnitude = negative ? -coefficient : coefficient;
  const match = /^([a-zA-Z])(\d*)$/.exec(spec);
  if (!match) return customDecimal(magnitude,scale,negative,spec);
  const [,code,precision] = match;
  const kind = code.toUpperCase();
  const digits = Number(precision);
  if (digits > 100) throw new RangeError('Format precision limit');
  if (kind === 'G' || kind === 'R' || kind === 'E') {
    const count = kind === 'E' ? (precision ? digits : 6) : digits || 29;
    return (negative ? '-' : '') + significantDigits(magnitude.toString(),scale,code,count);
  }
  if (!['F','N','P','C'].includes(kind))
    throw new Thrown({Name:'FormatException', Message:'Unsupported decimal format'});
  const places = precision ? digits : 2;
  const {text,zero} = fixedDecimal(magnitude,scale,places,places,kind === 'P',kind !== 'F',1);
  if (kind === 'C') return negative && !zero ? '(¤' + text + ')' : '¤' + text;
  return (negative && !zero ? '-' : '') + text + (kind === 'P' ? ' %' : '');
}

// Convert the rounded significand back to plain notation for exponents
// in the "G" range. Re-parsing it as a JS number would lose G17 digits.
function general(number, digits, letter) {
  if (digits > 100) throw new RangeError('Format precision limit');
  const sign = number < 0 || Object.is(number, -0) ? '-' : '';
  const [mantissa, power] = Math.abs(number).toExponential(digits - 1).split('e');
  const exponent = Number(power);
  const compact = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa;
  if (exponent < -4 || exponent >= digits)
    return sign + compact + letter + power[0] + power.slice(1).padStart(2, '0');
  const significant = compact.replace('.', '');
  const point = exponent + 1;
  if (point <= 0) return sign + '0.' + '0'.repeat(-point) + significant;
  if (point >= significant.length) return sign + significant.padEnd(point, '0');
  return sign + significant.slice(0, point) + '.' + significant.slice(point);
}

function formatNumber(number, spec) {
  if (!Number.isFinite(number)) return String(number);
  const precisionSpec = /^([Gg])(\d{1,3})$/.exec(spec);
  if (precisionSpec) {
    const digits = Number(precisionSpec[2]);
    if (digits) return general(number, digits, precisionSpec[1] === 'g' ? 'e' : 'E');
    spec = precisionSpec[1];
  }
  const decimal = /^(0+)(?:\.(0*)(#*))?$/.exec(spec);
  if (decimal) {
    const min = decimal[2]?.length ?? 0;
    const max = min + (decimal[3]?.length ?? 0);
    if (max > 100) throw new RangeError('Format precision limit');
    // Custom "0" and "#" placeholders use away-from-zero decimal rounding.
    const value = new Intl.NumberFormat('en-US', {
      useGrouping: false, minimumFractionDigits: min, maximumFractionDigits: max,
    }).format(Math.abs(number));
    const [whole, fraction] = value.split('.');
    return (number < 0 || Object.is(number, -0) ? '-' : '') +
      whole.padStart(decimal[1].length, '0') + (fraction ? '.' + fraction : '');
  }
  if (!spec || /^[gGrR]$/.test(spec)) {
    if (Object.is(number, -0)) return '-0';
    const magnitude = Math.abs(number);
    if (magnitude === 0 || (magnitude >= 0.0001 && magnitude < 1e17)) return String(number);
    const [digits, exponent] = number.toExponential().split('e');
    const letter = spec === 'g' || spec === 'r' ? 'e' : 'E';
    return digits + letter + exponent[0] + exponent.slice(1).padStart(2, '0');
  }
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
  const places = precision ? digits : 2;
  if (places > 100) throw new RangeError('Format precision limit');
  let fixed = Math.abs(number) >= 1e21
    ? String(BigInt(number)) + (places ? '.' + '0'.repeat(places) : '')
    : number.toFixed(places);
  if (Object.is(number, -0)) fixed = '-' + fixed;
  // toFixed rounds exact halfway cases away from zero. A binary number is
  // exactly halfway at this decimal place iff the scaled denominator is 2.
  const scaled = number * (2 ** places);
  if (!Number.isInteger(scaled) && Number.isInteger(scaled * 2) && Number(fixed.at(-1)) % 2)
    fixed = fixed.slice(0, -1) + (Number(fixed.at(-1)) - 1);
  if (code === 'f' || code === 'F') return fixed;
  const [whole, fraction] = fixed.split('.');
  return groupDigits(whole) + (fraction ? '.' + fraction : '');
}

// Never coerce an arbitrary host object via its JS toString/valueOf.
export function format(value, spec, receiverType) {
  if (typeof spec !== 'string') spec = '';
  if (spec.length > 1024) throw new RangeError('Format string limit');
  if (value == null) return '';
  if (typeof value === 'string') return guidType(receiverType) && isGuidString(value) ? formatGuid(value,spec) : checked(value);
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (isDecimal(value)) return checked(formatDecimal(value,spec));
  if (typeof value === 'bigint') return formatInteger(value,spec,integerWidth(receiverType) ?? 64);
  if (spec && Number.isSafeInteger(value) && !Object.is(value,-0)) {
    const width = integerWidth(receiverType);
    if (width || /^[xb]/i.test(spec))
      return formatInteger(BigInt(value),spec,width ?? (value < -2147483648 ? 64 : 32));
  }
  if (typeof value === 'number') return formatNumber(value, spec);
  if (isIndex(value) || isRange(value)) return value.ToString();
  const formatter = formatters.get(value);
  if (formatter) return checked(formatter(value));
  if (isException(value)) return checked(value.ToString());
  if (value instanceof Date) return checked(formatDate(value, spec));
  if (isTimeSpan(value)) return checked(formatTimeSpan(value, spec));
  const calendar = formatCalendar(value,spec);
  if (calendar !== undefined) return calendar;
  const version = formatVersion(value);
  if (version !== undefined) return version;
  throw new TypeError('Expected a scalar value');
}

export function typedComposite(types, pattern, ...values) {
  // The provider overload is used with CultureInfo.InvariantCulture.
  let first = 1;
  if (typeof pattern === 'object' && typeof values[0] === 'string') {
    pattern = values.shift();
    first++;
  }
  if (typeof pattern !== 'string') throw new TypeError('Expected a format string');
  checked(pattern);
  if (values.length === 1 && Array.isArray(values[0])) values = values[0];
  // Match lone braces too, so malformed placeholders cannot silently pass
  // through as ordinary text. Composite alignment allows ASCII spaces.
  let length = 0, last = 0;
  const field = /\{\{|\}\}|\{(\d+) *(?:, *(-?\d+) *)?(?::([^{}]*))?\}|[{}]/g;
  const output = pattern.replace(field, (part, index, width, spec, offset) => {
    length += offset - last;
    last = offset + part.length;
    if (part === '{{' || part === '}}') {
      size(++length);
      return part[0];
    }
    if (index === undefined || Number(index) >= values.length)
      throw new Thrown({Name:'FormatException', Message:'Invalid composite format item'});
    const text = format(itemAt(values,Number(index)), spec, types[first + Number(index)]);
    const pad = Math.abs(Number(width ?? 0));
    length += Math.max(text.length, pad);
    size(length);
    return Number(width) < 0 ? text.padEnd(pad) : text.padStart(pad);
  });
  return checked(output);
}
export const composite = withArgumentTypes((...args) => typedComposite([], ...args), typedComposite);

export const StringComparison = {
  CurrentCulture: 0, CurrentCultureIgnoreCase: 1, InvariantCulture: 2,
  InvariantCultureIgnoreCase: 3, Ordinal: 4, OrdinalIgnoreCase: 5,
};
export const StringSplitOptions = { None: 0, RemoveEmptyEntries: 1, TrimEntries: 2 };
// .NET uses Unicode whitespace (including U+0085, excluding U+FEFF).
export const isWhiteSpace = c => /^\p{White_Space}$/u.test(c);
export const MemoryExtensions = {
  AsSpan(value, start = 0, length) {
    if (value == null) value = '';
    if (typeof value !== 'string') throw new TypeError('Expected string');
    size(start, value.length);
    length ??= value.length - start;
    return value.slice(start, start + size(length, value.length - start));
  },
};
function argumentError(name,param,message) {
  throw new Thrown(makeException(name,message,null,param));
}
function validateComparison(mode) {
  if (!Number.isInteger(mode) || mode < 0 || mode > 5)
    argumentError('ArgumentException','comparisonType','Invalid string comparison');
}
function normalize(s, mode = StringComparison.Ordinal, culture) {
  if (typeof s !== 'string') throw new TypeError('Expected string');
  checked(s);
  if (typeof mode === 'boolean') mode = Number(mode);
  validateComparison(mode);
  if (!(mode & 1)) return s;
  const name = culture && Object.getOwnPropertyDescriptor(culture,'Name')?.value;
  if (typeof name === 'string' && /^(tr|az)(-|$)/i.test(name)) return changeCase(s,true,culture);
  // Keep the UTF-16 offsets of matches even for characters whose full case
  // mapping expands (for instance ß). Never match a part of an expansion.
  if (/^[\x00-\x7f]*$/.test(s)) return s.toUpperCase();
  return s.replace(/./gsu, ch => {
    const upper = ch.toUpperCase();
    if (upper.length !== ch.length || (ch > '\x7f' && upper <= '\x7f')) return ch;
    return upper;
  });
}
function equals(a, b, mode) {
  if (mode !== undefined) validateComparison(mode);
  return a === b || (typeof a === 'string' && typeof b === 'string' && normalize(a, mode) === normalize(b, mode));
}

// Exact numeric hash codes are runtime-specific. Use the same UTF-16 key
// as Equals so every comparer gives equal strings the same hash.
function stringHash(value,mode) {
  if (value == null) throw new Thrown({Name:'ArgumentNullException', Message:'Missing string'});
  const key = normalize(value,mode);
  let hash = 2166136261;
  for (let i=0;i<key.length;i++) hash = Math.imul(hash ^ key.charCodeAt(i),16777619);
  return hash;
}

function unicodeNormalized(s,form = 1) {
  const name = form === 1 ? 'NFC' : form === 2 ? 'NFD' : form === 5 ? 'NFKC' : form === 6 ? 'NFKD' : null;
  if (!name || /[\uD800-\uDFFF]/u.test(s))
    throw new Thrown({Name:'ArgumentException', Message:'Invalid normalization form or Unicode sequence'});
  return checked(s.normalize(name));
}

// .NET applies simple case mappings, retaining the number of UTF-16 units.
// Full-string JS casing can expand ligatures and contextually map final sigma.
function changeCase(s,upper,culture) {
  if (culture === null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing culture'});
  const name = culture && Object.getOwnPropertyDescriptor(culture,'Name')?.value;
  const turkic = typeof name === 'string' && /^(tr|az)(-|$)/i.test(name);
  if (!turkic && /^[\x00-\x7f]*$/.test(s)) return upper ? s.toUpperCase() : s.toLowerCase();
  return s.replace(/./gsu, ch => {
    if (ch === 'i' && upper && turkic) return 'İ';
    if (ch === 'I' && !upper && turkic) return 'ı';
    if (ch === 'İ' && !upper) return name ? 'i' : ch;
    if (ch === 'ı' && upper && !name) return ch;
    const mapped = upper ? ch.toUpperCase() : ch.toLowerCase();
    return mapped.length === ch.length ? mapped : ch;
  });
}

function compare(a, b, mode, culture) {
  if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1;
  const left = normalize(a, mode, culture), right = normalize(b, mode, culture);
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareStrings(ordinal, ...args) {
  if (args.length < 5) return compare(args[0], args[1], ordinal ? StringComparison.Ordinal : args[2],args[3]);
  const [a, startA, b, startB, length, comparison] = args;
  // Compare(strA, indexA, strB, indexB, length[, comparisonType]) accepts
  // a comparison length greater than the remaining length of either string.
  size(length, 2147483647);
  const part = (text, start) => {
    if (text == null) return null;
    if (typeof text !== 'string') throw new TypeError('Expected string');
    size(start, text.length);
    return text.slice(start, start + length);
  };
  return compare(part(a, startA), part(b, startB), ordinal ? StringComparison.Ordinal : comparison,args[6]);
}

// Keep comparer identities private. Collection constructors must not call
// an arbitrary host-supplied property to derive their dictionary keys.
const comparerKeys = new WeakMap();
export function stringComparerKey(comparer) { return comparerKeys.get(comparer); }
export const StringComparer = Object.freeze(Object.fromEntries(
  Object.entries(StringComparison).map(([name, mode]) => {
    const comparer = Object.freeze({
      Equals: (a, b) => equals(a, b, mode),
      Compare: (a, b) => compare(a, b, mode),
      GetHashCode: value => stringHash(value,mode),
    });
    comparerKeys.set(comparer, value => value == null ? null : normalize(value, mode));
    return [name, comparer];
  })
));

function join(tick, separator, ...args) {
  const delimiter = format(separator);
  const values = args.length === 1 && (isArray(args[0]) || isDeferred(args[0]) || args[0] instanceof Set)
    ? args[0] : args;
  let result = '', first = true;
  for (const value of iterate(values, tick)) {
    result = checked(result + (first ? '' : delimiter) + format(value));
    first = false;
  }
  return result;
}

function joinRange(tick, separator, values, start, count) {
  size(start, values.length);
  size(count, values.length - start);
  const delimiter = format(separator);
  let result = '';
  for (let i = 0; i < count; i++) {
    tick();
    result = checked(result + (i ? delimiter : '') + format(itemAt(values, start + i)));
  }
  return result;
}

export function strings(tick) {
  return Object.freeze({
    Empty: '', IsNullOrEmpty: s => s == null || s === '',
    IsNullOrWhiteSpace: s => s == null || (typeof s === 'string' && /^\p{White_Space}*$/u.test(s)),
    Equals: equals, CompareOrdinal: (...args) => compareStrings(true, ...args),
    Compare: (...args) => compareStrings(false, ...args),
    Copy: value => normalize(value), GetHashCode:stringHash,
    Join: (...args) => args.length === 4 && isArray(args[1]) ? joinRange(tick, ...args) : join(tick, ...args),
    Concat: (...args) => join(tick, '', ...args), Format: composite,
  });
}

export function newString(tick, value, count, length) {
  if (Array.isArray(value)) return count === undefined ? join(tick, '', value) : joinRange(tick, '', value, count, length);
  if (count === undefined) return format(value);
  if (typeof value !== 'string' || value.length !== 1) throw new TypeError('Expected a character');
  return value.repeat(size(count));
}

function characters(chars, tick) {
  const set = new Set();
  for (const c of iterate(chars, tick)) {
    if (typeof c !== 'string' || c.length !== 1) throw new TypeError('Expected a character');
    set.add(c);
  }
  return set;
}

function trim(text, chars, left, right, tick) {
  if (chars.length === 1 && (chars[0] == null || isArray(chars[0]))) chars = chars[0] ?? [];
  const set = characters(chars, tick);
  const skip = set.size ? c => set.has(c) : isWhiteSpace;
  let start = 0, end = text.length;
  if (left) while (start < end && skip(text[start])) start++;
  if (right) while (end > start && skip(text[end - 1])) end--;
  return text.slice(start, end);
}

function split(s, tick, types, separator, ...args) {
  // A null string separator matches nothing. A null array selects whitespace.
  if (separator == null && /^(?:System\.)?[sS]tring\??$/.test(types[0])) separator = '';
  if (args.length && typeof separator === 'string' && args.every(x => typeof x === 'string')) {
    separator = [separator, ...args];
    args = [];
  }
  const hasCount = args.length >= 2 || /^(?:int|(?:System\.)?Int32)$/.test(types[1]);
  const count = hasCount ? args.shift() : 2147483647;
  if (!Number.isInteger(count) || count < 0 || count > 2147483647)
    argumentError('ArgumentOutOfRangeException','count','Invalid split count');
  const [options = 0] = args;
  if (!Number.isInteger(options) || options < 0 || options > 3)
    argumentError('ArgumentException','options','Invalid split options');
  if (count === 0) return [];
  const parts = [];
  const removeEmpty = options & StringSplitOptions.RemoveEmptyEntries;
  let start = 0;
  function add(at, length) {
    tick();
    const raw = s.slice(start, at);
    const part = options & StringSplitOptions.TrimEntries ? trim(raw, [], true, true, tick) : raw;
    if (part || !removeEmpty) {
      if (length && parts.length === count - 1) return false;
      if (parts.length === 100000) throw new RangeError('String split limit');
      parts.push(part);
    }
    start = at + length;
    // At the last field, RemoveEmptyEntries still consumes leading separators.
    return parts.length < count - 1 || removeEmpty;
  }
  if (count === 1) {
    add(s.length, 0);
    return parts;
  } else if (typeof separator === 'string') {
    if (separator) {
      for (let at; (at = s.indexOf(separator, start)) >= 0;) {
        if (!add(at, separator.length)) break;
      }
    }
  } else if (isArray(separator) && separator.length && /^(?:System\.)?[sS]tring\??\[\]$/.test(types[0])) {
    const byFirst = new Map();
    for (const token of iterate(separator, tick)) {
      if (token == null || token === '') continue;
      if (typeof token !== 'string') throw new TypeError('Expected a separator');
      if (!byFirst.has(token[0])) byFirst.set(token[0], []);
      byFirst.get(token[0]).push(checked(token));
    }
    scan: for (let i = 0; i < s.length; i++) {
      const candidates = byFirst.get(s[i]);
      if (!candidates) continue;
      for (const token of candidates) {
        tick();
        if (!s.startsWith(token, i)) continue;
        if (!add(i, token.length)) break scan;
        i = start - 1;
        break;
      }
    }
  } else {
    if (separator != null && !isArray(separator)) throw new TypeError('Expected a separator');
    const separators = characters(separator ?? [], tick);
    for (let i = 0; i < s.length; i++) {
      if (separators.size ? separators.has(s[i]) : isWhiteSpace(s[i])) {
        if (!add(i, 1)) break;
      }
    }
  }
  add(s.length, 0);
  return parts;
}

function search(s, tick, reverse, any, types, value, ...args) {
  const mode = !any && (args.length === 3 || /^(?:System\.)?StringComparison$/.test(types[args.length]))
    ? args.pop() : undefined;
  const [start = reverse ? s.length - 1 : 0] = args;
  // Reverse searches take the rightmost character, not the last possible
  // starting offset of a match. String searches also allow start == Length.
  if (!(reverse && !s.length && start === -1)) size(start, reverse && any && s.length ? s.length - 1 : s.length);
  const available = reverse ? start + 1 : s.length - start;
  const count = args[1] === undefined ? available : size(args[1], available);
  const lo = reverse ? Math.min(start + 1 - count, s.length) : start;
  const hi = reverse ? Math.min(start + 1, s.length) : start + count;
  if (any) {
    const chars = characters(value, tick);
    for (let i = lo; i < hi; i++) {
      const offset = reverse ? hi - 1 - (i - lo) : i;
      if (chars.has(s[offset])) return offset;
    }
    return -1;
  }
  const text = normalize(s.slice(lo, hi), mode), needle = normalize(value, mode);
  const index = reverse ? text.lastIndexOf(needle) : text.indexOf(needle);
  return index < 0 ? -1 : lo + index;
}

function typedArray(items,type) {
  Object.defineProperty(items,Symbol.for('csharp.arrayType'),{value:type});
  return items;
}

function copyCharacters(s,tick,tryCopy,...args) {
  const span = args.length === 1;
  const [start,target,offset,count] = span ? [0,args[0] ?? [],0,s.length] : args;
  if (target == null) throw new Thrown({Name:'ArgumentNullException',Message:'Missing destination array'});
  if (!Array.isArray(target)) throw new TypeError('Expected a character array');
  if (![start,offset,count].every(n => Number.isInteger(n) && n >= 0) || start + count > s.length ||
      offset + count > target.length) {
    if (tryCopy) return false;
    throw new Thrown({Name:span ? 'ArgumentException' : 'ArgumentOutOfRangeException', Message:'Invalid copy range'});
  }
  for (let i=0;i<count;i++) {
    tick();
    if (!Object.hasOwn(target,offset+i)) throw new RangeError('Missing array element');
    target[offset+i] = s[start+i];
  }
  if (tryCopy) return true;
}

function charEnumerator(s,tick,index = -1) {
  return Object.freeze({
    get Current() {
      if (index < 0 || index >= s.length)
        throw new Thrown({Name:'InvalidOperationException',Message:'Enumerator is outside the sequence'});
      return s[index];
    },
    MoveNext() {
      tick();
      if (index < s.length) index++;
      return index < s.length;
    },
    Reset() { index = -1; },
    Clone:() => charEnumerator(s,tick,index),
    Dispose() { index = s.length; s = ''; },
  });
}

function padding(c = ' ') {
  if (typeof c !== 'string' || c.length !== 1) throw new TypeError('Expected a character');
  return c;
}

// A lookup may fall through to a user extension or another namespace.
// Construct only the requested delegate and keep overload metadata on it.
export function stringMember(s, key, tick, newLine = '\n') {
  checked(s);
  switch (key) {
    case 'Length': return s.length;
    case 'Clone': return () => s;
    case 'GetTypeCode': return () => 18;
    case 'GetHashCode': return mode => stringHash(s,mode);
    case 'GetEnumerator': return () => charEnumerator(s,tick);
    case 'Normalize': return form => unicodeNormalized(s,form);
    case 'IsNormalized': return form => unicodeNormalized(s,form) === s;
    case 'CopyTo': return (...args) => copyCharacters(s,tick,false,...args);
    case 'TryCopyTo': return target => copyCharacters(s,tick,true,target);
    case 'Equals': return withArgumentTypes((other, mode) => equals(s, other, mode),
      ([type],other,mode) => !guidType(type) && equals(s, other, mode));
    case 'CompareTo': return other => compare(s, other);
    case 'Contains': return (value, mode) => normalize(s, mode).includes(normalize(value, mode));
    case 'StartsWith': return (value, mode, culture) => normalize(s, mode, culture).startsWith(normalize(value, mode, culture));
    case 'EndsWith': return (value, mode, culture) => normalize(s, mode, culture).endsWith(normalize(value, mode, culture));
    case 'Substring':
    case 'AsSpan': return (start,count) => MemoryExtensions.AsSpan(s,start,count);
    case 'ToCharArray': return (...args) => typedArray(MemoryExtensions.AsSpan(s,...args).split(''),'char[]');
    case 'Trim': return (...chars) => trim(s, chars, true, true, tick);
    case 'TrimStart': return (...chars) => trim(s, chars, true, false, tick);
    case 'TrimEnd': return (...chars) => trim(s, chars, false, true, tick);
    case 'ToLower': return culture => changeCase(s,false,culture);
    case 'ToUpper': return culture => changeCase(s,true,culture);
    case 'ToLowerInvariant': return () => changeCase(s,false);
    case 'ToUpperInvariant': return () => changeCase(s,true);
    case 'PadLeft': return (width, c) => s.padStart(size(width), padding(c));
    case 'PadRight': return (width, c) => s.padEnd(size(width), padding(c));
    case 'IndexOf': case 'LastIndexOf': case 'IndexOfAny': case 'LastIndexOfAny': {
      const reverse = key.startsWith('Last'), any = key.endsWith('Any');
      const find = (types,value,...args) => search(s,tick,reverse,any,types,value,...args);
      return withArgumentTypes((value,...args) => find([],value,...args),find);
    }
    case 'Split': {
      const parts = (types,...args) => typedArray(split(s,tick,types,...args),'string[]');
      return withArgumentTypes(parts.bind(null,[]),parts);
    }
    case 'Remove': return (start, count) => {
      size(start, s.length);
      count ??= s.length - start;
      return s.slice(0, start) + s.slice(start + size(count, s.length - start));
    };
    case 'Insert': return (start, value) => {
      size(start, s.length);
      if (typeof value !== 'string') throw new TypeError('Expected string');
      size(s.length + value.length);
      return s.slice(0, start) + value + s.slice(start);
    };
    case 'Replace': return (oldValue, replacement, mode, culture) => {
      if (oldValue == null) argumentError('ArgumentNullException','oldValue','Missing search string');
      if (oldValue === '') argumentError('ArgumentException','oldValue','Empty search string');
      const text = format(replacement);
      const source = normalize(s, mode, culture), pattern = normalize(oldValue, mode, culture);
      let result = '', start = 0;
      for (let at; (at = source.indexOf(pattern, start)) >= 0;) {
        tick();
        size(result.length + at - start + text.length);
        result += s.slice(start, at) + text;
        start = at + pattern.length;
      }
      return checked(result + s.slice(start));
    };
    case 'ReplaceLineEndings': return (replacement = newLine) => {
      if (replacement === null) argumentError('ArgumentNullException','replacementText','Missing replacement text');
      if (typeof replacement !== 'string') throw new TypeError('Expected string');
      let total = s.length;
      return s.replace(/\r\n|[\n\r\f\u0085\u2028\u2029]/g, match => {
        tick();
        size(total += replacement.length - match.length);
        return replacement;
      });
    };
  }
}
