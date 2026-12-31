import { DateOnly, TimeOnly, isDateOnly, isTimeOnly } from '../clr/system/calendar.js';
import { Guid, isGuidString } from '../clr/system/guid.js';
import { isSequence } from '../clr/sequence.js';
import {fit64} from '../integer.js';
import {decimal,isDecimal,decimalInteger,decimalNumber} from '../decimal.js';
import {Thrown} from './errors.js';
import {isIndex,isRange} from './range.js';
import { newDate, duration, isTimeSpan } from '../clr/system/dates.js';

const aliases = new Map(Object.entries({
  String:'string', Int32:'int', Int64:'long', UInt32:'uint', UInt64:'ulong',
  Int16:'short', UInt16:'ushort', Boolean:'bool', Double:'double', Single:'float',
  Char:'char', Byte:'byte', SByte:'sbyte', Decimal:'decimal', Object:'object'
}));
// Fixed lookup tables only: don't retain arbitrary identifiers or slices of
// script source from one interpreter instance in another.
const shortNames = new Map(aliases);
const qualifiedAliases = new Map(aliases);
for (const [clr,keyword] of aliases) {
  shortNames.set(keyword,keyword);
  qualifiedAliases.set('System.'+clr,keyword);
}
export function canonicalToken(name) {
  return qualifiedAliases.get(name) ?? name;
}
const integers = new Set(['byte','sbyte','short','ushort','int','uint','long','ulong','nint','nuint']);
const floating = new Set(['float','double','decimal']);
// Only top-level dots separate namespaces and nested types.
export function typePath(name) {
  if (!name.includes('.') && !name.includes('<')) return [{name,args:[]}];
  const parts = [];
  let start = 0, depth = 0;
  for (let i=0;i<=name.length;i++) {
    const c = name[i];
    if (i === name.length || !depth && c === '.') {
      const segment = name.slice(start,i);
      const open = segment.indexOf('<');
      parts.push(open < 0 ? {name:segment,args:[]} : {name:segment.slice(0,open),args:typeArguments(segment)});
      start = i+1;
    } else if ('<(['.includes(c)) depth++;
    else if ('>)]'.includes(c)) depth--;
  }
  return parts;
}
export function typeArguments(name) {
  const start = name.indexOf('<');
  if (start < 0) return [];
  let depth = 0, pos = start+1;
  const result = [];
  for (let i=pos;i<name.length;i++) {
    const c = name[i];
    if (!depth && (c === ',' || c === '>')) {
      result.push(name.slice(pos,i).trim());
      if (c === '>') return result;
      pos = i+1;
    } else if ('<(['.includes(c)) depth++;
    else if ('>)]'.includes(c)) depth--;
  }
  return result;
}
export function simple(type) {
  if (type == null) return;
  const known = shortNames.get(type);
  if (known !== undefined) return known;
  // Only dots before the first generic argument qualify the outer type.
  const open = type.indexOf('<');
  const end = open >= 0 ? open : type.endsWith('?') ? type.length-1 : type.length;
  const start = type.lastIndexOf('.',end-1)+1;
  if (!start && end === type.length) return type;
  const name = type.slice(start,end);
  return aliases.get(name) ?? name;
}
export function defaultValue(type) {
  if (type?.endsWith('?') || /^(System\.)?Nullable</.test(type)) return null;
  const name = simple(type);
  if (name === 'TimeSpan') return duration(0);
  if (name === 'decimal') return decimal(0);
  if (name === 'DateTime') return newDate(0);
  if (name === 'DateOnly') return DateOnly.MinValue;
  if (name === 'TimeOnly') return TimeOnly.MinValue;
  if (name === 'Guid') return Guid.Empty;
  if (integers.has(name) || floating.has(name)) return 0;
  if (name === 'bool') return false;
  if (name === 'char') return '\0';
  return null;
}
export function convert(value,type) {
  if (value == null) return value;
  const name = simple(type);
  if (name === 'decimal') return decimal(value);
  if (isDecimal(value)) {
    if (name === 'double') return decimalNumber(value);
    if (name === 'float') return Math.fround(decimalNumber(value));
    if (!integers.has(name) && name !== 'char') return value;
    const n = decimalInteger(value);
    if (name === 'long' || name === 'ulong') return fit64(n,name,true);
    const bits = {byte:8,sbyte:8,char:16,short:16,ushort:16,int:32,uint:32}[name] ?? 64;
    const unsigned = name === 'byte' || name === 'char' || name.startsWith('u') || name === 'nuint';
    if ((unsigned ? BigInt.asUintN(bits,n) : BigInt.asIntN(bits,n)) !== n)
      throw new Thrown({Name:'OverflowException',Message:'Decimal outside '+name+' range.'});
    return name === 'char' ? String.fromCharCode(Number(n)) : Number(n);
  }
  if (typeof value === 'object' || typeof value === 'function') return value;
  if (integers.has(name)) {
    if (name === 'long' || name === 'ulong') {
      if (typeof value !== 'number' && typeof value !== 'bigint') {
        value = typeof value === 'string' && value.length === 1 ? value.charCodeAt(0) : Number(value);
      }
      return fit64(value,name);
    }
    if (typeof value === 'bigint') {
      const bits = {byte:8,sbyte:8,short:16,ushort:16,int:32,uint:32}[name];
      if (bits) return Number(name === 'byte' || name.startsWith('u') ?
        BigInt.asUintN(bits,value) : BigInt.asIntN(bits,value));
    }
    const n = Math.trunc(typeof value === 'string' && value.length === 1 ? value.charCodeAt(0) : Number(value));
    switch (name) {
      case 'int': return n | 0;
      case 'uint': return n >>> 0;
      case 'byte': return n & 255;
      case 'sbyte': return n << 24 >> 24;
      case 'ushort': return n & 65535;
      case 'short': return n << 16 >> 16;
      default: return n;
    }
  }
  if (name === 'char' && typeof value === 'bigint') return String.fromCharCode(Number(BigInt.asUintN(16,value)));
  if (name === 'char' && typeof value === 'number') return String.fromCharCode(value);
  if (name === 'float') return Math.fround(Number(value));
  if (floating.has(name)) return Number(value);
  return value;
}
function arrayElementName(name) {
  const short = name.replace(/^System\./, '');
  return aliases.get(short) ?? short;
}

// A nonempty Nullable<T> boxes as T. Keep this normalization local to
// matching: declarations and default values still need the nullable type.
function matchName(type) {
  const underlying = /^(?:System\.)?Nullable<(.+)>$/.exec(type)?.[1];
  const name = simple(underlying ?? type);
  return name === 'IntPtr' ? 'nint' : name === 'UIntPtr' ? 'nuint' : name;
}

export function scalarBoxType(type) {
  const name = matchName(type);
  if (integers.has(name) || floating.has(name) || ['char','bool','string','Guid'].includes(name)) return name;
}

export function primitiveMatch(value,type,sourceType) {
  if (value == null) return false;
  const name = matchName(type);
  if (isDecimal(value)) return ['object','dynamic','decimal','ValueType'].includes(name);
  const array = /^(.*)\[(,*)\]\??$/.exec(type);
  if (array) {
    if (!Array.isArray(value)) return false;
    const rank = value[Symbol.for('csharp.dimensions')]?.length ?? 1;
    if (rank !== array[2].length + 1) return false;
    const actual = value[Symbol.for('csharp.arrayType')];
    if (!actual) return true;
    const expected = arrayElementName(array[1]);
    const element = arrayElementName(actual.replace(/\[,*\]$/, ''));
    if (expected === element) return true;
    // CLR reference arrays are covariant. Value types cannot be boxed in place.
    return expected === 'object' && !integers.has(element) && !floating.has(element)
      && !['bool','char','Guid','TimeSpan','DateTime','DateOnly','TimeOnly'].includes(element) && !element.endsWith('?');
  }
  const source = matchName(sourceType);
  if (source === 'Guid' && isGuidString(value)) return ['object','dynamic','Guid','ValueType'].includes(name);
  if (source === 'string' && (name === 'Guid' || name === 'char')) return false;
  // Char and String both have a JS string representation. Only infer Char
  // from the length for host values without a declared scalar type.
  if (source === 'char' && typeof value === 'string')
    return value.length === 1 && ['object','dynamic','char','ValueType'].includes(name);
  if (name === 'ValueType') {
    if (isIndex(value) || isRange(value)) return true;
    if (source === 'bool' && typeof value === 'boolean') return true;
    if ((integers.has(source) || floating.has(source)) &&
        (typeof value === 'number' || typeof value === 'bigint')) return true;
  }
  if ((typeof value === 'number' || typeof value === 'bigint') &&
      (integers.has(source) || floating.has(source)) && (integers.has(name) || floating.has(name)))
    return source === name;
  if (integers.has(name)) {
    if (typeof value === 'bigint') return name === (value > 9223372036854775807n ? 'ulong' : 'long');
    return Number.isInteger(value);
  }
  if (floating.has(name)) return typeof value === 'number';
  switch (name) {
    case 'object': case 'dynamic': return true;
    case 'string': return typeof value === 'string';
    case 'char': return typeof value === 'string' && value.length === 1;
    case 'bool': return typeof value === 'boolean';
    case 'DateTime': return value instanceof Date;
    case 'DateOnly': return isDateOnly(value);
    case 'TimeOnly': return isTimeOnly(value);
    case 'TimeSpan': return isTimeSpan(value);
    case 'Index': return isIndex(value);
    case 'Range': return isRange(value);
    case 'IEnumerable': return isSequence(value);
    case 'List': case 'IList': case 'Array': return Array.isArray(value);
    case 'Dictionary': return value instanceof Map;
    case 'HashSet': return value instanceof Set;
    case 'Exception': return typeof value === 'object' && Object.hasOwn(value,'Message');
    default:
      if (name?.endsWith('Exception')) return value?.Name === name;
      return undefined;
  }
}
