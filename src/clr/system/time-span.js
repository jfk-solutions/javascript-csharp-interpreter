import { Thrown } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';
import { fit64 } from '../../integer.js';

const ticksPerMs = 10000n;
const spans = new WeakSet();
export const isTimeSpan = value => spans.has(value);
const pad = (n, width = 2) => String(n).padStart(width, '0');
function ticksOf(value) {
  if (typeof value !== 'bigint' && !Number.isInteger(value)) throw new TypeError('Expected integer ticks');
  return BigInt(value);
}
function invalid() {
  throw new Thrown({Name:'FormatException', Message:'Invalid date or time'});
}
function attempt(parse, fallback, out) {
  if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
  let value;
  try { value = parse(); }
  catch (error) {
    if (!(error instanceof Thrown || error instanceof RangeError)) throw error;
    out.set(fallback);
    return false;
  }
  out.set(value);
  return true;
}
export const units = { Days: 86400000, Hours: 3600000, Minutes: 60000, Seconds: 1000, Milliseconds: 1 };
const divisors = { Hours:24n, Minutes:60n, Seconds:60n, Milliseconds:1000n };
export function scaledTicks(value, scale) {
  return scaleInterval(value, BigInt(scale) * ticksPerMs);
}

function scaleInterval(value, multiplier) {
  if (typeof value === 'bigint') return value * multiplier;
  if (!Number.isFinite(value)) throw new RangeError('Invalid time interval');
  if (Number.isInteger(value)) return BigInt(value) * multiplier;
  return BigInt(Math.trunc(value * Number(multiplier)));
}

export function duration(ms) {
  return fromTicks(scaledTicks(ms, 1));
}

function required(span) {
  if (!isTimeSpan(span)) throw new Thrown({Name:'ArgumentException',Message:'Expected TimeSpan'});
  return BigInt(span.Ticks);
}
function compare(a,b) {
  const left = required(a), right = required(b);
  return left<right ? -1 : left>right ? 1 : 0;
}
function scale(ticks,value,divide) {
  if (typeof value !== 'number' && typeof value !== 'bigint') throw new TypeError('Expected numeric scale');
  if (Number.isNaN(value)) throw new Thrown({Name:'ArgumentException',Message:'Invalid TimeSpan scale'});
  const n = divide ? Number(ticks)/Number(value) : Number(ticks)*Number(value);
  if (!Number.isFinite(n)) throw new Thrown({Name:'OverflowException',Message:'Interval outside TimeSpan range'});
  // The maximum signed Int64 rounds to 2^63 as a double.
  if (n===2**63) return TimeSpan.MaxValue;
  const low = Math.floor(n);
  return fromTicks(n-low===0.5 && low%2===0 ? low : Math.round(n));
}
const spanMethods = {
  Add(other) { return fromTicks(required(this)+required(other)); },
  Subtract(other) { return fromTicks(required(this)-required(other)); },
  Negate() { return fromTicks(-required(this)); },
  Duration() { return this.Ticks<0 ? this.Negate() : this; },
  Multiply(factor) { return scale(required(this),factor,false); },
  Divide(divisor) {
    return isTimeSpan(divisor) ? Number(this.Ticks)/Number(divisor.Ticks) : scale(required(this),divisor,true);
  },
  CompareTo(other) { return other==null ? 1 : compare(this,other); },
  Equals(other) { return isTimeSpan(other) && this.Ticks===other.Ticks; },
  GetHashCode() {
    const ticks = required(this);
    return Number(BigInt.asIntN(32,ticks^(ticks>>32n)));
  },
  ToString(spec,provider) { return formatTimeSpan(this,spec,provider); }
};

export function fromTicks(value) {
  const ticks = ticksOf(value);
  const result = { Ticks: fit64(ticks, 'long', true) };
  for (const [label, scale] of Object.entries(units)) {
    const unit = BigInt(scale) * ticksPerMs;
    const whole = ticks / unit;
    result[label] = Number(label === 'Days' ? whole : whole % divisors[label]);
    // Total* properties, unlike the individual components, are .NET doubles.
    result['Total' + label] = Number(ticks) / Number(unit);
  }
  result.Microseconds = Number(ticks / 10n % 1000n);
  result.Nanoseconds = Number(ticks % 10n) * 100;
  result.TotalMicroseconds = Number(ticks) / 10;
  result.TotalNanoseconds = Number(ticks) * 100;
  spans.add(result);
  return Object.freeze(Object.assign(result,spanMethods));
}
export const TimeSpan = {
  get Zero() { return duration(0); },
  get MinValue() { return fromTicks(-(1n << 63n)); },
  get MaxValue() { return fromTicks((1n << 63n) - 1n); },
  TicksPerMicrosecond:10, TicksPerMillisecond:10000, TicksPerSecond:10000000,
  TicksPerMinute:600000000, TicksPerHour:36000000000, TicksPerDay:864000000000,
  Compare:compare, Equals:(left,right)=>compare(left,right)===0,
  FromTicks: fromTicks,
  Parse:(value,provider)=>parseSpan(value,provider),
  TryParse(value,...args) {
    return attempt(()=>parseSpan(value,args.length===2 ? args[0] : null),duration(0),args.at(-1));
  },
  ParseExact:(value,spec,provider,style)=>parseSpan(value,provider,spec,style),
  TryParseExact(value,spec,provider,...args) {
    return attempt(()=>parseSpan(value,provider,spec,args.length===2 ? args[0] : 0),duration(0),args.at(-1));
  },
};
const factors = [...Object.values(units).map(n=>BigInt(n)*ticksPerMs),10n];
function components(start,args) {
  if (args.length+start>factors.length) throw new TypeError('Too many TimeSpan components');
  let total = 0n;
  for (let i=0;i<args.length;i++) total += ticksOf(args[i])*factors[start+i];
  return fromTicks(total);
}
export function newTimeSpan(...args) {
  if (args.length<=1) return fromTicks(args.length ? args[0] : 0);
  if (args.length===2) throw new TypeError('Expected ticks or hours, minutes and seconds');
  return components(args.length===3 ? 1 : 0,args);
}
for (const [i,label] of [...Object.keys(units),'Microseconds'].entries())
  TimeSpan['From'+label] = (...args)=>args.length===1 ? fromTicks(scaleInterval(args[0],factors[i])) : components(i,args);

function separator(provider) {
  const format = provider && Object.getOwnPropertyDescriptor(provider,'NumberFormat')?.value;
  const value = Object.getOwnPropertyDescriptor(format ?? provider ?? {},'NumberDecimalSeparator')?.value;
  return typeof value==='string' && value.length===1 ? value : '.';
}

// Parse and format custom specifiers with the same bounded token scanner.
// Unlike DateTime, TimeSpan requires literal separators to be escaped.
function* tokens(spec) {
  if (typeof spec!=='string' || spec.length<2 || spec.length>1024) invalid();
  for (let i=0;i<spec.length;) {
    let code = spec[i++];
    if (code==='\\') {
      if (i===spec.length) invalid();
      yield {literal:spec[i++]};
    } else if (code==="'" || code==='"') {
      let literal = '';
      while (i<spec.length && spec[i]!==code) {
        if (spec[i]==='\\') i++;
        if (i>=spec.length) invalid();
        literal += spec[i++];
      }
      if (spec[i++]!==code) invalid();
      yield {literal};
    } else {
      const single = code==='%';
      if (single) code = spec[i++];
      const max = {d:8,h:2,m:2,s:2,f:7,F:7}[code];
      if (!max) invalid();
      let width = 1;
      if (!single) while (i<spec.length && spec[i]===code) { width++; i++; }
      if (width>max) invalid();
      yield {code,width,max};
    }
  }
}

function build(negative,d,h,m,s,fraction) {
  if (h>23 || m>59 || s>59 || d>10675199)
    throw new Thrown({Name:'OverflowException',Message:'Interval outside TimeSpan range'});
  const whole = BigInt(((d*24+h)*60+m)*60+s);
  const ticks = whole*10000000n + BigInt(fraction.padEnd(7,'0'));
  return fromTicks(negative ? -ticks : ticks);
}

function custom(value,spec,style) {
  const fields = {};
  let i = 0;
  for (const {code,width,literal,max} of tokens(spec)) {
    if (literal!==undefined) {
      if (!value.startsWith(literal,i)) invalid();
      i += literal.length;
      continue;
    }
    const key = code==='F' ? 'f' : code;
    if (Object.hasOwn(fields,key)) invalid();
    const length = width===1 && key!=='f' ? max : width;
    const start = i;
    while (i-start<length && i<value.length && value[i]>='0' && value[i]<='9') i++;
    if (i-start<width && code!=='F') invalid();
    fields[key] = value.slice(start,i);
  }
  if (i!==value.length) invalid();
  const {d=0,h=0,m=0,s=0,f=''} = fields;
  return build(style===1,+d,+h,+m,+s,f);
}

function parseSpan(value,provider,spec,style=0) {
  if (typeof value!=='string' || value.length>1024 || (style!==0 && style!==1)) invalid();
  if (Array.isArray(spec)) {
    if (spec.length>32) invalid();
    for (let i=0;i<spec.length;i++) {
      const item = Object.getOwnPropertyDescriptor(spec,i)?.value;
      if (typeof item!=='string') invalid();
      try { return parseSpan(value,provider,item,style); }
      catch (error) { if (!(error instanceof Thrown)) throw error; }
    }
    invalid();
  }
  if (spec!==undefined && !['c','t','T','g','G'].includes(spec)) return custom(value,spec,style);
  const text = value.trim(), general = spec==='g' || spec==='G';
  const sep = separator(provider);
  const match = /^(-)?(?:(\d+)\.)?(\d+)(?::(\d+))?(?::(\d+))?(?::(\d+))?(?:([^\d:])(\d{0,7}))?$/.exec(text);
  if (!match) invalid();
  const [,sign,days,a,b,c,d,point,fraction=''] = match;
  const dotted = days!==undefined, four = d!==undefined;
  if (spec==='G' && (!four || !fraction)) invalid();
  if (dotted && (general || four || b===undefined)) invalid();
  if (four && spec && !general) invalid();
  if (point) {
    if (!c || (!fraction && (!spec || general))) invalid();
    if (general ? point!==sep : spec || dotted ? point!=='.' : four ? point!==sep : point!=='.' && point!==sep) invalid();
  }
  if (b===undefined) return build(sign,+a,0,0,0,'');
  if (four || (!dotted && c!==undefined && +a>23 && !point && (!spec || general)))
    return build(sign,+a,+b,+c,+(d??0),fraction);
  return build(sign,+(days??0),+a,+b,+(c??0),fraction);
}

export function formatTimeSpan(value,spec,provider) {
  const fields = {d:Math.abs(value.Days),h:Math.abs(value.Hours),m:Math.abs(value.Minutes),s:Math.abs(value.Seconds)};
  const fraction = pad(Math.abs(Number(BigInt(value.Ticks)%10000000n)),7);
  const {d,h,m,s} = fields;
  const sign = value.Ticks<0 ? '-' : '';
  const clock = ':'+pad(m)+':'+pad(s);
  if (spec==null || spec==='' || spec==='c' || spec==='t' || spec==='T')
    return sign+(d ? d+'.' : '')+pad(h)+clock+(fraction==='0000000' ? '' : '.'+fraction);
  if (spec==='G') return sign+d+':'+pad(h)+clock+separator(provider)+fraction;
  if (spec==='g') {
    const digits = fraction.replace(/0+$/,'');
    return sign+(d ? d+':' : '')+h+clock+(digits ? separator(provider)+digits : '');
  }
  let result = '';
  for (const {code,width,literal} of tokens(spec)) {
    if (literal!==undefined) result += literal;
    else if (code==='f' || code==='F') {
      const part = fraction.slice(0,width);
      result += code==='F' ? part.replace(/0+$/,'') : part;
    } else result += pad(fields[code],width);
  }
  return result;
}
