// Keep native Date values interoperable with host getters and setters.
// Date doesn't retain the original time zone, so mark UTC values separately.
const utc = new WeakSet();
const unspecified = new WeakSet();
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
};

export function newDate(year = 1, month = 1, day = 1, hour = 0, minute = 0, second = 0, ms = 0, kind = 0) {
  // The one-argument overload takes 100 ns ticks since 0001-01-01.
  if (arguments.length === 1 || arguments.length === 2) {
    if (!Number.isInteger(year) || year < 0) throw new RangeError('Invalid DateTime ticks');
    const instant = new Date(Math.trunc(year / 10000) - 62135596800000);
    return newDate(instant.getUTCFullYear(), instant.getUTCMonth() + 1, instant.getUTCDate(),
      instant.getUTCHours(), instant.getUTCMinutes(), instant.getUTCSeconds(), instant.getUTCMilliseconds(),
      arguments.length === 2 ? month : DateTimeKind.Unspecified);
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
  if ([p.Year,p.Month,p.Day,p.Hour,p.Minute,p.Second,p.Millisecond].some((v,i) => v !== values[i]))
    throw new RangeError('Invalid DateTime');
  return date;
}

const units = { Days: 86400000, Hours: 3600000, Minutes: 60000, Seconds: 1000, Milliseconds: 1 };
export function duration(ms) {
  if (!Number.isFinite(ms)) throw new RangeError('Invalid TimeSpan');
  const result = { Ticks: Math.trunc(ms * 10000) };
  for (const [label, scale] of Object.entries(units)) {
    const total = ms / scale;
    result['Total' + label] = total;
    result[label] = Math.trunc(total) % ({Days: Infinity, Hours: 24, Milliseconds: 1000}[label] ?? 60) || 0;
  }
  return Object.freeze(result);
}
export const TimeSpan = { get Zero() { return duration(0); } };
for (const [label, scale] of Object.entries(units))
  TimeSpan['From' + label] = n => duration(n * scale);

function dateParts(date) {
  const isUtc = utc.has(date);
  const get = name => Date.prototype[(isUtc ? 'getUTC' : 'get') + name].call(date);
  return {
    Year: get('FullYear'), Month: get('Month') + 1, Day: get('Date'), DayOfWeek: get('Day'),
    Hour: get('Hours'), Minute: get('Minutes'), Second: get('Seconds'), Millisecond: get('Milliseconds'),
    Kind: isUtc ? DateTimeKind.Utc : unspecified.has(date) ? DateTimeKind.Unspecified : DateTimeKind.Local,
    get Date() { return newDate(this.Year, this.Month, this.Day, 0, 0, 0, 0, this.Kind); },
  };
}

export function dateMember(date, key) {
  if (key.startsWith('Add') && Object.hasOwn(units, key.slice(3))) {
    const scale = units[key.slice(3)];
    return n => {
      if (typeof n !== 'number') throw new TypeError('Expected numeric date offset');
      const result = new Date(Date.prototype.getTime.call(date) + n * scale);
      if (!Number.isFinite(result.getTime())) throw new RangeError('Invalid DateTime');
      if (unspecified.has(date)) unspecified.add(result);
      return utc.has(date) ? asUtc(result) : result;
    };
  }
  const parts = dateParts(date);
  if (Object.hasOwn(parts, key)) return parts[key];
}

export function formatDate(date, spec) {
  const p = dateParts(date);
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  const tokens = {
    yyyy: pad(p.Year, 4), yy: pad(p.Year % 100), MM: pad(p.Month), M: p.Month, dd: pad(p.Day), d: p.Day,
    HH: pad(p.Hour), H: p.Hour, hh: pad(p.Hour % 12 || 12), h: p.Hour % 12 || 12,
    mm: pad(p.Minute), m: p.Minute, ss: pad(p.Second), s: p.Second, fff: pad(p.Millisecond, 3),
    tt: p.Hour >= 12 ? 'PM' : 'AM',
  };
  return (spec || 'MM/dd/yyyy HH:mm:ss').replace(/yyyy|yy|MM?|dd?|HH?|hh?|mm?|ss?|fff|tt/g, t => tokens[t]);
}
