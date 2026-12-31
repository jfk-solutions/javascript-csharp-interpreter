import {Thrown} from '../../runtime/errors.js';
import {simple} from '../../runtime/types.js';
import {withArgumentTypes} from '../../runtime/host.js';
import {isDecimal, roundDecimal} from '../../decimal.js';
import {Decimal} from './decimal.js';

function numeric(n) {
  if (typeof n !== 'number' && typeof n !== 'bigint') throw new TypeError('Expected numeric arguments');
  return n;
}

export function round(value, digits = 0, mode = 0) {
  if (isDecimal(value)) return roundDecimal(value, digits, mode);
  if (!Number.isInteger(digits) || digits < 0 || digits > 15) throw new RangeError('Invalid decimal places');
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

export const math = {
  PI: Math.PI, E: Math.E, Tau: Math.PI * 2,
  Round: withArgumentTypes(round, (hints, value, digits, mode) =>
    mode === undefined && simple(hints[1]) === 'MidpointRounding'
      ? round(value, 0, digits) : round(value, digits, mode)),
  Abs: withArgumentTypes(n=>abs([],n),abs),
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
    return base === undefined ? result : result / Math.log(Number(numeric(base)));
  }
};
for (const name of ['Min','Max','Pow','Sqrt','Floor','Ceiling','Truncate','Log10','Exp',
  'Sin','Cos','Tan','Asin','Acos','Atan','Atan2']) {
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
  if (key === 'Sign') return 'int';
  if (['Round','Floor','Ceiling','Truncate'].includes(key))
    return hints => simple(hints[0]?.type) === 'decimal' ? 'decimal' : 'double';
  if (!['Abs','Min','Max','Clamp'].includes(key)) return 'double';
  return hints=>{
    const types = hints.map(h=>simple(h.type));
    return ['decimal','double','float','ulong','long','uint','int'].find(t=>types.includes(t)) ?? types[0];
  };
}
