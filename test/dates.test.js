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
