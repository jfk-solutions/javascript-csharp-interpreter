import { format, isWhiteSpace } from './strings.js';
import { byteCodec, read, writeBuffer, bitString, bitView, byteArray } from './byte-codec.js';
import { Thrown } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';
import { compact, fit64 } from '../../integer.js';
import { withArgumentTypes, withCallContext } from '../../runtime/host.js';
import { simple } from '../../runtime/types.js';
import { isDecimal, decimal, decimalInteger, decimalNumber, roundDecimal } from '../../decimal.js';
import { Decimal, parseDecimal, decimalSign } from './decimal.js';
import { invariantNumber, localNumber } from './numeric-provider.js';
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
      try { value = parse(input,...args.slice(0,-1)); }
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
    return /nan/i.test(text) ? -NaN : text.startsWith('-') ? -Infinity : Infinity;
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
  Base64FormattingOptions:Object.freeze({None:0,InsertLineBreaks:1}),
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
  ToDecimal: withArgumentTypes((v,provider) => convertDecimal([], v,provider), convertDecimal),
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
  SingleToInt32Bits:'int', SingleToUInt32Bits:'uint', Int32BitsToSingle:'float', UInt32BitsToSingle:'float',
  DoubleToInt64Bits:'long', DoubleToUInt64Bits:'ulong', Int64BitsToDouble:'double', UInt64BitsToDouble:'double',
  TryWriteBytes:'bool', TryToHexString:'bool', TryToHexStringLower:'bool',
  ToBase64String:'string', FromBase64String:'byte[]', ToBase64CharArray:'int', FromBase64CharArray:'byte[]',
  TryFromBase64String:'bool', TryFromBase64Chars:'bool', TryToBase64Chars:'bool',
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
  if ((target===numbers.double || target===numbers.float) && key.startsWith('Is')) return 'bool';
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
  const parse = (v,styles,provider) => checked(parseInteger(invariantNumber(v,provider ?? styles),undefined,bits,signed,name));
  numbers[alias] = numbers[name] = { MinValue:min, MaxValue:max, ...parser(parse, 0) };
  numericTypes.set(numbers[alias],alias);
  const convert = (v, radix) => {
    // Decimal.ToInt32 truncates. Convert.ToInt32 rounds to the nearest even integer.
    if (isDecimal(v)) return checked(decimalInteger(roundDecimal(v)));
    if (typeof v === 'string') return checked(parseInteger(invariantNumber(v,radix), radix, bits, signed, name));
    if (v == null && typeof radix === 'number') checkRadix(radix);
    return checked(typeof v === 'bigint' ? v : round(numeric(v)));
  };
  Convert['To' + name] = withArgumentTypes(convert, ([hint], v, radix) =>
    simple(hint) === 'char' ? checked(parseChar(v).charCodeAt(0)) : convert(v, radix));
  Decimal['To' + name] = v => checked(decimalInteger(decimal(v)));
}

function convertDecimal([hint], value, provider) {
  if (value == null) return Decimal.Zero;
  if (typeof value === 'boolean') return value ? Decimal.One : Decimal.Zero;
  if (typeof value === 'string') return parseDecimal(value,provider);
  if (typeof value === 'number' && simple(hint) === 'float' && Number.isFinite(value))
    return decimal(Number(value.toPrecision(7)));
  return decimal(value);
}

// IEEE equality operators keep their usual unordered NaN behavior. The
// strongly typed value methods instead compare all NaNs equal and below -∞.
export function floatingMember(value,key,type) {
  const equals = key==='Equals';
  function compare(hint,other) {
    const declared = simple(hint?.type);
    const boxed = declared==='object' || declared==='ValueType' || hint?.type?.endsWith('?');
    const actual = simple(hint?.boxedType) ?? declared;
    const compatible = boxed ? actual===type : type==='double' || actual!=='double';
    if (compatible && declared==='char' && typeof other==='string') other = other.charCodeAt(0);
    if (!compatible || typeof other!=='number' && typeof other!=='bigint') {
      if (equals) return false;
      if (other==null) return 1;
      throw new Thrown({Name:'ArgumentException',Message:'Expected a '+type+' value'});
    }
    const right = type==='float' ? Math.fround(Number(other)) : Number(other);
    const equal = value===right || Number.isNaN(value) && Number.isNaN(right);
    if (equals) return equal;
    if (equal) return 0;
    return value<right || Number.isNaN(value) ? -1 : 1;
  }
  const fn = withCallContext(other=>compare(undefined,other),(_,hints,other)=>compare(hints[0],other));
  return {result:equals ? 'bool' : 'int',get:()=>fn};
}

const signBits = new DataView(new ArrayBuffer(8));
function negative(value) {
  // Preserve signed zero. A JavaScript engine may canonicalize NaNs before
  // this call, so only the sign of the received payload is observable.
  signBits.setFloat64(0,value);
  return signBits.getUint8(0)>=128;
}

for (const [alias, name] of [['float','Single'], ['double','Double']]) {
  const narrow = alias === 'float' ? Math.fround : v => v;
  const minimum = alias==='float' ? 2**-126 : 2**-1022;
  const maximum = alias==='float' ? (2-2**-23)*2**127 : Number.MAX_VALUE;
  const classify = test => value => {
    if (typeof value!=='number' && typeof value!=='bigint') throw new TypeError('Expected a number');
    return test(narrow(Number(value)));
  };
  const parse = (v,styles,provider) => narrow(parseNumber(invariantNumber(v,provider ?? styles)));
  numbers[alias] = numbers[name] = {
    ...parser(parse, 0), NaN:-NaN, PositiveInfinity: Infinity, NegativeInfinity: -Infinity,
    Epsilon:alias==='float' ? 2**-149 : Number.MIN_VALUE, NegativeZero:-0, MaxValue:maximum, MinValue:-maximum,
    E:narrow(Math.E), Pi:narrow(Math.PI), Tau:narrow(2*Math.PI),
    IsFinite:classify(Number.isFinite), IsNaN:classify(Number.isNaN), IsInfinity:classify(v=>Math.abs(v)===Infinity),
    IsPositiveInfinity:classify(v=>v===Infinity), IsNegativeInfinity:classify(v=>v===-Infinity),
    IsNegative:classify(negative), IsPositive:classify(v=>!negative(v)), IsRealNumber:classify(v=>!Number.isNaN(v)),
    IsNormal:classify(v=>Number.isFinite(v) && Math.abs(v)>=minimum),
    IsSubnormal:classify(v=>v!==0 && Math.abs(v)<minimum),
    IsInteger:classify(Number.isInteger), IsEvenInteger:classify(v=>v%2===0),
    IsOddInteger:classify(v=>Math.abs(v%2)===1),
    IsPow2:classify(v=>v>0 && Number.isFinite(v) && 2**Math.round(Math.log2(v))===v),
  };
  numericTypes.set(numbers[alias],alias);
  Convert['To' + name] = (v,provider) => typeof v === 'string' ? parse(v,provider) : narrow(numeric(v));
}

export function bitConverter(tick) {
  const write = ([destType,valueType],dest,value)=>writeBuffer(tick,dest,'byte',destType,getBytes([valueType],value));
  const methods = Object.freeze({...BitConverter,
    ToString:(...args)=>bitString(tick,...args),
    TryWriteBytes:withArgumentTypes((...args)=>write([],...args),write)
  });
  conversionObjects.add(methods);
  return methods;
}
export const BitConverter = {
  IsLittleEndian: true,
  ToChar:(bytes,start)=>String.fromCharCode(read(bytes,start,2)),
  SingleToInt32Bits:value=>BitConverter.ToInt32(getBytes(['float'],value)),
  SingleToUInt32Bits:value=>BitConverter.ToUInt32(getBytes(['float'],value)),
  DoubleToInt64Bits:value=>BitConverter.ToInt64(getBytes(['double'],value)),
  DoubleToUInt64Bits:value=>BitConverter.ToUInt64(getBytes(['double'],value)),
  Int32BitsToSingle:value=>BitConverter.ToSingle(getBytes(['int'],value)),
  UInt32BitsToSingle:value=>BitConverter.ToSingle(getBytes(['uint'],value)),
  Int64BitsToDouble:value=>BitConverter.ToDouble(getBytes(['long'],value)),
  UInt64BitsToDouble:value=>BitConverter.ToDouble(getBytes(['ulong'],value)),
  GetBytes: withArgumentTypes(value => getBytes([], value), getBytes),
  ToBoolean: (bytes, start) => read(bytes, start, 1) !== 0,
  ToSingle: (bytes, start) => bitView(bytes, start, 4).getFloat32(0, true),
  ToDouble: (bytes, start) => bitView(bytes, start, 8).getFloat64(0, true),
  ToInt64: (bytes, start) => compact(bitView(bytes, start, 8).getBigInt64(0, true)),
  ToUInt64: (bytes, start) => compact(bitView(bytes, start, 8).getBigUint64(0, true)),
  ToUInt16: (bytes, start) => read(bytes, start, 2),
  ToUInt32: (bytes, start) => read(bytes, start, 4),
  ToInt16: (bytes, start) => read(bytes, start, 2) << 16 >> 16,
  ToInt32: (bytes, start) => read(bytes, start, 4) | 0,
};

export function conversions(tick) {
  const methods = Object.freeze({
    ...Convert,
    ...byteCodec(tick),
    ChangeType(value, type, provider) {
      const name = type && Object.getOwnPropertyDescriptor(type,'Name')?.value;
      if (typeof name !== 'string') throw new TypeError('Expected a type');
      const key = 'To' + name;
      if (!Object.hasOwn(Convert, key)) throw new TypeError('Unsupported conversion to ' + name);
      return Convert[key](value,provider);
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
  if (typeof radix !== 'number') {
    const text = format(value,undefined,hint);
    return typeof value === 'number' || typeof value === 'bigint' || isDecimal(value)
      ? localNumber(text,value,radix) : text;
  }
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
  if (typeof value === 'boolean') return byteArray([Number(value)]);
  const type = simple(hint);
  const bytes = new ArrayBuffer(8);
  const data = new DataView(bytes);
  const result = size => byteArray(Array.from(new Uint8Array(bytes, 0, size)));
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
