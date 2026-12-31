import {Thrown} from '../../runtime/errors.js';
import {simple} from '../../runtime/types.js';
import {withArgumentTypes} from '../../runtime/host.js';
import {isReference} from '../../runtime/references.js';
import {makeTuple} from '../../runtime/tuples.js';
import {compact,fit64} from '../../integer.js';
import {isDecimal, roundDecimal} from '../../decimal.js';
import {Decimal} from './decimal.js';

function numeric(n) {
  if (typeof n !== 'number' && typeof n !== 'bigint') throw new TypeError('Expected numeric arguments');
  return n;
}

export function round(value, digits = 0, mode = 0) {
  if (isDecimal(value)) return roundDecimal(value, digits, mode);
  if (!Number.isInteger(digits) || digits < 0 || digits > 15)
    throw new Thrown({Name:'ArgumentOutOfRangeException',Message:'Invalid decimal places'});
  if (!Number.isInteger(mode) || mode < 0 || mode > 4)
    throw new Thrown({Name:'ArgumentException', Message:'Invalid MidpointRounding value'});
  const factor = 10 ** digits;
  const number = Number(numeric(value));
  if (Math.abs(number) >= 1e16) return number;
  const n = number * factor;
  if (mode === 1) return Math.sign(n) * Math.round(Math.abs(n)) / factor;
  if (mode === 2) return Math.trunc(n) / factor;
  if (mode === 3) return Math.floor(n) / factor;
  if (mode === 4) return Math.ceil(n) / factor;
  const low = Math.floor(n);
  return (n - low === 0.5 && low % 2 === 0 ? low : Math.round(n)) / factor;
}

const minimum = new Map([['sbyte',-128],['short',-32768],['int',-2147483648],['long',-9223372036854775808n]]);
function abs([type],n) {
  if (isDecimal(n)) return Decimal.Abs(n);
  numeric(n);
  if (n === minimum.get(simple(type)) || n === -9223372036854775808n)
    throw new Thrown({Name:'OverflowException',Message:'Negating the minimum value is invalid.'});
  return typeof n === 'bigint' ? n < 0n ? -n : n : Math.abs(n);
}

function integral(value) {
  if (typeof value !== 'bigint' && !Number.isSafeInteger(value)) throw new TypeError('Expected an integer');
  return BigInt(value);
}

function outArgument(out) {
  if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
  return out;
}

function divisionType(types) {
  const [a,b,out] = types.map(simple);
  if (types.length===3) return [a,b,out].some(t=>['long','uint'].includes(t)) ? 'long' : 'int';
  if (a===b && minimum.has(a)) return a;
  return ['ulong','long','uint','int','ushort','byte'].find(t=>a===t || b===t) ?? 'int';
}

function divRem(types,left,right,out) {
  const x = integral(left), y = integral(right);
  const type = divisionType(types.length ? types : [typeof left==='bigint' ? 'long' : 'int']);
  if (y===0n) throw new Thrown({Name:'DivideByZeroException',Message:'Attempted to divide by zero.'});
  if (y===-1n && (type==='int' || type==='long') && x===BigInt(minimum.get(type)))
    throw new Thrown({Name:'OverflowException',Message:'Division result exceeds the integer range.'});
  let quotient = x/y;
  if (type==='sbyte' || type==='short') quotient = BigInt.asIntN(type==='sbyte' ? 8 : 16,quotient);
  const remainder = compact(x%y);
  if (out!==undefined) {
    outArgument(out).set(remainder);
    return compact(quotient);
  }
  return makeTuple([compact(quotient),remainder],[{type,name:'Quotient'},{type,name:'Remainder'}],v=>v);
}

function productType(types) {
  return types.some(t=>['uint','ulong'].includes(simple(t))) ? 'ulong' : 'long';
}

function bigMul(types,left,right,low) {
  const product = integral(left)*integral(right);
  const type = productType(types);
  if (low===undefined) {
    if (types.some(t=>['long','ulong'].includes(simple(t))))
      throw new TypeError('128-bit return values are unavailable');
    return fit64(product,type,true);
  }
  outArgument(low).set(fit64(product,type));
  return fit64(product >> 64n,type);
}

export const math = {
  PI: Math.PI, E: Math.E, Tau: Math.PI * 2,
  Round: withArgumentTypes(round, (hints, value, digits, mode) =>
    mode === undefined && simple(hints[1]) === 'MidpointRounding'
      ? round(value, 0, digits) : round(value, digits, mode)),
  Abs: withArgumentTypes(n=>abs([],n),abs),
  DivRem: withArgumentTypes((...args)=>divRem([],...args),divRem),
  BigMul: withArgumentTypes((...args)=>bigMul([],...args),bigMul),
  IEEERemainder(left,right) {
    const x = Number(numeric(left)), y = Math.abs(Number(numeric(right)));
    const rem = x % y;
    if (!Number.isFinite(y) || !rem) return rem;
    // At a midpoint the nearer even quotient wins. Reduce modulo 2*y
    // to check parity without rounding a potentially huge quotient.
    const distance = Math.abs(rem), other = y - distance;
    if (distance > other || distance===other && Math.abs(x % (2*y))>=y)
      return rem - Math.sign(rem)*y;
    return rem;
  },
  Clamp(n,min,max) {
    if (isDecimal(n) || isDecimal(min) || isDecimal(max)) return Decimal.Clamp(n,min,max);
    numeric(n); numeric(min); numeric(max);
    if (min > max) throw new Thrown({Name:'ArgumentException',Message:'Minimum exceeds maximum.'});
    return n < min ? min : n > max ? max : n;
  },
  Sign(n) {
    if (isDecimal(n)) return Decimal.Sign(n);
    numeric(n);
    if (Number.isNaN(n)) throw new Thrown({Name:'ArithmeticException',Message:'NaN has no sign.'});
    return n < 0 ? -1 : n > 0 ? 1 : 0;
  },
  Log(n,base) {
    const result = Math.log(Number(numeric(n)));
    if (base===undefined) return result;
    base = Number(numeric(base));
    if (base===1 || result!==0 && (base===0 || base===Infinity)) return NaN;
    return result / Math.log(base);
  }
};
for (const name of ['Min','Max','Pow','Sqrt','Cbrt','Floor','Ceiling','Truncate','Log10','Log2','Exp',
  'Sin','Cos','Tan','Asin','Acos','Atan','Atan2','Sinh','Cosh','Tanh','Asinh','Acosh','Atanh']) {
  const fn = Math[({ Ceiling: 'ceil', Truncate: 'trunc' })[name] ?? name.toLowerCase()];
  math[name] = (...args) => {
    if (Object.hasOwn(Decimal, name) && args.some(isDecimal)) return Decimal[name](...args);
    args.forEach(numeric);
    if ((name === 'Min' || name === 'Max') && args.some(v=>typeof v === 'bigint'))
      return args.reduce((x,y)=>Number.isNaN(x) || (name === 'Min' ? x < y : x > y) ? x : y);
    return fn(...args.map(Number));
  };
}

export function mathResult(key) {
  if (key==='DivRem') return hints=>{
    const type = divisionType(hints.map(h=>h.type));
    return hints.length===3 ? type : '('+type+' Quotient,'+type+' Remainder)';
  };
  if (key==='BigMul') return hints=>productType(hints.map(h=>h.type));
  if (key === 'Sign') return 'int';
  if (['Round','Floor','Ceiling','Truncate'].includes(key))
    return hints => simple(hints[0]?.type) === 'decimal' ? 'decimal' : 'double';
  if (!['Abs','Min','Max','Clamp'].includes(key)) return 'double';
  return hints=>{
    const types = hints.map(h=>simple(h.type));
    return ['decimal','double','float','ulong','long','uint','int'].find(t=>types.includes(t)) ?? types[0];
  };
}
