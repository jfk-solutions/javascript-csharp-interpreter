import {Thrown} from './runtime/errors.js';

// 96-bit magnitude and a scale from 0 to 28. Preserve a zero's sign for GetBits.
const maximum = (1n << 96n) - 1n;
const values = new WeakMap();
const powers = Array.from({length:61},(_,i)=>10n ** BigInt(i));
const abs = n=>n<0n ? -n : n;
const fail = (Name,Message)=>{throw new Thrown({Name,Message});};
const overflow = ()=>fail('OverflowException','Value outside Decimal range.');

export const isDecimal = value=>values.has(value);
export function decimalParts(value) {
  const parts = values.get(value);
  if (!parts) throw new TypeError('Expected a decimal');
  return parts;
}

function pack(coefficient,scale,negativeZero = false) {
  const value = Object.create(null);
  values.set(value,Object.freeze({coefficient,scale,negative:coefficient<0n || coefficient===0n && negativeZero}));
  Object.defineProperty(value,'toString',{value:()=>decimalText(value)});
  return Object.freeze(value);
}

// Round the original quotient once to avoid double rounding near a midpoint.
function rounded(n,d,mode=0,negative=false) {
  const whole = n/d, remainder = n%d;
  if (!remainder) return whole;
  const up = mode === 0 ? remainder*2n > d || remainder*2n === d && (whole&1n) !== 0n :
    mode === 1 ? remainder*2n >= d : mode === 3 ? negative : mode === 4 && !negative;
  return up ? whole+1n : whole;
}

export function makeDecimal(coefficient,scale=0,negativeZero=false) {
  if (typeof coefficient !== 'bigint' || !Number.isInteger(scale)) throw new TypeError('Invalid decimal parts');
  const negative = coefficient<0n || coefficient===0n && negativeZero;
  let n = abs(coefficient);
  if (scale < 0) {
    if (n && scale < -28) overflow();
    if (n) n *= powers[-scale];
    scale = 0;
  }
  if (scale > 60) throw new RangeError('Decimal intermediate scale limit');
  for (let drop=Math.max(0,scale-28);drop<=scale;drop++) {
    const candidate = drop ? rounded(n,powers[drop]) : n;
    if (candidate<=maximum) return pack(negative ? -candidate : candidate,scale-drop,negative);
  }
  overflow();
}

function parse(text) {
  if (text.length > 1048576) throw new RangeError('String limit');
  const parts = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text.trim());
  if (!parts || !(parts[2] || parts[3])) fail('FormatException','Expected a decimal number.');
  const negative = parts[1] === '-';
  const frac = parts[3] ?? '';
  let scale = frac.length - Number(parts[4] ?? 0);
  let digits = (parts[2]+frac).replace(/^0+/,'');
  if (!digits) return pack(0n,Math.min(28,Math.max(0,scale)),negative);
  if (digits.length-scale > 29) overflow();
  if (scale-digits.length > 28) return pack(0n,28,negative);
  // 29 significant digits, a rounding digit and a sticky digit are enough.
  if (digits.length>31) {
    scale -= digits.length-31;
    digits = digits.slice(0,30)+(/[1-9]/.test(digits.slice(30)) ? '1' : '0');
  }
  return makeDecimal(BigInt((negative?'-':'')+digits),scale);
}

export function decimal(value) {
  if (isDecimal(value)) return value;
  if (typeof value === 'string') return parse(value);
  if (typeof value === 'bigint') return makeDecimal(value);
  if (typeof value !== 'number') throw new TypeError('Expected a decimal, number or decimal text');
  if (!Number.isFinite(value)) overflow();
  if (Number.isSafeInteger(value)) return makeDecimal(BigInt(value));
  return parse(String(Number(value.toPrecision(15))));
}

export function decimalText(value) {
  const {coefficient,scale} = decimalParts(value);
  const digits = abs(coefficient).toString().padStart(scale+1,'0');
  return (coefficient<0n ? '-' : '')+(scale ? digits.slice(0,-scale)+'.'+digits.slice(-scale) : digits);
}
export function decimalKey(value) {
  const text = decimalText(value);
  return text.includes('.') ? text.replace(/0+$/,'').replace(/\.$/,'') : text;
}
export function decimalInteger(value) {
  const {coefficient,scale} = decimalParts(value);
  return coefficient / powers[scale];
}
export const decimalNumber = value=>Number(decimalText(value));

export function roundDecimal(value,digits=0,mode=0) {
  if (!Number.isInteger(digits) || digits<0 || digits>28)
    fail('ArgumentOutOfRangeException','Invalid decimal places');
  if (!Number.isInteger(mode) || mode<0 || mode>4) fail('ArgumentException','Invalid rounding mode');
  const {coefficient,scale,negative} = decimalParts(value);
  if (digits>=scale) return value;
  const n = rounded(abs(coefficient),powers[scale-digits],mode,negative);
  return pack(negative ? -n : n,digits,negative);
}

function divide(a,b) {
  if (!b.coefficient) fail('DivideByZeroException','Attempted to divide by zero.');
  const negative = a.negative !== b.negative;
  const delta = a.scale-b.scale;
  const numerator = abs(a.coefficient), denominator = abs(b.coefficient);
  if (delta>=0 && numerator%denominator===0n)
    return pack(a.coefficient/b.coefficient,delta,negative);
  for (let scale=28;scale>=0;scale--) {
    let n = rounded(numerator*powers[scale-delta],denominator);
    if (n>maximum) continue;
    while (scale>0 && n%10n===0n) { n/=10n; scale--; }
    return pack(negative ? -n : n,scale,negative);
  }
  overflow();
}

export function decimalOp(op,left,right) {
  const x = decimal(left), y = decimal(right);
  const a = decimalParts(x), b = decimalParts(y);
  if (op === '/') return divide(a,b);
  if (op === '*') {
    const product = a.coefficient*b.coefficient, scale = a.scale+b.scale;
    // Decimal's short multiplication path retains the scale of a zero
    // product until the scale reduction exceeds 19 digits.
    const short = abs(a.coefficient)<=0xffffffffn && abs(b.coefficient)<=0xffffffffn;
    if (short ? scale>47 : product===0n) return pack(0n,0);
    return makeDecimal(product,scale,a.negative!==b.negative);
  }
  const scale = Math.max(a.scale,b.scale);
  const l = a.coefficient*powers[scale-a.scale], r = b.coefficient*powers[scale-b.scale];
  switch (op) {
    case '+':
    case '-': {
      // On cancellation the operand rescaled for addition supplies the
      // sign. A zero needs no rescaling and retains the other operand.
      const rightSign = l===0n ? a.scale<b.scale : a.scale>b.scale;
      return makeDecimal(op==='+' ? l+r : l-r,scale,rightSign ? b.negative!==(op==='-') : a.negative);
    }
    case '%':
      if (!r) fail('DivideByZeroException','Attempted to divide by zero.');
      if (abs(l)<abs(r)) return x;
      return makeDecimal(l%r,scale,a.negative);
    case '==': return l===r;
    case '!=': return l!==r;
    case '<': return l<r;
    case '>': return l>r;
    case '<=': return l<=r;
    case '>=': return l>=r;
    default: throw new TypeError('Unsupported decimal operator '+op);
  }
}
