import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('DateTime standard patterns round-trip German and invariant calendar dates',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Probe {
      string Format(string cultureName, string pattern) {
        var culture = new CultureInfo(cultureName);
        var stamp = new DateTime(2024,2,29,17,5,4,120);
        string text = stamp.ToString(pattern,culture);
        var again = DateTime.ParseExact(text,pattern,culture.DateTimeFormat);
        return text + "/" + again.ToString("s");
      }
      bool Parse(string text) => DateTime.Parse(text,new CultureInfo("de-DE")).DayOfYear == 60;
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Format','de-DE','d'),'29.02.2024/2024-02-29T00:00:00');
  assert.equal(instance.invoke('Format','de-DE','D'),'Donnerstag, 29. Februar 2024/2024-02-29T00:00:00');
  assert.equal(instance.invoke('Format','','ddd, dd MMM yyyy HH:mm:ss.FFF'),'Thu, 29 Feb 2024 17:05:04.12/2024-02-29T17:05:04');
  assert.equal(instance.invoke('Format','en-US','G'),'2/29/2024 5:05:04 PM/2024-02-29T17:05:04');
  assert.equal(instance.invoke('Parse','29.02.2024'),true);
});

test('DateTime.Parse reads year-first message timestamps and culture-specific clock text',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Probe {
      string Parse(string text, string culture) =>
        DateTime.Parse(text,new CultureInfo(culture)).ToString("s");
      bool RoundTrip(long ticks) {
        var stamp = new DateTime(ticks);
        var message = stamp.ToString("yyyy/MM/dd HH:mm:ss", CultureInfo.InvariantCulture);
        return DateTime.TryParse(message,out var parsed) && stamp == parsed;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('RoundTrip',0),true);
  assert.equal(instance.invoke('RoundTrip',621355968000000000n),true);
  assert.equal(instance.invoke('Parse','2024/2/29 2:05 PM',''),'2024-02-29T14:05:00');
  assert.equal(instance.invoke('Parse','2024/02/29 12:05 AM','en-US'),'2024-02-29T00:05:00');
  assert.equal(instance.invoke('Parse','2/29/2024 2:05 PM','en-US'),'2024-02-29T14:05:00');
  assert.equal(instance.invoke('Parse','29.02.2024 14:05','de-DE'),'2024-02-29T14:05:00');
});

test('DateTime.TryParse rounds ISO fractions to ticks and preserves explicit offsets',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Probe {
      string Parse(string text) {
        if (!DateTime.TryParse(text,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out var stamp))
          return stamp == DateTime.MinValue ? "bad" : "not reset";
        return stamp.ToUniversalTime().ToString("O");
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  for (const [input,expected] of [
    ['2024-02-29T11:00:00.12345675Z','2024-02-29T11:00:00.1234568Z'],
    ['2024-02-29T11:00:00.12345685Z','2024-02-29T11:00:00.1234568Z'],
    ['2024-02-29T11:00:00.1234567497Z','2024-02-29T11:00:00.1234567Z'],
    ['2024-02-29T23:59:59.99999996Z','2024-03-01T00:00:00.0000000Z'],
    ['2024-02-29T11:00:00.12345675+0130','2024-02-29T09:30:00.1234568Z'],
    ['2024-01-02t03:04:05,123z','2024-01-02T03:04:05.1230000Z'],
    ['9999-12-31T23:59:59.99999999Z','bad'],
    ['2024-02-29T11:00:00+1460','bad'],
    ['2024/02/30 02:05:06','bad']
  ]) assert.equal(instance.invoke('Parse',input),expected,input);
});

test('DateTime exact parsing respects literal separators, alternatives, weekday and leap years',t=>{
  const app = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Parse(string text) {
        string[] patterns = { "dd.MM.yyyy", "dddd, dd MMMM yyyy 'at' HH:mm:ss.FFFFFFF" };
        if (!DateTime.TryParseExact(text,patterns,null,0,out var stamp)) return "bad";
        return stamp.AddYears(1).ToString("yyyy-MM-dd HH:mm:ss.FFFFFFF");
      }
      string Parts() {
        var stamp = DateTime.ParseExact("2024-02-29T00:00:00.1234567Z","O",null,128);
        return $"{DateTime.IsLeapYear(stamp.Year)} {stamp.TimeOfDay.Ticks} {stamp.Microsecond} {stamp.Nanosecond} {stamp.DayOfYear}";
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Parse','29.02.2024'),'2025-02-28 00:00:00');
  assert.equal(app.invoke('Parse','Thursday, 29 February 2024 at 23:01:02.03'),'2025-02-28 23:01:02.03');
  assert.equal(app.invoke('Parse','Thursday, 29 February 2024 at 23:01:02'),'2025-02-28 23:01:02');
  for (const bad of ['29.02.2023','29.2.2024','2024-02-29','Friday, 29 February 2024 at 23:01:02'])
    assert.equal(app.invoke('Parse',bad),'bad');
  assert.equal(app.invoke('Parts'),'True 1234567 456 700 60');
});

test('DateTime input validation never invokes host format, style or locale accessors',t=>{
  let touched = false;
  const options = {globals:{
    Formats:Object.defineProperty([],0,{get(){ touched=true; return 'yyyy-MM-dd'; }}),
    Provider:{get Name(){ touched=true; return 'de-DE'; }},
    Style:{valueOf(){ touched=true; return 128; }}
  }};
  const app = new CSharpInterpreter(options).create(`
    using System;
    class Probe {
      bool Validate() {
        return !DateTime.TryParseExact("2024-01-01",Formats,null,0,out var a)
          && !DateTime.TryParse("2024-01-01T00:00:00Z",null,Style,out var b)
          && DateTime.UnixEpoch.ToString("MMMM",Provider) == "January";
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Validate'),true);
  assert.equal(touched,false);
});

test('DateOnly clips month ends, compares by day and preserves Gregorian boundaries', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Run() {
        var date = new DateOnly(2024, 1, 31).AddMonths(1);
        if (date != DateOnly.FromDayNumber(date.DayNumber) || date <= date.AddDays(-1)) return "comparison";
        if (!date.Equals(DateOnly.ParseExact("29.02.2024", "dd.MM.yyyy", null))) return "parse";
        return $"{date:O} {date.DayOfYear} {date.AddYears(1):yyyyMMdd} {date:dddd}";
      }
      bool Bounds() {
        if (DateOnly.MinValue != default(DateOnly) || DateOnly.MaxValue.DayNumber != 3652058) return false;
        try { DateOnly.MaxValue.AddDays(1); } catch (ArgumentOutOfRangeException) { return true; }
        return false;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'), '2024-02-29 60 20250228 Thursday');
  assert.equal(instance.invoke('Bounds'), true);
});

test('TimeOnly wraps across midnight in either direction and preserves 100 ns ticks', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Run() {
        var start = TimeOnly.Parse("23:45:00.1234567");
        var end = start.AddMinutes(30, out var days);
        var before = end.AddHours(-25, out int back);
        if (!TimeOnly.MinValue.IsBetween(start,end) || end.IsBetween(start,end)) return "interval";
        if (end >= start || (end - start).TotalMinutes != 30) return "comparison";
        if (TimeOnly.FromTimeSpan(start.ToTimeSpan()) != start) return "span";
        return $"{end:O} {days} {before:HH:mm} {back} {end.Nanosecond}";
      }
      string Combine() {
        var stamp = DateOnly.MaxValue.ToDateTime(TimeOnly.MaxValue, DateTimeKind.Utc);
        if (TimeOnly.FromDateTime(stamp) != TimeOnly.MaxValue || DateOnly.FromDateTime(stamp) != DateOnly.MaxValue)
          return "roundtrip";
        return stamp.ToString("O");
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Run'), '00:15:00.1234567 1 23:15 -2 700');
  assert.equal(instance.invoke('Combine'), '9999-12-31T23:59:59.9999999Z');
});

test('DateOnly and TimeOnly TryParse variants reset outputs and reject malformed input', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      bool Run(string input) {
        if (DateOnly.TryParse("2023-02-29", out var date) || date != default(DateOnly)) return false;
        if (TimeOnly.TryParseExact(input, "HH:mm", null, 0, out var time) || time != default(TimeOnly)) return false;
        object boxed = TimeOnly.ParseExact("07:38 PM", "hh:mm tt", null);
        return boxed is TimeOnly t && t == new TimeOnly(19,38) && !(boxed is DateOnly);
      }
    }`, 'Probe');
  for (const text of ['24:00', '2:00', '00:60', '9'.repeat(1000)]) assert.equal(instance.invoke('Run',text),true);
});

test('TimeSpan constructors, component factories and general formats agree with .NET',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Probe {
      string Print(long ticks) {
        var value = new TimeSpan(ticks);
        var de = CultureInfo.GetCultureInfo("de-DE");
        return value.ToString("g") + "|" + value.ToString("G",de) + "|" + value.ToString("T");
      }
      bool Check() {
        var span = new TimeSpan(0,1,2,3,400,5);
        return span.Ticks == 37234000050L && span.Equals(TimeSpan.FromHours(1,2,3,400,5))
          && TimeSpan.Equals(new TimeSpan(),TimeSpan.Zero)
          && new TimeSpan(1,2,3).Ticks == 3723L*TimeSpan.TicksPerSecond
          && new TimeSpan(1,2,3,4) == TimeSpan.FromDays(1,2,3,4)
          && new TimeSpan(1,2,3,4,5).Milliseconds == 5;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Check'),true);
  assert.equal(instance.invoke('Print',0),'0:00:00|0:00:00:00,0000000|00:00:00');
  assert.equal(instance.invoke('Print',37234000050),'1:02:03.400005|0:01:02:03,4000050|01:02:03.4000050');
  assert.equal(instance.invoke('Print',-1),'-0:00:00.0000001|-0:00:00:00,0000001|-00:00:00.0000001');
  assert.equal(instance.invoke('Print',9223372036854775807n),
    '10675199:2:48:05.4775807|10675199:02:48:05,4775807|10675199.02:48:05.4775807');
});

test('TimeSpan exact parsing supports alternatives, escaped separators and provider decimals',async t=>{
  const app = await new CSharpInterpreter().createAsync(String.raw`
    using System;
    using System.Globalization;
    class Probe {
      string Read(string input) {
        var de = CultureInfo.GetCultureInfo("de-DE");
        string[] patterns = { "G", @"hh\:mm\:ss\.FFFFFFF" };
        if (!TimeSpan.TryParseExact(input,patterns,de,out var value))
          return value == TimeSpan.Zero ? "bad" : "not reset";
        return value.ToString(@"d\.hh\:mm\:ss\.FFFFFFF");
      }
      string General(string input) => TimeSpan.Parse(input,new CultureInfo("de-DE")).ToString();
      long Exact() => TimeSpan.ParseExact("02-03", "hh'-'mm",null).Ticks;
      long Negative() => TimeSpan.ParseExact("02-03", "hh'-'mm",null,TimeSpanStyles.AssumeNegative).Ticks;
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Read','1:2:3:4,5'),'1.02:03:04.5');
  assert.equal(app.invoke('Read','03:04:05.0123'),'0.03:04:05.0123');
  assert.equal(app.invoke('Read','03:04:05.'),'0.03:04:05.');
  for (const bad of ['24:00','1:2:3:4','03:04:05,123','25:01:02.03','ab']) assert.equal(app.invoke('Read',bad),'bad');
  assert.equal(app.invoke('General','03:04:05,123'),'03:04:05.1230000');
  assert.equal(app.invoke('General','24:00:00'),'24.00:00:00');
  assert.equal(app.invoke('Exact'),73800000000);
  assert.equal(app.invoke('Negative'),-73800000000);
});

test('TimeSpan arithmetic uses midpoint-to-even ticks and checked Int64 limits',t=>{
  const app = new CSharpInterpreter().create(`
    using System;
    class Probe {
      long Half(long ticks) => TimeSpan.FromTicks(ticks).Multiply(0.5).Ticks;
      bool Check() {
        var a = TimeSpan.FromSeconds(4);
        var b = TimeSpan.FromSeconds(2);
        if (a.Divide(b) != 2 || a.Divide(2) != b || 2*b != a || a/2 != b) return false;
        if (a.Add(b).Subtract(b) != a || a.Negate().Duration() != a) return false;
        if (TimeSpan.Compare(b,a) != -1 || a.CompareTo(b) != 1) return false;
        try { TimeSpan.MinValue.Duration(); } catch (OverflowException) { return true; }
        return false;
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.deepEqual([1,3,5,-1,-3].map(n=>app.invoke('Half',n)),[0,2,2,0,-2]);
  assert.equal(app.invoke('Check'),true);
});

test('TimeSpan microsecond conversions preserve signed 100 ns ticks and long precision', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      long Ticks(long micros) => TimeSpan.FromMicroseconds(micros).Ticks;
      string Parts(double micros) {
        var span = TimeSpan.FromMicroseconds(micros);
        return $"{span.Milliseconds}/{span.Microseconds}/{span.Nanoseconds}/{span.TotalMicroseconds}/{span.TotalNanoseconds}";
      }
      bool Overflow() {
        try { TimeSpan.FromMicroseconds(922337203685477581L); }
        catch (OverflowException) { return true; }
        return false;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Ticks', 922337203685477580n), 9223372036854775800n);
  assert.equal(instance.invoke('Parts', -1234.59), '-1/-234/-500/-1234.5/-1234500');
  assert.equal(instance.invoke('Parts', 0.09), '0/0/0/0/0');
  assert.equal(instance.invoke('Overflow'), true);
});

test('Unix timestamp conversions enforce DateTimeOffset bounds and preserve DateTime kind', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Stamp(long seconds) {
        try { return DateTimeOffset.FromUnixTimeSeconds(seconds).UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"); }
        catch (ArgumentOutOfRangeException) { return "outside"; }
      }
      string Read(long ms) => DateTimeOffset.FromUnixTimeMilliseconds(ms).DateTime.ToString("O");
    }`, 'Probe');
  assert.equal(instance.invoke('Stamp', -62135596800), '0001-01-01T00:00:00.000Z');
  assert.equal(instance.invoke('Stamp', 253402300799), '9999-12-31T23:59:59.000Z');
  assert.equal(instance.invoke('Stamp', 253402300800), 'outside');
  assert.equal(instance.invoke('Stamp', 9223372036854775807n), 'outside');
  assert.equal(instance.invoke('Read', -1), '1969-12-31T23:59:59.9990000');
});

test('RoundtripKind parsing and local UTC conversion retain sub-millisecond fractions', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Probe {
      bool Read(string text) {
        var instant = DateTime.Parse(text, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);
        var local = TimeZoneInfo.ConvertTimeFromUtc(instant, TimeZoneInfo.Local);
        return instant.Kind == DateTimeKind.Utc && local.Kind == DateTimeKind.Local
            && local.ToUniversalTime().ToString("O") == text;
      }
    }`, 'Probe');
  assert.equal(instance.invoke('Read', '2025-01-20T08:03:17.4567890Z'), true);
});
