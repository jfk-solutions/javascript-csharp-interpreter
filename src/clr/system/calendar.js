import { Thrown } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';
import { DateTime, TimeSpan, dateMember, newDate, isTimeSpan } from './dates.js';

// Calendar dates and times of day use Gregorian calendar fields and 100 ns
// ticks. UTC setters avoid DST shifts when computing the day number.
const dates = new WeakSet(), times = new WeakSet();
export const isDateOnly = value => dates.has(value);
export const isTimeOnly = value => times.has(value);
const dayTicks = 864000000000n;
const dayMs = 86400000;
const epochDays = 719162;
const weekdays = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday'.split(' ');
const months = 'January February March April May June July August September October November December'.split(' ');
const pad = (n, width = 2) => String(n).padStart(width,'0');

function fail(Name = 'FormatException') {
  throw new Thrown({Name, Message:'Invalid date or time value'});
}
function integer(n, min, max) {
  if (!Number.isSafeInteger(n) || n < min || n > max) fail('ArgumentOutOfRangeException');
  return n;
}
function dayNumber(year, month, day) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getTime() / dayMs + epochDays;
}
function fromDayNumber(n) {
  const date = new Date((integer(n,0,3652058) - epochDays) * dayMs);
  return newDateOnly(date.getUTCFullYear(),date.getUTCMonth()+1,date.getUTCDate());
}

export function newDateOnly(year = 1, month = 1, day = 1) {
  integer(year,1,9999);
  integer(month,1,12);
  integer(day,1,DateTime.DaysInMonth(year,month));
  const n = dayNumber(year,month,day);
  function addMonths(count) {
    const index = (year - 1) * 12 + month - 1 + integer(count,-120000,120000);
    const y = integer(1 + Math.floor(index / 12),1,9999);
    const m = 1 + index % 12;
    return newDateOnly(y,m,Math.min(day,DateTime.DaysInMonth(y,m)));
  }
  const value = {
    Year:year, Month:month, Day:day, DayNumber:n, DayOfWeek:(n + 1) % 7,
    DayOfYear:n - dayNumber(year,1,1) + 1,
    AddDays: count => fromDayNumber(n + integer(count,-3652058,3652058)),
    AddMonths:addMonths,
    AddYears: count => addMonths(integer(count,-10000,10000) * 12),
    ToDateTime(time,kind = 0) {
      if (!isTimeOnly(time)) fail('ArgumentException');
      return newDate(BigInt(n) * dayTicks + BigInt(time.Ticks),integer(kind,0,2));
    },
    ToShortDateString: () => formatCalendar(value,'d'),
    ToLongDateString: () => formatCalendar(value,'D'),
  };
  dates.add(value);
  return complete(value,n);
}

function outArgument(out) {
  if (!isReference(out) || out.modifier !== 'out') throw new TypeError('Expected an out argument');
  return out;
}
export function newTimeOnly(h = 0,m = 0,s = 0,ms = 0,us = 0) {
  if (arguments.length <= 1) return fromTicks(h);
  const seconds = (integer(h,0,23) * 60 + integer(m,0,59)) * 60 + integer(s,0,59);
  return fromTicks(seconds * 10000000 + integer(ms,0,999) * 10000 + integer(us,0,999) * 10);
}
function fromTicks(raw) {
  const ticks = integer(typeof raw === 'bigint' ? Number(raw) : raw,0,Number(dayTicks)-1);
  function add(span, out) {
    if (!isTimeSpan(span)) fail('ArgumentException');
    const sum = BigInt(ticks) + BigInt(span.Ticks);
    const remainder = (sum % dayTicks + dayTicks) % dayTicks;
    if (out !== undefined) outArgument(out).set(Number((sum - remainder) / dayTicks));
    return fromTicks(remainder);
  }
  const value = {
    Ticks:ticks, Hour:Math.floor(ticks / 36000000000), Minute:Math.floor(ticks / 600000000) % 60,
    Second:Math.floor(ticks / 10000000) % 60, Millisecond:Math.floor(ticks / 10000) % 1000,
    Microsecond:Math.floor(ticks / 10) % 1000, Nanosecond:ticks % 10 * 100,
    ToTimeSpan: () => TimeSpan.FromTicks(ticks),
    Add:add, AddHours:(n,out) => add(TimeSpan.FromHours(n),out), AddMinutes:(n,out) => add(TimeSpan.FromMinutes(n),out),
    IsBetween(start,end) {
      if (!isTimeOnly(start) || !isTimeOnly(end)) fail('ArgumentException');
      return start.Ticks <= end.Ticks ? ticks >= start.Ticks && ticks < end.Ticks :
        ticks >= start.Ticks || ticks < end.Ticks;
    },
    ToShortTimeString: () => formatCalendar(value,'t'),
    ToLongTimeString: () => formatCalendar(value,'T'),
  };
  times.add(value);
  return complete(value,ticks);
}
function complete(value,n) {
  value.ToString = spec => formatCalendar(value,spec);
  value.Equals = other => calendarBinary('==',value,other) === true;
  value.GetHashCode = () => n ^ Math.floor(n / 4294967296);
  value.CompareTo = other => {
    if (other == null) return 1;
    const delta = difference(value,other);
    if (delta === undefined) fail('ArgumentException');
    return Math.sign(delta);
  };
  return Object.freeze(value);
}
function difference(a,b) {
  if (isDateOnly(a) && isDateOnly(b)) return a.DayNumber - b.DayNumber;
  if (isTimeOnly(a) && isTimeOnly(b)) return a.Ticks - b.Ticks;
}
export function calendarBinary(op,a,b) {
  const delta = difference(a,b);
  if (delta === undefined) return;
  switch (op) {
    case '==': return delta === 0;
    case '!=': return delta !== 0;
    case '>': return delta > 0;
    case '<': return delta < 0;
    case '>=': return delta >= 0;
    case '<=': return delta <= 0;
    case '-': if (isTimeOnly(a)) return TimeSpan.FromTicks(delta < 0 ? delta + Number(dayTicks) : delta);
  }
}

export function formatCalendar(value,spec) {
  const date = isDateOnly(value);
  if (!date && !isTimeOnly(value)) return;
  if (typeof spec !== 'string' || !spec) spec = date ? 'd' : 't';
  if (spec.length > 256) fail();
  if (spec.length === 1) {
    const standard = date ?
      {d:'MM/dd/yyyy',D:'dddd, dd MMMM yyyy',O:'yyyy-MM-dd',o:'yyyy-MM-dd',R:'ddd, dd MMM yyyy',r:'ddd, dd MMM yyyy'} :
      {t:'HH:mm',T:'HH:mm:ss',O:'HH:mm:ss.fffffff',o:'HH:mm:ss.fffffff',R:'HH:mm:ss',r:'HH:mm:ss'};
    if (!Object.hasOwn(standard,spec)) fail();
    spec = standard[spec];
  }
  const t = value;
  const fields = date ? {
    yyyy:pad(t.Year,4), yy:pad(t.Year % 100), MM:pad(t.Month), M:t.Month, dd:pad(t.Day), d:t.Day,
    MMM:months[t.Month-1].slice(0,3), MMMM:months[t.Month-1],
    ddd:weekdays[t.DayOfWeek].slice(0,3), dddd:weekdays[t.DayOfWeek],
  } : {
    HH:pad(t.Hour), H:t.Hour, hh:pad(t.Hour % 12 || 12), h:t.Hour % 12 || 12,
    mm:pad(t.Minute), m:t.Minute, ss:pad(t.Second), s:t.Second, tt:t.Hour < 12 ? 'AM' : 'PM',
  };
  return spec.replace(/'[^']*'|"[^"]*"|\\.|yyyy|yy|M{1,4}|d{1,4}|HH?|hh?|mm?|ss?|f{1,7}|tt/g, token => {
    if (token[0] === "'" || token[0] === '"') return token.slice(1,-1);
    if (token[0] === '\\') return token.slice(1);
    if (!date && token[0] === 'f') return pad(t.Ticks % 10000000,7).slice(0,token.length);
    if (!Object.hasOwn(fields,token)) fail();
    return fields[token];
  });
}

function readDate(s,spec) {
  let parts = /^(\d{4})-(\d\d?)-(\d\d?)$/.exec(s);
  if (!parts && spec === 'yyyyMMdd') parts = /^(\d{4})(\d\d)(\d\d)$/.exec(s);
  if (parts) return newDateOnly(+parts[1],+parts[2],+parts[3]);
  parts = /^(\d\d?)([./-])(\d\d?)\2(\d{4})$/.exec(s);
  if (!parts) fail();
  return spec?.startsWith('d') && spec !== 'd' ? newDateOnly(+parts[4],+parts[3],+parts[1]) :
    newDateOnly(+parts[4],+parts[1],+parts[3]);
}
function readTime(s) {
  const parts = /^(\d\d?):(\d\d)(?::(\d\d)(?:\.(\d{1,7}))?)?(?: (AM|PM))?$/i.exec(s);
  if (!parts) fail();
  const [,hour,minute,second='0',fraction='',period] = parts;
  const h = period ? integer(+hour,1,12) % 12 + (period.toUpperCase() === 'PM' ? 12 : 0) : +hour;
  return fromTicks(newTimeOnly(h,+minute,+second).Ticks + Number(fraction.padEnd(7,'0')));
}
function parsers(read,minimum) {
  function parse(input,spec) {
    if (typeof input !== 'string' || input.length > 256) fail();
    if (spec !== undefined && (typeof spec !== 'string' || !spec || spec.length > 256)) fail();
    let value;
    try { value = read(spec ? input : input.trim(),spec); }
    catch (error) {
      if (!(error instanceof Thrown)) throw error;
      fail();
    }
    if (spec && formatCalendar(value,spec) !== input) fail();
    return value;
  }
  function tryParse(input,spec,out) {
    outArgument(out);
    let value;
    try { value = parse(input,spec); }
    catch (error) {
      if (!(error instanceof Thrown)) throw error;
      out.set(minimum);
      return false;
    }
    out.set(value);
    return true;
  }
  return { MinValue:minimum, Parse:input => parse(input), ParseExact:parse,
    TryParse:(input,...args) => tryParse(input,undefined,args.at(-1)),
    TryParseExact:(input,spec,...args) => tryParse(input,spec,args.at(-1)) };
}
function dateTicks(date) {
  if (!(date instanceof Date)) fail('ArgumentException');
  return BigInt(dateMember(date,'Ticks'));
}
export const DateOnly = {
  ...parsers(readDate,newDateOnly()), MaxValue:fromDayNumber(3652058), FromDayNumber:fromDayNumber,
  FromDateTime:date => fromDayNumber(Number(dateTicks(date) / dayTicks)),
};
export const TimeOnly = {
  ...parsers(readTime,newTimeOnly()), MaxValue:fromTicks(dayTicks-1n),
  FromDateTime:date => fromTicks(dateTicks(date) % dayTicks),
  FromTimeSpan(span) {
    if (!isTimeSpan(span)) fail('ArgumentException');
    return fromTicks(span.Ticks);
  },
};
