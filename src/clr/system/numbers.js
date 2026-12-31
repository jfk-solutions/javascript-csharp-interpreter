import { format, isWhiteSpace } from './strings.js';
import { Thrown, makeException } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';
import { compact, fit64 } from '../../integer.js';
import { withArgumentTypes } from '../../runtime/host.js';
import { simple } from '../../runtime/types.js';
import { isDecimal, decimal, decimalInteger, decimalNumber, roundDecimal } from '../../decimal.js';
import { Decimal, parseDecimal, decimalSign } from './decimal.js';
export { decimalConstructor, MidpointRounding } from './decimal.js';

import {math,mathResult,round} from './math.js';
export {math};

function parser(parse, fallback) {
  return {
    Parse: parse,
    TryParse(input, ...args) {
      const out = args.at(-1);
      if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
      let value;
      try { value = parse(input); }
      catch (error) {
        if (!(error instanceof Thrown)) throw error;
        out.set(fallback);
        return false;
      }
      out.set(value);
      return true;
    },
  };
}

function parseNumber(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (/^[+-]?(?:nan|infinity)$/i.test(text))
    return /nan/i.test(text) ? NaN : text.startsWith('-') ? -Infinity : Infinity;
  const pattern = /^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  if (!pattern.test(text)) throw new Thrown({ Name: 'FormatException', Message: 'Invalid number' });
  return Number(text.replaceAll(',', ''));
}

function parseBool(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (text !== 'true' && text !== 'false') throw new Thrown({ Name: 'FormatException', Message: 'Invalid boolean' });
  return text === 'true';
}

function parseChar(value) {
  if (typeof value !== 'string' || value.length !== 1) throw new Thrown({ Name: 'FormatException', Message: 'Invalid character' });
  return value;
}

function numeric(value) {
  if (value == null) return 0;
  if (isDecimal(value)) return decimalNumber(value);
  if (!['number','bigint','boolean'].includes(typeof value)) throw new TypeError('Invalid number');
  return Number(value);
}

export const numbers = {
  decimal: Decimal, Decimal,
  bool: parser(parseBool, false),
  char: { ...parser(parseChar, '\0'), IsWhiteSpace: c => isWhiteSpace(parseChar(c)),
    IsDigit: c => /^\p{Nd}$/u.test(parseChar(c)), IsLetter: c => /^\p{L}$/u.test(parseChar(c)),
    IsLetterOrDigit: c => /^[\p{L}\p{Nd}]$/u.test(parseChar(c)) },
};
numbers.Boolean = numbers.bool;
numbers.Char = numbers.char;
export const Convert = {
  ToString: withArgumentTypes((v, radix) => convertString([], v, radix), convertString),
  ToBoolean: v => isDecimal(v) ? decimalSign(v) !== 0 : typeof v === 'string' ? parseBool(v) : numeric(v) !== 0,
  ToDecimal: withArgumentTypes(v => convertDecimal([], v), convertDecimal),
  ToChar: v => typeof v === 'string' ? parseChar(v) : String.fromCharCode(Convert.ToUInt16(v)),
};

const numericTypes = new WeakMap();
numericTypes.set(numbers.bool, 'bool');
numericTypes.set(numbers.char, 'char');
numericTypes.set(Decimal, 'decimal');
const conversionObjects = new WeakSet([Convert]);
const resultTypes = new Map(Object.entries({
  ToByte:'byte', ToSByte:'sbyte', ToInt16:'short', ToUInt16:'ushort', ToInt32:'int', ToUInt32:'uint',
  ToInt64:'long', ToUInt64:'ulong', ToSingle:'float', ToDouble:'double', ToDecimal:'decimal',
  ToBoolean:'bool', ToChar:'char', ToString:'string', GetBytes:'byte[]',
  ToHexString:'string', ToHexStringLower:'string', FromHexString:'byte[]',
}));
export function numericResult(target, key) {
  if (target === math) return mathResult(key);
  if (target === Decimal && Object.hasOwn(target,key) && typeof target[key] === 'function') {
    if (key === 'GetBits') return 'int[]';
    if (key === 'Equals' || key === 'TryParse') return 'bool';
    if (key === 'Compare' || key === 'Sign') return 'int';
    return resultTypes.get(key) ?? 'decimal';
  }
  if (key === 'Parse') return numericTypes.get(target);
  if ((target === BitConverter || conversionObjects.has(target)) && Object.hasOwn(target,key))
    return resultTypes.get(key);
}
export function numericConstant(target,key) {
  const type = numericTypes.get(target);
  if (type && Object.hasOwn(target,key) && (['number','bigint'].includes(typeof target[key]) || isDecimal(target[key])))
    return {type,get:()=>target[key]};
}

for (const [alias, name, bits, signed] of [
  ['byte','Byte',8,false], ['sbyte','SByte',8,true],
  ['short','Int16',16,true], ['ushort','UInt16',16,false],
  ['int','Int32',32,true], ['uint','UInt32',32,false],
  ['long','Int64',64,true], ['ulong','UInt64',64,false],
]) {
  const limit = 1n << BigInt(signed ? bits - 1 : bits);
  const min = signed ? compact(-limit) : 0;
  const max = compact(limit - 1n);
  const checked = n => {
    if (typeof n !== 'bigint' && !Number.isInteger(n)) overflow(name);
    if (bits === 64) return fit64(n, alias, true);
    if (n < min || n > max) overflow(name);
    return Number(n) || 0;
  };
  const parse = v => checked(parseInteger(v, undefined, bits, signed, name));
  numbers[alias] = numbers[name] = { MinValue:min, MaxValue:max, ...parser(parse, 0) };
  numericTypes.set(numbers[alias],alias);
  const convert = (v, radix) => {
    // Decimal.ToInt32 truncates. Convert.ToInt32 rounds to the nearest even integer.
    if (isDecimal(v)) return checked(decimalInteger(roundDecimal(v)));
    if (typeof v === 'string') return checked(parseInteger(v, radix, bits, signed, name));
    if (v == null && typeof radix === 'number') checkRadix(radix);
    return checked(typeof v === 'bigint' ? v : round(numeric(v)));
  };
  Convert['To' + name] = withArgumentTypes(convert, ([hint], v, radix) =>
    simple(hint) === 'char' ? checked(parseChar(v).charCodeAt(0)) : convert(v, radix));
  Decimal['To' + name] = v => checked(decimalInteger(decimal(v)));
}

function convertDecimal([hint], value) {
  if (value == null) return Decimal.Zero;
  if (typeof value === 'boolean') return value ? Decimal.One : Decimal.Zero;
  if (typeof value === 'string') return parseDecimal(value);
  if (typeof value === 'number' && simple(hint) === 'float' && Number.isFinite(value))
    return decimal(Number(value.toPrecision(7)));
  return decimal(value);
}

for (const [alias, name] of [['float','Single'], ['double','Double']]) {
  const narrow = alias === 'float' ? Math.fround : v => v;
  const parse = v => narrow(parseNumber(v));
  numbers[alias] = numbers[name] = {
    ...parser(parse, 0), NaN, PositiveInfinity: Infinity, NegativeInfinity: -Infinity,
    IsFinite: v => Number.isFinite(v), IsNaN: v => Number.isNaN(v), IsInfinity: v => Math.abs(v) === Infinity,
    IsPositiveInfinity: v => v === Infinity, IsNegativeInfinity: v => v === -Infinity,
  };
  numericTypes.set(numbers[alias],alias);
  Convert['To' + name] = v => typeof v === 'string' ? parse(v) : narrow(numeric(v));
}

function read(bytes, start, count) {
  if (!(Array.isArray(bytes) || bytes instanceof Uint8Array) || !Number.isInteger(start)
    || start < 0 || start + count > bytes.length) throw new RangeError('Invalid byte range');
  let value = 0;
  for (let i = count - 1; i >= 0; i--) {
    const byte = bytes[start + i];
    if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new TypeError('Expected a byte');
    value = value * 256 + byte;
  }
  return value;
}
export const BitConverter = {
  IsLittleEndian: true,
  GetBytes: withArgumentTypes(value => getBytes([], value), getBytes),
  ToBoolean: (bytes, start = 0) => read(bytes, start, 1) !== 0,
  ToSingle: (bytes, start = 0) => view(bytes, start, 4).getFloat32(0, true),
  ToDouble: (bytes, start = 0) => view(bytes, start, 8).getFloat64(0, true),
  ToInt64: (bytes, start = 0) => compact(view(bytes, start, 8).getBigInt64(0, true)),
  ToUInt64: (bytes, start = 0) => compact(view(bytes, start, 8).getBigUint64(0, true)),
  ToUInt16: (bytes, start = 0) => read(bytes, start, 2),
  ToUInt32: (bytes, start = 0) => read(bytes, start, 4),
  ToInt16: (bytes, start = 0) => read(bytes, start, 2) << 16 >> 16,
  ToInt32: (bytes, start = 0) => read(bytes, start, 4) | 0,
};
function view(bytes, start, size) {
  const result = new DataView(new ArrayBuffer(size));
  result.setUint32(0, read(bytes, start, 4), true);
  if (size === 8) result.setUint32(4, read(bytes, start + 4, 4), true);
  return result;
}

function encodeHex(tick,digits,bytes,...range) {
  if (bytes == null)
    throw new Thrown(makeException('ArgumentNullException','Expected a byte array',null,'inArray'));
  if (!Array.isArray(bytes) && !(bytes instanceof Uint8Array)) throw new TypeError('Expected byte array');
  if (range.length && range.length !== 2) throw new TypeError('Expected offset and length');
  const [offset,length] = range.length ? range : [0,bytes.length];
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid offset',null,'offset'));
  if (!Number.isSafeInteger(length) || length < 0)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid length',null,'length'));
  if (offset > bytes.length - length)
    throw new Thrown(makeException('ArgumentOutOfRangeException','Invalid byte range',null,'offset'));
  if (length > 524288) throw new RangeError('String limit');
  let text = '';
  for (let i=offset; i<offset+length; i++) {
    tick();
    const byte = read(bytes,i,1);
    text += digits[byte >>> 4] + digits[byte & 15];
  }
  return text;
}

function hexDigit(code) {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  throw new Thrown({Name:'FormatException',Message:'Invalid hexadecimal character'});
}

function decodeHex(tick,input) {
  if (input == null)
    throw new Thrown(makeException('ArgumentNullException','Expected hexadecimal text',null,'s'));
  const text = typeof input === 'string';
  if (!text && !Array.isArray(input) && !(input instanceof Uint8Array))
    throw new TypeError('Expected hexadecimal text or UTF-8 bytes');
  if (input.length > 1048576) throw new RangeError('String limit');
  if (input.length % 2) throw new Thrown({Name:'FormatException',Message:'Expected an even number of hex digits'});
  const code = text ? i => input.charCodeAt(i) : i => read(input,i,1);
  const bytes = [];
  for (let i=0; i<input.length; i+=2) {
    tick();
    bytes.push((hexDigit(code(i)) << 4) | hexDigit(code(i+1)));
  }
  return bytes;
}

export function conversions(tick) {
  const methods = Object.freeze({
    ...Convert,
    ToHexString: (...args) => encodeHex(tick,'0123456789ABCDEF',...args),
    ToHexStringLower: (...args) => encodeHex(tick,'0123456789abcdef',...args),
    FromHexString(value) {
      if (arguments.length !== 1) throw new TypeError('Expected one hex input');
      return decodeHex(tick,value);
    },
    ToBase64String(bytes) {
      if (!(Array.isArray(bytes) || bytes instanceof Uint8Array)) throw new TypeError('Expected byte array');
      if (bytes.length > 786432) throw new RangeError('String limit');
      let raw = '';
      for (let i = 0; i < bytes.length; i++) {
        tick();
        raw += String.fromCharCode(read(bytes, i, 1));
      }
      return btoa(raw);
    },
    FromBase64String(value) {
      if (typeof value !== 'string' || value.length > 1048576) throw new TypeError('Expected a base64 string');
      const text = value.replace(/[ \t\n\r]/g, '');
      if (text.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text))
        throw new Thrown({ Name: 'FormatException', Message: 'Invalid base64 string' });
      return Array.from(atob(text), c => { tick(); return c.charCodeAt(0); });
    },
    ChangeType(value, type) {
      const name = type?.Name;
      if (typeof name !== 'string') throw new TypeError('Expected a type');
      const key = 'To' + name;
      if (!Object.hasOwn(Convert, key)) throw new TypeError('Unsupported conversion to ' + name);
      return Convert[key](value);
    },
  });
  conversionObjects.add(methods);
  return methods;
}

function checkRadix(radix) {
  if (![2,8,10,16].includes(radix))
    throw new Thrown({ Name:'ArgumentException', Message:'Base must be 2, 8, 10 or 16' });
}

function overflow(name) {
  throw new Thrown({ Name:'OverflowException', Message:'Value outside ' + name + ' range' });
}

// Bound significant digits before calling BigInt and keep the full magnitude
// until signedness and width are known. Convert uses two's complement for
// non-decimal strings, unlike Parse which reads signed decimal input.
function parseInteger(text, radix, bits, signed, name) {
  if (text == null) throw new Thrown({Name:'ArgumentNullException', Message:'Expected an integer string'});
  if (typeof text !== 'string') throw new Thrown({Name:'FormatException', Message:'Invalid integer'});
  const explicit = typeof radix === 'number';
  if (!explicit) {
    text = text.trim();
    radix = 10;
  } else {
    checkRadix(radix);
    if (!text) throw new Thrown({Name:'ArgumentOutOfRangeException', Message:'Empty digits'});
  }
  const negative = text.startsWith('-');
  if (negative && radix !== 10)
    throw new Thrown({Name:'ArgumentException', Message:'Non-decimal input must be unsigned'});
  if (negative && explicit && !signed) overflow(name);
  if (negative || text.startsWith('+')) text = text.slice(1);
  if (radix === 16) text = text.replace(/^0x/i, '');
  const valid = {2:/^[01]+$/, 8:/^[0-7]+$/, 10:/^\d+$/, 16:/^[0-9a-f]+$/i}[radix];
  if (!valid.test(text)) throw new Thrown({Name:'FormatException', Message:'Invalid digits'});
  text = text.replace(/^0+/, '') || '0';
  if (text.length > 64) overflow(name);
  if (radix === 10) return BigInt((negative ? '-' : '') + text);
  const n = BigInt(({2:'0b',8:'0o',16:'0x'})[radix] + text);
  if (n >= (1n << BigInt(bits))) overflow(name);
  return signed ? BigInt.asIntN(bits, n) : n;
}

function convertString([hint], value, radix) {
  if (typeof radix !== 'number') return format(value, undefined, hint);
  checkRadix(radix);
  if (typeof value !== 'bigint' && !Number.isInteger(value)) throw new TypeError('Expected an integer');
  let n = BigInt(value);
  if (radix !== 10 && n < 0n) {
    const type = simple(hint);
    const wide = type === 'long' || typeof value === 'bigint' || n < -2147483648n;
    n = BigInt.asUintN(wide ? 64 : type === 'short' ? 16 : 32, n);
  }
  return n.toString(radix);
}

function getBytes([hint], value) {
  if (typeof value === 'boolean') return [Number(value)];
  const type = simple(hint);
  const bytes = new ArrayBuffer(8);
  const data = new DataView(bytes);
  const result = size => Array.from(new Uint8Array(bytes, 0, size));
  if (type === 'char') {
    data.setUint16(0, parseChar(value).charCodeAt(0), true);
    return result(2);
  }
  if (typeof value !== 'bigint' && typeof value !== 'number') throw new TypeError('Expected numeric value');
  if (type === 'float') {
    data.setFloat32(0, Number(value), true);
    return result(4);
  }
  if (type === 'double' || (typeof value === 'number' && !Number.isInteger(value))) {
    data.setFloat64(0, Number(value), true);
    return result(8);
  }
  if (type === 'long' || type === 'ulong' || typeof value === 'bigint' ||
      value < -2147483648 || value > 4294967295) {
    data.setBigUint64(0, BigInt(value), true);
    return result(8);
  }
  if (['short','ushort','sbyte','byte'].includes(type)) {
    data.setUint16(0, value, true);
    return result(2);
  }
  data.setUint32(0, value, true);
  return result(4);
}
