const aliases = new Map(Object.entries({
  String:'string', Int32:'int', Int64:'long', UInt32:'uint', UInt64:'ulong',
  Int16:'short', UInt16:'ushort', Boolean:'bool', Double:'double', Single:'float',
  Char:'char', Byte:'byte', SByte:'sbyte', Decimal:'decimal', Object:'object'
}));
const integers = new Set(['byte','sbyte','short','ushort','int','uint','long','ulong','nint','nuint']);
const floating = new Set(['float','double','decimal']);
export function simple(type) {
  const name = type?.replace(/\?$/,'').split('<')[0].split('.').pop();
  return aliases.get(name) ?? name;
}
export function defaultValue(type) {
  if (type?.endsWith('?')) return null;
  const name = simple(type);
  if (integers.has(name) || floating.has(name)) return 0;
  if (name === 'bool') return false;
  if (name === 'char') return '\0';
  return null;
}
export function convert(value,type) {
  if (value == null || typeof value === 'object' || typeof value === 'function') return value;
  const name = simple(type);
  if (integers.has(name)) {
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
  if (name === 'char' && typeof value === 'number') return String.fromCharCode(value);
  if (floating.has(name)) return Number(value);
  return value;
}
export function primitiveMatch(value,type) {
  const name = simple(type);
  if (value == null) return false;
  if (integers.has(name)) return Number.isInteger(value);
  if (floating.has(name)) return typeof value === 'number';
  switch (name) {
    case 'object': case 'dynamic': return true;
    case 'string': return typeof value === 'string';
    case 'char': return typeof value === 'string' && value.length === 1;
    case 'bool': return typeof value === 'boolean';
    case 'DateTime': return value instanceof Date;
    case 'List': case 'IList': case 'IEnumerable': case 'Array': return Array.isArray(value);
    case 'Dictionary': return value instanceof Map;
    case 'HashSet': return value instanceof Set;
    case 'Exception': return typeof value === 'object' && Object.hasOwn(value,'Message');
    default:
      if (name?.endsWith('[]')) return Array.isArray(value);
      if (name?.endsWith('Exception')) return value?.Name === name;
      return undefined;
  }
}
