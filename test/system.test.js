import test from 'node:test';
import assert from 'node:assert/strict';
import { system, format } from '../src/clr/system.js';
import { CSharpInterpreter } from '../src/index.js';

const { globals, classes, member } = system();
const method = (value, name) => member(value, name).get();

test('CLR string lengths, literal replacements and ordinal comparisons', () => {
  const { string, StringComparison } = globals;
  assert.equal(string.IsNullOrEmpty(null), true);
  assert.equal(string.IsNullOrWhiteSpace(' \n '), true);
  assert.equal(string.Equals('DI', 'di', StringComparison.OrdinalIgnoreCase), true);
  assert.equal(string.Equals('DI', 'di', StringComparison.Ordinal), false);
  assert.equal(method('XyZ', 'StartsWith')('x', StringComparison.InvariantCultureIgnoreCase), true);
  assert.equal(method('xyz', 'Substring')(1,1), 'y');
  assert.equal(method('abcaaa', 'TrimEnd')(['a']), 'abc');
  assert.equal(method('abc', 'Remove')(1,1), 'ac');
  assert.equal(method('aaa', 'Replace')('a', '$&'), '$&$&$&');
  assert.throws(() => method('abc', 'Substring')(1,3), RangeError);
  assert.throws(() => classes.string('x', 1048577), RangeError);
  assert.throws(() => method('a'.repeat(1025), 'Replace')('a','b'.repeat(1024)), RangeError);
  assert.equal(member('', 'constructor'), undefined);
  assert.equal(member(1, 'toString'), undefined);
});

test('CLR numeric rounding, parsing, byte order and overflow', () => {
  const { Convert, Math, BitConverter, uint, char, bool } = globals;
  assert.equal(Math.Round(1.125, 2), 1.12);
  assert.deepEqual([2.5, 3.5, -2.5, -3.5].map(Convert.ToInt32), [2, 4, -2, -4]);
  assert.equal(Convert.ToDouble('1.25E2'), 125);
  assert.equal(BitConverter.ToUInt32([0,255,255,255,255],1), 4294967295);
  assert.equal(char.IsWhiteSpace('\t'), true);
  assert.equal(bool.Parse(' False '), false);
  assert.throws(() => uint.Parse('-1'), e => e.value.Name === 'OverflowException');
  assert.throws(() => uint.Parse('1a'), e => e.value.Name === 'FormatException');
  assert.equal(format(254,'X4'),'00FE');
  assert.equal(format(1600.5,'n2'),'1,600.50');
});

test('CLR clocks interoperate with host dates and preserve UTC through arithmetic', () => {
  const { DateTime, TimeSpan, DateTimeKind } = globals;
  const date = classes.DateTime(1601, 1, 1, 0, 0, 0, 0, DateTimeKind.Utc);
  assert.equal(format(classes.DateTime(0), 'yyyy/MM/dd HH:mm:ss'), '0001/01/01 00:00:00');
  assert.equal(format(date, 'dd.MM.yyyy'), '01.01.1601');
  assert.equal(format(method(DateTime.UnixEpoch, 'AddHours')(-1), 'yyyy/MM/dd HH:mm:ss'), '1969/12/31 23:00:00');
  assert.equal(method(new Date(2026,0,1,7,4), 'ToString')('HH:mm'), '07:04');
  assert.equal(TimeSpan.FromMilliseconds(1500).TotalSeconds, 1.5);
  assert.throws(() => classes.DateTime(2026,2,29), RangeError);
});

test('Seeded Random is reproducible and upper bound is exclusive', () => {
  const a = classes.Random(11), b = classes.Random(11);
  for (let i=0; i<10; i++) {
    const n = a.Next(-3,4);
    assert.equal(n,b.Next(-3,4));
    assert.ok(n >= -3 && n < 4);
    const sample = a.NextSingle();
    assert.equal(sample, b.NextSingle());
    assert.ok(sample >= 0 && sample < 1);
  }
});

test('System works synchronously with script out parameters, typed catch and console capture', () => {
  let text = '';
  const c = new CSharpInterpreter({write: s => { text += s; }}).create(`
    using System;
    class C {
      int Read(string s) {
        if (int.TryParse(s, out int n)) {
          Console.Write("{0:X2}", n);
          Console.WriteLine(true);
          return n;
        }
        try { return Int32.Parse(s); }
        catch (FormatException e) { return -1; }
      }
    }`);
  assert.equal(c.invoke('Read','15'), 15);
  assert.equal(c.invoke('Read','bad'), -1);
  assert.equal(text, '0FTrue\n');
});

test('DateTime, numeric and string values compose in C# without host registrations', () => {
  const c = new CSharpInterpreter().create(`
    using System;
    class C {
      string Stamp(string id) {
        var date = new DateTime(1601, 1, 1, 0, 0, 0, 0, DateTimeKind.Utc);
        var label = date.AddHours(13).ToString("hh:mm tt");
        var code = Convert.ToInt32(id.Trim()).ToString("X4");
        return string.Concat(label, " ", code);
      }
    }`);
  assert.equal(c.invoke('Stamp',' 255 '), '01:00 PM 00FF');
});

// Reference results generated with .NET 11.0.0, CultureInfo.InvariantCulture.
test('Display formatting matches .NET for midpoint ties, signed zero, exponents and clock formats', () => {
  const values = [0.125, 1.125, 2.675, 1e9, -0, -0.00001, -1.125];
  assert.deepEqual(values.map(n => format(n, 'n2')),
    ['0.12','1.12','2.67','1,000,000,000.00','-0.00','-0.00','-1.12']);
  assert.deepEqual([0.00001, 0.0001, -0].map(n => format(n)), ['1E-05', '0.0001', '-0']);
  const d = classes.DateTime(2024, 2, 29, 17, 3, 7, 450);
  const specs = ['dd.MM.yyyy', 'hh:mm tt', 'HH:mm', 'MM.dd.yyyy', 'yyyy/MM/dd HH:mm:ss', ''];
  assert.deepEqual(specs.map(spec => format(d, spec)),
    ['29.02.2024','05:03 PM','17:03','02.29.2024','2024/02/29 17:03:07','02/29/2024 17:03:07']);
  assert.equal(format(classes.DateTime(0), 'hh:mm tt'), '12:00 AM');
  for (const [month, day] of [[3,11], [4,1], [10,28], [11,4]]) {
    const localNoon = classes.DateTime(2024,month,day,12,0,0);
    assert.equal(format(method(localNoon, 'AddHours')(-24), 'HH:mm'), '12:00');
    assert.equal(format(method(localNoon, 'AddDays')(-1), 'HH:mm'), '12:00');
  }
  assert.throws(() => method(classes.DateTime(0), 'AddDays')(-1), RangeError);
});

test('Floating point TryParse handles .NET invariant grouped numbers, infinity and NaN', () => {
  const c = new CSharpInterpreter().create(`
    class C {
      float Read(string s) {
        if (float.TryParse(s, out float value)) return value;
        return -42;
      }
    }`);
  const cases = ['NaN', 'Infinity', '-Infinity', '1,250', '1.2e7', '12.12345', '1e99999', '-0', 'invalid'];
  assert.deepEqual(cases.map(s => c.invoke('Read', s)),
    [NaN, Infinity, -Infinity, 1250, 12000000, Math.fround(12.12345), Infinity, -0, -42]);
});

test('Seeded Random matches .NET for consecutive integer, double, single and ranged draws', () => {
  for (const [seed, integer, double, single, last] of [
    [0, 1559595546, 0.8173253595909687, 0.7680227, 52],
    [1, 534011718, 0.11074397718102856, 0.46701068, 167],
    [123, 2114319875, 0.9078153231683258, 0.74354553, 188],
    [999, 1351050993, 0.9425243320607228, 0.057025176, 61],
    [-1, 534011718, 0.11074397718102856, 0.46701068, 167],
  ]) {
    const r = classes.Random(seed);
    assert.deepEqual([r.Next(), r.NextDouble(), r.NextSingle(), r.Next(-1,1), r.Next(0,255)],
      [integer, double, Math.fround(single), 0, last]);
  }
});

test('Join accepts a deferred projection, including an empty first item', async () => {
  const c = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class C {
      string Run() {
        var labels = new string[] { "", "AB", "CD" };
        return string.Join(";", labels.Select(s => s.ToLower()));
      }
    }`);
  assert.equal(c.invoke('Run'), ';ab;cd');
});

test('Read-only character slices, split options and whitespace share CLR string semantics', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class C {
      string Wrap(string data) {
        var slice = MemoryExtensions.AsSpan(data, 0, data.Length - 1);
        var parts = slice.Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        return string.Concat("{", string.Join(",", parts), "}");
      }
    }`);
  assert.equal(script.invoke('Wrap', ' A ; ;B;;'), '{A,B}');
  assert.equal(globals.char.IsWhiteSpace('\u0085'), true);
  assert.equal(globals.char.IsWhiteSpace('\ufeff'), false);
  assert.equal(globals.string.IsNullOrWhiteSpace('\u0085'), true);
  assert.deepEqual(method('abc', 'Split')(''), ['abc']);
  assert.deepEqual(method('a;b;', 'Split')(';'), ['a','b','']);
});

test('DateTime supports ISO round trips, exact timestamps, month boundaries and tick arithmetic', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Clock {
      string RoundTrip(string input) {
        if (!DateTime.TryParse(input, null, 128, out DateTime stamp)) return "bad";
        return stamp.AddMonths(1).AddTicks(1).ToString("O");
      }
      string Exact(string input) {
        if (!DateTime.TryParseExact(input, "dd-MM-yyyy HH:mm:ss.fff", null, 0, out DateTime stamp)) return "bad";
        return stamp.ToString("yyyyMMdd");
      }
      double Elapsed() {
        var stamp = DateTime.UnixEpoch;
        var end = stamp + TimeSpan.FromSeconds(81.25);
        return (end - stamp).TotalMilliseconds;
      }
    }`);
  assert.equal(script.invoke('RoundTrip','2024-01-31T12:23:34.4567890Z'), '2024-02-29T12:23:34.4567891Z');
  assert.equal(script.invoke('RoundTrip','2024-02-30'), 'bad');
  assert.equal(script.invoke('Exact','29-02-2024 12:00:00.123'), '20240229');
  assert.equal(script.invoke('Exact','29-02-2024 12:00:00'), 'bad');
  assert.equal(script.invoke('Elapsed'), 81250);
  assert.equal(globals.DateTime.DaysInMonth(2100, 2), 28);
  assert.equal(format(globals.DateTime.ParseExact('April 2025', 'MMMM yyyy'), 'MMMM yyyy'), 'April 2025');
});

test('TimeSpan handles clock intervals, escaped format strings and subtraction', () => {
  const script = new CSharpInterpreter().create(String.raw`
    using System;
    class Interval {
      string Duration(string value) {
        if (!TimeSpan.TryParse(value, out TimeSpan span)) return "bad";
        var delta = span - TimeSpan.FromSeconds(1);
        return delta.ToString(@"d\.hh\:mm\:ss");
      }
    }`);
  assert.equal(script.invoke('Duration', '1.04:01:00'), '1.04:00:59');
  assert.equal(script.invoke('Duration', '05:30'), '0.05:29:59');
  assert.equal(script.invoke('Duration', '04:60'), 'bad');
  assert.equal(format(globals.TimeSpan.Parse('-00:00:01.3333333')), '-00:00:01.3333333');
});

test('DateTimeOffset preserves Unix milliseconds and floors negative Unix seconds', () => {
  const offset = globals.DateTimeOffset.FromUnixTimeMilliseconds(-1);
  assert.equal(offset.ToUnixTimeSeconds(), -1);
  assert.equal(offset.ToUnixTimeMilliseconds(), -1);
  assert.equal(format(offset.UtcDateTime,'o'), '1969-12-31T23:59:59.9990000Z');
  assert.equal(format(offset.DateTime,'o'), '1969-12-31T23:59:59.9990000');
  assert.equal(format(method(offset.LocalDateTime,'ToUniversalTime')(),'o'), format(offset.UtcDateTime,'o'));
  assert.equal(method(globals.DateTime.UnixEpoch,'AddTicks')(-1).getTime(), -1);
});

test('Conversions preserve binary floating values and validate base64, hex, GUIDs and integer range', () => {
  const { Convert, BitConverter, double } = globals;
  assert.equal(Convert.ToByte('ff', 16), 255);
  assert.equal(Convert.ToBase64String([0,255,1]), 'AP8B');
  assert.deepEqual(Convert.FromBase64String('A P8B'), [0,255,1]);
  assert.throws(() => Convert.FromBase64String('bad'), /Invalid base64/);
  assert.equal(BitConverter.ToSingle([0,0,128,63]), 1);
  assert.equal(BitConverter.ToDouble([0,0,0,0,0,0,240,63]), 1);
  assert.equal(BitConverter.ToInt64(Array(8).fill(255)), -1);
  assert.throws(() => BitConverter.ToUInt64(Array(8).fill(255)), /safe integer/);
  assert.equal(double.IsFinite(Infinity), false);
  const c = new CSharpInterpreter().create(`
    using System;
    class TypeChecks {
      string Id(string s) => Guid.TryParse(s, out Guid g) ? g.ToString("N") : "bad";
      int Change() => (int)Convert.ChangeType("17", typeof(int));
    }`);
  assert.equal(c.invoke('Id','DEADBEEF-0000-0000-0000-000000000000'), 'deadbeef000000000000000000000000');
  assert.equal(c.invoke('Id','bad'), 'bad');
  assert.equal(c.invoke('Change'), 17);
});

test('Calendar methods cooperate with optional globalization metadata', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class Calendar {
      bool Run() {
        var date = new DateTime(2024, 3, 10);
        var label = date.ToString("MMMM yyyy", CultureInfo.CurrentCulture);
        var month = DateTime.ParseExact(label, "MMMM yyyy", CultureInfo.CurrentCulture);
        return date.DayOfWeek == DayOfWeek.Sunday && month.Month == 3 && month.Day == 1;
      }
    }`);
  assert.equal(script.invoke('Run'), true);
});

const environmentSource = `
  using System;
  class HostInfo {
    string Name() => Environment.MachineName;
    string Line() => System.Environment.NewLine;
    bool Unix() => Environment.OSVersion.Platform == PlatformID.Unix;
    int Platform() => (int)System.Environment.OSVersion.Platform;
    void Print() => Console.WriteLine(Name());
    object Invalid() => Environment.GetEnvironmentVariable("SECRET");
    void Rename() { Environment.MachineName = "replacement"; }
    void ChangePlatform() { Environment.OSVersion.Platform = PlatformID.Unix; }
  }`;

test('Environment exposes only configured virtual host properties and a portable newline', () => {
  const script = new CSharpInterpreter().create(environmentSource);
  assert.equal(script.invoke('Line'), '\n');
  assert.throws(() => script.invoke('Name'), /environment\.machineName/);
  assert.throws(() => script.invoke('Unix'), /environment\.platform/);
  assert.throws(() => script.invoke('Invalid'), /Unavailable/);
  assert.throws(() => new CSharpInterpreter({environment:{machineName:42}}), /machineName/);
  for (const platform of ['constructor', '__proto__', 'Linux', false, null])
    assert.throws(() => new CSharpInterpreter({environment:{platform}}), /environment\.platform/);
});

test('Environment is immutable per interpreter and determines Console.WriteLine terminators', async () => {
  const environment = { machineName: 'HMI-01', platform: 'Win32NT' };
  const writes = [];
  const windows = new CSharpInterpreter({environment, write: s => writes.push(s)});
  environment.platform = 'Unix';
  environment.machineName = 'HMI-02';
  const first = windows.create(environmentSource);
  const second = await new CSharpInterpreter({environment, write: s => writes.push(s)}).createAsync(environmentSource);
  assert.equal(first.invoke('Unix'), false);
  assert.equal(first.invoke('Platform'), 2);
  assert.equal(first.invoke('Line'), '\r\n');
  assert.equal(second.invoke('Unix'), true);
  assert.equal(second.invoke('Platform'), 4);
  assert.throws(() => first.invoke('Rename'), /Read-only/);
  assert.throws(() => first.invoke('ChangePlatform'), /Read-only/);
  first.invoke('Print');
  second.invoke('Print');
  assert.deepEqual(writes, ['HMI-01\r\n', 'HMI-02\n']);
});

test('Version parsing preserves omitted fields and compares numeric components', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Versions {
      string Inspect(string input) {
        if (!Version.TryParse(input, out var v)) return v == null ? "invalid" : "wrong";
        return $"{v} [{v.Major},{v.Minor},{v.Build},{v.Revision}]";
      }
      bool Compare() {
        var a = new Version(1, 10);
        var b = System.Version.Parse("1.10.0");
        var c = new Version("1.10.0.0");
        return a > new Version(1, 9) && b > a && b < c && c != b
          && c == new Version(1,10,0,0) && b.Equals(new Version("1.10.0"))
          && a.CompareTo(b) < 0 && c.ToString(2) == "1.10";
      }
    }`);
  assert.equal(script.invoke('Inspect','01.2'), '1.2 [1,2,-1,-1]');
  assert.equal(script.invoke('Inspect','3.4.5.6'), '3.4.5.6 [3,4,5,6]');
  for (const text of [null, '', '12', '1.', '.1', '1.0-beta', '1.2.-1', '1.2.3.4.5', '2147483648.0'])
    assert.equal(script.invoke('Inspect',text),'invalid');
  assert.equal(script.invoke('Compare'), true);
});

test('Stopwatch accumulates only running intervals and supports repeated Start and Stop', async () => {
  const { diagnostics } = await import('../src/clr/diagnostics.js');
  let ms = 0;
  const { Stopwatch } = diagnostics({now: () => ms}).globals;
  const timer = Stopwatch.StartNew();
  ms = 12.5;
  timer.Start();
  ms = 18.75;
  timer.Stop();
  ms = 30;
  timer.Stop();
  assert.equal(timer.ElapsedMilliseconds, 18);
  assert.equal(timer.Elapsed.TotalMilliseconds, 18.75);
  assert.equal(timer.IsRunning, false);
  timer.Start();
  ms = 31.25;
  assert.equal(timer.Elapsed.TotalMilliseconds, 20);
  timer.Restart();
  ms = 33.25;
  assert.equal(timer.Elapsed.TotalMilliseconds, 2);
  timer.Reset();
  assert.equal(timer.IsRunning, false);
  assert.equal(timer.Elapsed.Ticks, 0);
});

test('Optional Diagnostics supports Debug output and Stopwatch without process access', async () => {
  const lines = [];
  const script = await new CSharpInterpreter({
    write: text => lines.push(text), environment: {platform:'Win32NT'},
  }).createAsync(`
    using System.Diagnostics;
    class Measure {
      bool Run() {
        var watch = Stopwatch.StartNew();
        Debug.WriteLine("active");
        watch.Stop();
        var other = new Stopwatch();
        return !watch.IsRunning && watch.Elapsed.TotalSeconds >= 0 && other.ElapsedMilliseconds == 0;
      }
      void Invalid() { Process.GetCurrentProcess(); }
    }`);
  assert.equal(script.invoke('Run'), true);
  assert.deepEqual(lines, ['active\r\n']);
  assert.throws(() => script.invoke('Invalid'), /Unavailable/);
});
