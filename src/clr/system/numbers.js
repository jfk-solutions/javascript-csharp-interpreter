import { format, isWhiteSpace } from './strings.js';
import { Thrown } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';

function round(value, digits = 0) {
  if (!Number.isInteger(digits) || digits < 0 || digits > 15) throw new RangeError('Invalid decimal places');
  const factor = 10 ** digits;
  const n = value * factor;
  const low = Math.floor(n);
  return (n - low === 0.5 && low % 2 === 0 ? low : Math.round(n)) / factor;
}

export const math = {
  PI: Math.PI, E: Math.E, Tau: Math.PI * 2, Round: round,
  Clamp: (n, min, max) => Math.min(max, Math.max(min, n)),
  Log: (n, base) => base === undefined ? Math.log(n) : Math.log(n) / Math.log(base),
};
for (const name of ['Abs','Min','Max','Pow','Sqrt','Floor','Ceiling','Truncate','Sign','Log10','Exp',
  'Sin','Cos','Tan','Asin','Acos','Atan','Atan2']) {
  const fn = Math[({ Ceiling: 'ceil', Truncate: 'trunc' })[name] ?? name.toLowerCase()];
  math[name] = (...args) => {
    if (!args.every(v => typeof v === 'number')) throw new TypeError('Expected numeric arguments');
    return fn(...args);
  };
}

function parser(parse, fallback) {
  return {
    Parse: parse,
    TryParse(input, out) {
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

function parseNumber(value, integer) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!integer && /^[+-]?(?:nan|infinity)$/i.test(text))
    return /nan/i.test(text) ? NaN : text.startsWith('-') ? -Infinity : Infinity;
  const pattern = integer ? /^[+-]?\d+$/ : /^[+-]?(?:\d[\d,]*(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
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
  if (typeof value !== 'number' && typeof value !== 'boolean') throw new TypeError('Invalid number');
  return Number(value);
}

export const numbers = {
  bool: parser(parseBool, false),
  char: { ...parser(parseChar, '\0'), IsWhiteSpace: c => isWhiteSpace(parseChar(c)),
    IsDigit: c => /^\p{Nd}$/u.test(parseChar(c)), IsLetter: c => /^\p{L}$/u.test(parseChar(c)),
    IsLetterOrDigit: c => /^[\p{L}\p{Nd}]$/u.test(parseChar(c)) },
};
numbers.Boolean = numbers.bool;
numbers.Char = numbers.char;
export const Convert = {
  ToString: value => format(value),
  ToBoolean: v => typeof v === 'string' ? parseBool(v) : numeric(v) !== 0,
  ToChar: v => typeof v === 'string' ? parseChar(v) : String.fromCharCode(Convert.ToUInt16(v)),
};

const numericTypes = new WeakMap();
export function numericConstant(target,key) {
  const type = numericTypes.get(target);
  if (type && Object.hasOwn(target,key) && typeof target[key] === 'number')
    return {type,get:()=>target[key]};
}

for (const [alias, name, min, max] of [
  ['byte','Byte',0,255], ['sbyte','SByte',-128,127],
  ['short','Int16',-32768,32767], ['ushort','UInt16',0,65535],
  ['int','Int32',-2147483648,2147483647], ['uint','UInt32',0,4294967295],
  ['long','Int64',Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER],
  ['ulong','UInt64',0,Number.MAX_SAFE_INTEGER],
]) {
  const checked = n => {
    if (!Number.isInteger(n) || n < min || n > max)
      throw new Thrown({ Name: 'OverflowException', Message: 'Value outside ' + name + ' range' });
    return n || 0;
  };
  const parse = v => checked(parseNumber(v, true));
  numbers[alias] = numbers[name] = { MinValue:min, MaxValue:max, ...parser(parse, 0) };
  numericTypes.set(numbers[alias],alias);
  Convert['To' + name] = (v, radix) => {
    if (typeof v !== 'string') return checked(round(numeric(v)));
    if (typeof radix !== 'number' || radix === 10) return parse(v);
    const digits = radix === 16 ? v.replace(/^0x/i, '') : v;
    const valid = {2:/^[01]+$/, 8:/^[0-7]+$/, 16:/^[0-9a-f]+$/i}[radix];
    if (!valid?.test(digits)) throw new Thrown({Name:'FormatException', Message:'Invalid digits'});
    return checked(parseInt(digits, radix));
  };
}

for (const [alias, name] of [['float','Single'], ['double','Double'], ['decimal','Decimal']]) {
  const narrow = alias === 'float' ? Math.fround : v => v;
  const parse = v => narrow(parseNumber(v, false));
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
  ToBoolean: (bytes, start = 0) => read(bytes, start, 1) !== 0,
  ToSingle: (bytes, start = 0) => view(bytes, start, 4).getFloat32(0, true),
  ToDouble: (bytes, start = 0) => view(bytes, start, 8).getFloat64(0, true),
  ToInt64: (bytes, start = 0) => safeInteger(view(bytes, start, 8).getBigInt64(0, true)),
  ToUInt64: (bytes, start = 0) => safeInteger(view(bytes, start, 8).getBigUint64(0, true)),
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

function safeInteger(n) {
  const value = Number(n);
  if (!Number.isSafeInteger(value)) throw new RangeError('Outside safe integer range');
  return value;
}

export function conversions(tick) {
  return Object.freeze({
    ...Convert,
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
}
