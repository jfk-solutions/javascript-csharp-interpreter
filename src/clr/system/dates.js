import { Thrown } from '../../runtime/errors.js';
import { isReference } from '../../runtime/references.js';
import { compact, fit64 } from '../../integer.js';
// Keep native Date values interoperable with host getters and setters.
// Date doesn't retain the original time zone, so mark UTC values separately.
const utc = new WeakSet();
const unspecified = new WeakSet();
const fractions = new WeakMap();
// A local Date normalizes nonexistent wall-clock times across a DST gap.
// DateTime accepts those fields, so preserve the original calendar separately.
const skippedWallTimes = new WeakMap();
const spans = new WeakSet();
export const isTimeSpan = value => spans.has(value);
const pad = (n, width = 2) => String(n).padStart(width, '0');
const months = 'January February March April May June July August September October November December'.split(' ');
const epochMs = 62135596800000;
const ticksPerMs = 10000n;
const maxDateTicks = 3155378975999999999n;
function ticksOf(value) {
  if (typeof value !== 'bigint' && !Number.isInteger(value)) throw new TypeError('Expected integer ticks');
  return BigInt(value);
}
const fraction = date => fractions.get(date) ?? 0;
function withFraction(date, ticks) {
  if (ticks) fractions.set(date, ticks);
  return date;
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
function asUtc(value) {
  utc.add(value);
  return value;
}

export const DateTimeKind = { Unspecified: 0, Utc: 1, Local: 2 };
export const DateTime = {
  get Now() { return new Date(); },
  get UtcNow() { return asUtc(new Date()); },
  get UnixEpoch() { return asUtc(new Date(0)); },
  get Today() { return dateParts(new Date()).Date; },
  get MinValue() { return newDate(0); },
  get MaxValue() { return newDate(maxDateTicks); },
  DaysInMonth(year, month) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || year < 1 || year > 9999 || month < 1 || month > 12)
      throw new RangeError('Invalid month or year');
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return [31, leap ? 29 : 28,31,30,31,30,31,31,30,31,30,31][month - 1];
  },
  SpecifyKind(date, kind) {
    const p = dateParts(date);
    return withFraction(newDate(p.Year,p.Month,p.Day,p.Hour,p.Minute,p.Second,p.Millisecond,kind), fraction(date));
  },
  Parse: (value, provider, styles) => parseDate(value, null, styles, provider),
  ParseExact: (value, spec, provider, styles) => parseDate(value, spec, styles, provider),
  TryParse(value, ...args) {
    return attempt(() => parseDate(value, null, args[1], args[0]), newDate(0), args.at(-1));
  },
  TryParseExact(value, spec, provider, styles, out) {
    return attempt(() => parseDate(value, spec, styles, provider), newDate(0), out);
  },
};

export function newDate(year = 1, month = 1, day = 1, hour = 0, minute = 0, second = 0, ms = 0, kind = 0) {
  // The one-argument overload takes 100 ns ticks since 0001-01-01.
  if (arguments.length === 1 || arguments.length === 2) {
    const ticks = ticksOf(year);
    if (ticks < 0n || ticks > maxDateTicks) throw new RangeError('Invalid DateTime ticks');
    // Both pieces are safe integers, even when the original tick count is not.
    const instant = new Date(Number(ticks / ticksPerMs) - epochMs);
    return withFraction(newDate(instant.getUTCFullYear(), instant.getUTCMonth() + 1, instant.getUTCDate(),
      instant.getUTCHours(), instant.getUTCMinutes(), instant.getUTCSeconds(), instant.getUTCMilliseconds(),
      arguments.length === 2 ? month : DateTimeKind.Unspecified), Number(ticks % ticksPerMs));
  }
  const values = [year, month, day, hour, minute, second, ms];
  if (!values.every(Number.isInteger) || year < 1 || year > 9999) throw new RangeError('Invalid DateTime');
  const date = new Date(0);
  if (kind === DateTimeKind.Utc) {
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(hour, minute, second, ms);
    asUtc(date);
  } else {
    date.setFullYear(year, month - 1, day);
    date.setHours(hour, minute, second, ms);
    if (kind === DateTimeKind.Unspecified) unspecified.add(date);
  }
  const p = dateParts(date);
  if ([p.Year,p.Month,p.Day,p.Hour,p.Minute,p.Second,p.Millisecond].some((v,i) => v !== values[i])) {
    if (kind === DateTimeKind.Utc) throw new RangeError('Invalid DateTime');
    // Validate the calendar in UTC to distinguish a gap from e.g. February 30.
    skippedWallTimes.set(date, newDate(...values, DateTimeKind.Utc));
  }
  return date;
}

const units = { Days: 86400000, Hours: 3600000, Minutes: 60000, Seconds: 1000, Milliseconds: 1 };
const divisors = { Hours:24n, Minutes:60n, Seconds:60n, Milliseconds:1000n };
function scaledTicks(value, scale) {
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

function fromTicks(value) {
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
  result.ToString = spec => formatTimeSpan(result, spec);
  return Object.freeze(result);
}
export const TimeSpan = {
  get Zero() { return duration(0); },
  get MinValue() { return fromTicks(-(1n << 63n)); },
  get MaxValue() { return fromTicks((1n << 63n) - 1n); },
  FromTicks: fromTicks,
  FromMicroseconds: n => fromTicks(scaleInterval(n, 10n)),
  Parse: value => parseSpan(value),
  TryParse(value, ...args) { return attempt(() => parseSpan(value), duration(0), args.at(-1)); },
};
for (const [label, scale] of Object.entries(units))
  TimeSpan['From' + label] = n => fromTicks(scaledTicks(n, scale));

function dateParts(date) {
  const isUtc = utc.has(date);
  const original = skippedWallTimes.get(date);
  const get = name => Date.prototype[(isUtc || original ? 'getUTC' : 'get') + name].call(original ?? date);
  return {
    Year: get('FullYear'), Month: get('Month') + 1, Day: get('Date'), DayOfWeek: get('Day'),
    Hour: get('Hours'), Minute: get('Minutes'), Second: get('Seconds'), Millisecond: get('Milliseconds'),
    Kind: isUtc ? DateTimeKind.Utc : unspecified.has(date) ? DateTimeKind.Unspecified : DateTimeKind.Local,
    get Date() { return newDate(this.Year, this.Month, this.Day, 0, 0, 0, 0, this.Kind); },
  };
}

export function dateMember(date, key) {
  if (key === 'Ticks') return compact(dateTicks(date));
  if (key === 'ToUniversalTime') return () => withFraction(asUtc(new Date(Date.prototype.getTime.call(date))), fraction(date));
  if (key === 'ToLocalTime') return () => withFraction(new Date(unspecified.has(date) ? wallMs(date) : Date.prototype.getTime.call(date)), fraction(date));
  if (key === 'AddTicks') return ticks => shift(date, ticks);
  if (key === 'AddMonths') return count => {
    if (!Number.isInteger(count)) throw new TypeError('Expected month count');
    const p = dateParts(date);
    const offset = p.Month - 1 + count;
    const year = p.Year + Math.floor(offset / 12);
    const month = (offset % 12 + 12) % 12 + 1;
    const day = Math.min(p.Day, DateTime.DaysInMonth(year, month));
    return withFraction(newDate(year, month, day, p.Hour, p.Minute, p.Second, p.Millisecond, p.Kind), fraction(date));
  };
  if (key.startsWith('Add') && Object.hasOwn(units, key.slice(3))) {
    const scale = units[key.slice(3)];
    return n => {
      if (typeof n !== 'number') throw new TypeError('Expected numeric date offset');
      // AddDays(-1) and AddHours(-24) act on wall-clock fields in .NET,
      // including when the local UTC offset changed within that day.
      return shift(date, scaledTicks(n, scale));
    };
  }
  const parts = dateParts(date);
  if (Object.hasOwn(parts, key)) return parts[key];
}

function monthNames(provider) {
  if (!provider || !Object.hasOwn(provider,'Name') || !provider.Name) return months;
  const locale = provider.Name;
  if (typeof locale !== 'string' || locale.length > 64) invalid();
  const formatter = new Intl.DateTimeFormat(locale, {month:'long', calendar:'gregory', timeZone:'UTC'});
  return months.map((_, i) => formatter.format(Date.UTC(2024, i, 1)));
}

export function formatDate(date, spec, provider) {
  if (typeof spec !== 'string') spec = '';
  if (spec.length > 1024) throw new RangeError('Format string limit');
  const p = dateParts(date);
  if (spec === 'o' || spec === 'O') spec = 'yyyy-MM-ddTHH:mm:ss.fffffffK';
  const offset = -Date.prototype.getTimezoneOffset.call(date);
  const zone = utc.has(date) ? 'Z' : unspecified.has(date) ? '' :
    (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + ':' + pad(Math.abs(offset) % 60);
  const decimal = pad(p.Millisecond * 10000 + fraction(date), 7);
  const tokens = {
    yyyy: pad(p.Year, 4), yy: pad(p.Year % 100), MM: pad(p.Month), M: p.Month, dd: pad(p.Day), d: p.Day,
    HH: pad(p.Hour), H: p.Hour, hh: pad(p.Hour % 12 || 12), h: p.Hour % 12 || 12,
    mm: pad(p.Minute), m: p.Minute, ss: pad(p.Second), s: p.Second, fff: pad(p.Millisecond, 3),
    tt: p.Hour >= 12 ? 'PM' : 'AM', K: zone, MMMM: monthNames(provider)[p.Month - 1],
  };
  return (spec || 'MM/dd/yyyy HH:mm:ss').replace(/'[^']*'|yyyy|yy|MMMM|MM?|dd?|HH?|hh?|mm?|ss?|f{1,7}|tt|K/g, t =>
    t.startsWith("'") ? t.slice(1,-1) : t.startsWith('f') ? decimal.slice(0,t.length) : tokens[t]);
}

function wallMs(date) {
  if (utc.has(date)) return Date.prototype.getTime.call(date);
  if (skippedWallTimes.has(date)) return skippedWallTimes.get(date).getTime();
  return DateTime.SpecifyKind(date, DateTimeKind.Utc).getTime();
}

function dateTicks(date) {
  return BigInt(wallMs(date) + epochMs) * ticksPerMs + BigInt(fraction(date));
}

function shift(date, ticks) {
  return newDate(dateTicks(date) + ticksOf(ticks), dateParts(date).Kind);
}

export function temporalBinary(op, a, b) {
  let delta;
  if (a instanceof Date && b instanceof Date) {
    delta = dateTicks(a) - dateTicks(b);
    if (op === '-') return fromTicks(delta);
  } else if (isTimeSpan(a) && isTimeSpan(b)) {
    delta = BigInt(a.Ticks) - BigInt(b.Ticks);
    if (op === '+') return fromTicks(BigInt(a.Ticks) + BigInt(b.Ticks));
    if (op === '-') return fromTicks(delta);
    if (op === '/') return Number(a.Ticks) / Number(b.Ticks);
  } else if (a instanceof Date && isTimeSpan(b) && (op === '+' || op === '-')) {
    return shift(a, op === '+' ? b.Ticks : -b.Ticks);
  } else return;
  switch (op) {
    case '==': return delta === 0n;
    case '!=': return delta !== 0n;
    case '<': return delta < 0;
    case '<=': return delta <= 0;
    case '>': return delta > 0;
    case '>=': return delta >= 0;
  }
}

function parseSpan(value) {
  if (typeof value !== 'string') invalid();
  const s = value.trim();
  if (/^-?\d+$/.test(s)) return TimeSpan.FromDays(parseDays(s));
  const match = /^(-)?(?:(\d+)(?:\.|:(?=\d\d?:\d\d?:)))?(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d{1,7}))?)?$/.exec(s);
  if (!match) invalid();
  const [,sign,days='0',hours,minutes,seconds='0',decimal=''] = match;
  if (+hours > 23 || +minutes > 59 || +seconds > 59) invalid();
  const total = ((parseDays(days) * 24n + BigInt(hours)) * 60n + BigInt(minutes)) * 60n + BigInt(seconds);
  return fromTicks((sign ? -1n : 1n) * (total * 10000000n + BigInt(decimal.padEnd(7,'0'))));
}

function parseDays(text) {
  // Avoid allocating an unbounded BigInt while still accepting leading zeros.
  const days = text.replace(/^(-?)0+/, '$1');
  if (days.length > 9) throw new Thrown({Name:'OverflowException', Message:'Invalid TimeSpan'});
  return days === '-' ? 0n : BigInt(days);
}

export function formatTimeSpan(value, spec) {
  const d = Math.abs(value.Days), h = Math.abs(value.Hours), m = Math.abs(value.Minutes), s = Math.abs(value.Seconds);
  const fraction = pad(Math.abs(Number(BigInt(value.Ticks) % 10000000n)), 7);
  const fields = { d, dd:pad(d), h, hh:pad(h), m, mm:pad(m), s, ss:pad(s) };
  if (!spec || spec === 'c')
    return (value.Ticks < 0 ? '-' : '') + (d ? d + '.' : '') + pad(h) + ':' + pad(m) + ':' + pad(s) +
      (fraction === '0000000' ? '' : '.' + fraction);
  if (typeof spec !== 'string' || spec.length > 1024) invalid();
  return spec.replace(/\\.|dd?|hh?|mm?|ss?|f{1,7}/g, t =>
    t.startsWith('\\') ? t.slice(1) : t.startsWith('f') ? fraction.slice(0, t.length) : fields[t]);
}

function parseDate(value, spec, styles = 0, provider) {
  if (typeof value !== 'string' || value.length > 256) invalid();
  if (spec != null && typeof spec !== 'string') invalid();
  let s = spec ? value : value.trim();
  if (spec === 'MMMM yyyy') {
    const month = monthNames(provider).findIndex(name => name.toUpperCase() === s.slice(0, -5).toUpperCase()) + 1;
    if (!month || !/ \d{4}$/.test(s)) invalid();
    return newDate(Number(s.slice(-4)), month, 1);
  }
  if (spec === 'dd-MM-yyyy HH:mm:ss.fff')
    s = s.replace(/^(\d\d)-(\d\d)-(\d{4}) /, '$3-$2-$1 ');
  else if (spec === 'yyyyMMdd') s = s.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3');
  else if (!spec) s = s.replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/, '$3-$1-$2');
  const match = /^(\d{4})-(\d\d?)-(\d\d?)(?:[ T](\d\d?):(\d\d)(?::(\d\d)(?:\.(\d{1,7}))?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(s);
  if (!match) invalid();
  const [,y,m,d,h='0',min='0',sec='0',digits='',zone] = match;
  const ticks = Number(digits.padEnd(7, '0'));
  let date;
  try {
    date = newDate(+y,+m,+d,+h,+min,+sec,Math.floor(ticks / 10000),zone ? DateTimeKind.Utc : DateTimeKind.Unspecified);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    invalid();
  }
  if (zone && zone !== 'Z') {
    const minutes = Number(zone.slice(4)), offset = Number(zone.slice(1,3)) * 60 + minutes;
    if (offset > 14 * 60 || minutes > 59) invalid();
    date = new Date(date.getTime() - (zone[0] === '-' ? -1 : 1) * offset * 60000);
  } else if (zone && !(styles & 128)) date = new Date(date.getTime());
  withFraction(date, ticks % 10000);
  if (spec && formatDate(date, spec) !== value) invalid();
  return date;
}

function offsetDate(ms, local = false) {
  if (typeof ms === 'bigint') ms = Number(ms);
  if (!Number.isInteger(ms) || ms < -epochMs || ms > 253402300799999)
    throw new Thrown({ Name: 'ArgumentOutOfRangeException', Message:'Invalid Unix time' });
  return Object.freeze({
    get UtcDateTime() { return asUtc(new Date(ms)); },
    get LocalDateTime() { return new Date(ms); },
    get DateTime() { return DateTime.SpecifyKind(local ? this.LocalDateTime : this.UtcDateTime, DateTimeKind.Unspecified); },
    ToUnixTimeMilliseconds: () => ms,
    ToUnixTimeSeconds: () => Math.floor(ms / 1000),
  });
}

export const DateTimeOffset = {
  get UtcNow() { return offsetDate(Date.now()); },
  get Now() { return offsetDate(Date.now(), true); },
  FromUnixTimeMilliseconds: ms => offsetDate(ms),
  FromUnixTimeSeconds: seconds => offsetDate(ticksOf(seconds) * 1000n),
};

export const TimeZoneInfo = {
  Local: Object.freeze({Id: Intl.DateTimeFormat().resolvedOptions().timeZone}),
  ConvertTimeFromUtc(date, target) {
    if (target !== TimeZoneInfo.Local) throw new TypeError('Expected local time zone');
    return withFraction(new Date(wallMs(date)), fraction(date));
  },
};
