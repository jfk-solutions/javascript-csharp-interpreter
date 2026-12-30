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
