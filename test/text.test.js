import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { format, system } from '../src/clr/system.js';
import { stringComparerKey } from '../src/clr/system/strings.js';
import { text } from '../src/clr/text.js';
import { decimal } from '../src/decimal.js';

test('StringBuilder.AppendLine follows the configured platform', async () => {
  const engine = new CSharpInterpreter({environment:{platform:'Win32NT'}});
  const app = await engine.createAsync(`
    using System.Text;
    class App { string Run()=>new StringBuilder().AppendLine("first").AppendLine("second").ToString(); }
  `,'App');
  assert.equal(app.invoke('Run'),'first\r\nsecond\r\n');
});

const { globals, member } = system();
const method = (value, name) => member(value, name).get();
const { globals: { Encoding }, classes: { StringBuilder } } = text();

test('StringComparer exposes the same case rules to scripts and collection key lookup', () => {
  const { Ordinal, OrdinalIgnoreCase, InvariantCultureIgnoreCase } = globals.StringComparer;
  assert.ok(Ordinal.Compare(null, '') < 0);
  assert.ok(Ordinal.Compare('a', 'Z') > 0);
  assert.equal(Ordinal.Equals('a', 'A'), false);
  assert.equal(InvariantCultureIgnoreCase.Equals('Ö', 'ö'), true);
  assert.equal(OrdinalIgnoreCase.Equals('ß', 'ss'), false);
  assert.equal(OrdinalIgnoreCase.Equals('ı', 'i'), false);
  const key = stringComparerKey(OrdinalIgnoreCase);
  assert.equal(key('One'), key('ONE'));
  assert.equal(stringComparerKey({ Equals() { throw Error('host call'); } }), undefined);
  assert.equal(globals.String.Compare('word', 'WORD', true), 0);
  assert.ok(globals.String.CompareOrdinal('a', 'b') < 0);
  assert.equal(method('a', 'CompareTo')('a'), 0);
});

test('case-insensitive replacement preserves unmatched text, UTF-16 offsets and literal dollar signs', () => {
  const ignore = globals.StringComparison.OrdinalIgnoreCase;
  assert.equal(method('ßAAßAaz', 'Replace')('aa', '$&', ignore), 'ß$&ß$&z');
  assert.equal(method('AaB', 'Replace')('a', null, ignore), 'B');
  assert.equal(method('ab', 'Insert')(1, '💡'), 'a💡b');
  assert.throws(() => method('a', 'Replace')('', 'x'),
    error=>error.value.Name === 'ArgumentException' && error.value.ParamName === 'oldValue');
  assert.throws(() => method('a', 'Contains')({toString() { throw Error('host call'); }}), TypeError);
});

test('bounded string operations use UTF-16 ranges without implicitly coercing host objects', () => {
  const last = method('abcabc', 'LastIndexOf');
  assert.equal(last('abc', 3), 0);
  assert.equal(last('abc', 5), 3);
  assert.equal(last('abc', 1), -1);
  const host = { toString() { throw Error('host call'); }, valueOf() { throw Error('host call'); } };
  for (const name of ['IndexOf', 'LastIndexOf', 'Remove'])
    assert.throws(() => method('abc', name)(host), e => e instanceof TypeError || e instanceof RangeError);
  assert.throws(() => method('abc', 'PadLeft')(10, host), TypeError);
});

test('Split accepts a literal char array, whitespace and flags', () => {
  const split = method(' a ; ] b - - c ; ', 'Split');
  assert.deepEqual(split([';', ']', '-'], 3), ['a', 'b', 'c']);
  assert.deepEqual(method('a\u0085b c', 'Split')([], 0), ['a', 'b', 'c']);
  assert.deepEqual(method('a::b::', 'Split')('::'), ['a','b','']);
  assert.equal(method('  a  ', 'Trim')(null), 'a');
  assert.throws(() => split(['not a char']), TypeError);
  assert.throws(() => split([';'], 4),
    error=>error.value.Name === 'ArgumentException' && error.value.ParamName === 'options');
});

test('invariant general and decimal formats retain precision and optional placeholder semantics', () => {
  assert.equal(format(0.1, 'G17'), '0.10000000000000001');
  assert.equal(format(1.2345678901234567, 'G9'), '1.23456789');
  assert.equal(format(1e-5, 'G17'), '1.0000000000000001E-05');
  assert.equal(format(1e21, 'G9'), '1E+21');
  assert.equal(format(2.675, '0.00'), '2.68');
  assert.equal(format(12.1, '0.0###'), '12.1');
  assert.equal(format(-0, '0.000'), '-0.000');
  assert.equal(format(globals.TimeSpan.FromSeconds(61)), '00:01:01');
});

test('Int64 and UInt64 formatting never rounds through a floating-point conversion', () => {
  const min = -9223372036854775808n, max = 18446744073709551615n;
  assert.equal(format(max), '18446744073709551615');
  assert.equal(method(min,'ToString')('D20'), '-09223372036854775808');
  assert.equal(format(max,'x'), 'ffffffffffffffff');
  assert.equal(format(min,'X20'), '00008000000000000000');
  assert.equal(format(max,'B'), '1'.repeat(64));
  assert.equal(format(min,'G'), '-9223372036854775808');
  assert.equal(format(90071992547409925n,'G16'), '9.007199254740993E+16');
  assert.equal(format(999999999999999999n,'g3'), '1e+18');
  assert.equal(format(max,'N0'), '18,446,744,073,709,551,615');
  assert.equal(format(min,'N'), '-9,223,372,036,854,775,808.00');
  assert.equal(format(max,'0.00##'), '18446744073709551615.00');
  assert.equal(format(min,'F1'), '-9223372036854775808.0');
  assert.equal(format(max,'E2'), '1.84E+019');
  assert.equal(format(0n,'P'), '0.00 %');
  assert.equal(format(-5n,'C'), '(¤5.00)');
  assert.equal(globals.String.Format('{0,22:D} {1:X}', max, min), '  18446744073709551615 8000000000000000');
  assert.throws(() => format(max,'G101'), RangeError);
  assert.throws(() => format(max + 1n), RangeError);
});

test('Decimal keeps scale by default and rounds display digits without a binary conversion', () => {
  const max = decimal('79228162514264337593543950335');
  const precise = decimal('1.230000');
  assert.equal(format(precise), '1.230000');
  assert.equal(format(precise,'G'), '1.230000');
  assert.equal(format(precise,'G0'), '1.23');
  assert.equal(format(precise,'R'), '1.230000');
  assert.equal(format(decimal('0.00009995'),'G3'), '0.0001');
  assert.equal(format(decimal('0.0000099900'),'g3'), '9.99e-06');
  assert.equal(format(decimal('999.5'),'E2'), '1.00E+003');
  assert.equal(format(decimal('0.0000000000000000000000000001'),'E2'), '1.00E-028');
  assert.equal(format(decimal('-1.225'),'F2'), '-1.23');
  assert.equal(format(decimal('-0.0001'),'F2'), '0.00');
  assert.equal(format(max,'N1'), '79,228,162,514,264,337,593,543,950,335.0');
  assert.equal(format(max,'P2'), '7,922,816,251,426,433,759,354,395,033,500.00 %');
  assert.equal(format(decimal('-1.225'),'C2'), '(¤1.23)');
  assert.equal(format(decimal('1000.000'),'#,##0.###'), '1,000');
  assert.equal(format(decimal('0.01'),'#.##'), '.01');
  assert.equal(format(decimal('0.125'),'0.##%'), '12.5%');
  assert.equal(format(decimal('-1.225'),'0.00;(0.00);zero'), '(1.23)');
  assert.equal(format(decimal('-0.0001'),'0.00;(0.00);zero'), 'zero');
  assert.throws(() => format(max,'X'), e => e.value?.Name === 'FormatException');
  assert.throws(() => format(max,'N101'), RangeError);
});

test('Decimal instance methods compare normalized values and never coerce host objects', () => {
  const amount = decimal('1.230000');
  const other = decimal('1.23');
  const host = { valueOf() { throw Error('host call'); }, toString() { throw Error('host call'); } };
  assert.equal(method(amount,'ToString')('F3'),'1.230');
  assert.equal(method(amount,'CompareTo')(other),0);
  assert.equal(method(amount,'Equals')(other),true);
  assert.equal(method(amount,'GetHashCode')(),131195);
  assert.equal(method(other,'GetHashCode')(),131195);
  assert.equal(method(amount,'CompareTo')(decimal('1.231')),-1);
  assert.equal(method(amount,'CompareTo')(null),1);
  assert.equal(method(amount,'Equals')(host),false);
  assert.throws(() => method(amount,'CompareTo')(host),e => e.value?.Name === 'ArgumentException');
});

test('Decimal constructor, interpolation, ToString and composite formats share exact values', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Globalization;
    class App {
      string Render() {
        var amount = new decimal(1225, 0, 0, true, 3);
        var rounded = decimal.Round(amount, 2, MidpointRounding.ToEven);
        return $"{amount:F2}/{rounded}/{amount.CompareTo(rounded)}/" +
          amount.ToString("G", CultureInfo.InvariantCulture) + "/" +
          string.Format("{0:N0}", decimal.MaxValue);
      }
    }
  `);
  try {
    assert.equal(instance.invoke('Render'),'-1.23/-1.22/-1/-1.225/79,228,162,514,264,337,593,543,950,335');
  } finally { instance.dispose(); }
});

test('formatting APIs preserve declared integer widths even for compact values', async () => {
  const output = [];
  const app = await new CSharpInterpreter({write: text => output.push(text)}).createAsync(`
    using System;
    using System.Globalization;
    class App {
      string Render() {
        long n = -1;
        Console.Write("{0:X}/{1:X}", n, -1);
        return $"{n:X}/{n.ToString("x")}/{long.Parse("-1").ToString("X")}/" +
          string.Format(CultureInfo.InvariantCulture, "{0:X}/{1:X}", n, -1);
      }
      string Limits() {
        var max = ulong.MaxValue;
        return $"{max:X}/{long.MinValue:D20}/{max:N0}/{max:G}/" + max.ToString();
      }
    }
  `);
  try {
    const upper = 'FFFFFFFFFFFFFFFF';
    assert.equal(app.invoke('Render'), [upper,upper.toLowerCase(),upper,upper,'FFFFFFFF'].join('/'));
    assert.deepEqual(output,[upper + '/FFFFFFFF']);
    assert.equal(app.invoke('Limits'),
      upper + '/-09223372036854775808/18,446,744,073,709,551,615/18446744073709551615/18446744073709551615');
  } finally { app.dispose(); }
});

test('StringBuilder edits by UTF-16 position, validates before mutation and returns itself', () => {
  const buffer = StringBuilder('A💡Z', 20);
  assert.equal(buffer.Remove(1, 2).Insert(1, 'xy', 2), buffer);
  assert.equal(buffer.ToString(), 'AxyxyZ');
  assert.throws(() => buffer.Remove(-1, 0), RangeError);
  assert.throws(() => buffer.Insert(1, 'xx', 1048576), RangeError);
  assert.throws(() => StringBuilder('', -1), RangeError);
  assert.equal(buffer.ToString(), 'AxyxyZ');
});

test('StringBuilder overloads share character storage and preserve typed formatting', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text;
    using System.Linq;
    class App {
      string Run() {
        var b = new StringBuilder("abcde", 1, 2, 8);
        char[] chars = { 'x', 'y', 'z' };
        b.Insert(1, chars, 1, 2).Append('!', 2).Append("abc", 1, 2);
        b[0] = 'B';
        b.CopyTo(1, chars, 0, 3);
        var other = new StringBuilder().Append(chars).Append(b, 4, 2);
        long n = -1;
        b.Append('/').Append(other).Append('/').AppendJoin(",", Enumerable.Range(1, 3))
          .AppendFormat("/{0:X}", n);
        return $"{b[0]}:{b}";
      }
    }`);
  assert.equal(instance.invoke('Run'),'B:Byzc!!bc/yzc!!/1,2,3/FFFFFFFFFFFFFFFF');
});

test('StringBuilder supports sliced character spans, value comparison and CopyTo offsets',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Text;
    class Example {
      bool Run() {
        Span<char> data = stackalloc char[] {'a','b','c','d'};
        ReadOnlySpan<char> source = data;
        var b = new StringBuilder(4);
        b.Append(source.Slice(1,2)).Insert(0,source.Slice(0,1)).Append('d');
        if (!b.Equals(source) || !b.Equals(new StringBuilder("abcd",20))) return false;
        b.Replace(source.Slice(0,2),source.Slice(2,2));
        if (b.Equals(source) || b.ToString() != "cdcd") return false;
        b.CopyTo(1,data.Slice(1),2);
        return data[0] == 'a' && data[1] == 'd' && data[2] == 'c' && data[3] == 'd';
      }
      void Bad() {
        ReadOnlySpan<char> chars = stackalloc char[3];
        new StringBuilder("abc").CopyTo(0,chars,3);
      }
    }
  `,'Example');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),true);
  assert.throws(()=>instance.invoke('Bad'),/writable character span/);
});

test('StringBuilder chunk enumeration exposes UTF-16 content and independent arrays',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Text;
    class Example {
      string Run() {
        var b = new StringBuilder("A💡Z");
        var result = new StringBuilder();
        foreach (var chunk in b.GetChunks()) {
          var chars = chunk.ToArray();
          chars[0] = '!';
          result.Append(chunk.Span).Append(':').Append(chunk.Length).Append(':').Append(chunk.Slice(1,2));
        }
        return result.ToString();
      }
    }
  `,'Example');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'A💡Z:4:💡');
});

test('StringBuilder character operations reject host getters, setters and spoofed builders',()=>{
  const b = StringBuilder('keep');
  let touched = false;
  const data = Object.defineProperty([],0,{
    get(){ touched = true; return 'x'; },
    set(){ touched = true; }
  });
  assert.throws(()=>b.Append(data),TypeError);
  assert.throws(()=>b.Insert(0,data),TypeError);
  assert.throws(()=>b.AppendJoin(',',data),TypeError);
  assert.throws(()=>b.AppendFormat('{0}',data),TypeError);
  assert.throws(()=>b.CopyTo(0,data,0,1),TypeError);
  assert.equal(b.Equals({get ToString(){ touched=true; return ()=>'keep'; }}),false);
  assert.equal(touched,false);
  assert.equal(b.ToString(),'keep');
});

test('StringBuilder chunk cursors and MoveChunks preserve capacity and release original contents',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Text;
    class Example {
      bool Run() {
        var source = new StringBuilder(5,9).Append("abc");
        var chunks = source.GetChunks();
        try { var invalid = chunks.Current; return false; }
        catch (InvalidOperationException) {}
        if (!chunks.MoveNext() || chunks.Current.ToString() != "abc" || chunks.MoveNext()) return false;
        var target = StringBuilder.MoveChunks(source);
        if (source.Length != 0 || source.Capacity != 0 || source.MaxCapacity != 9) return false;
        source.Append("new");
        return source.ToString() == "new" && target.ToString() == "abc"
          && target.Capacity == 5 && target.MaxCapacity == 9;
      }
    }`,'Example');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),true);
  const local = text();
  const foreign = StringBuilder('original');
  assert.throws(()=>local.globals.StringBuilder.MoveChunks(foreign),/local StringBuilder/);
  assert.equal(foreign.ToString(),'original');
});

test('StringBuilder distinguishes UTF-16 indices from Unicode scalars and replaces malformed input',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Text;
    class Example {
      string Run(string raw) {
        var source = new StringBuilder(raw);
        Rune lamp = source.GetRuneAt(1);
        if (default(Rune).Value != 0 || !Rune.IsValid(lamp.Value) || Rune.IsValid(0xd800)) return "validity";
        if (lamp.Value != 0x1F4A1 || lamp.Utf16SequenceLength != 2 || lamp.Utf8SequenceLength != 4) return "size";
        if (source.TryGetRuneAt(2,out var low) || low.Value != 0) return "low surrogate";
        if (source.TryGetRuneAt(3,out Rune high) || high.Value != 0) return "high surrogate";
        try { source.GetRuneAt(2); return "invalid"; } catch (ArgumentException) {}
        try { source.TryGetRuneAt(4,out _); return "index"; } catch (ArgumentOutOfRangeException) {}
        var b = new StringBuilder();
        foreach (Rune r in source.EnumerateRunes()) b.Append(r);
        b.Insert(0,lamp).Replace(lamp,new Rune('!'),0,2);
        return b.ToString();
      }
    }`,'Example');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run','a💡\ud800'),'!a💡�');
});

test('StringBuilder Unicode and composite operations enforce work and allocation limits',()=>{
  const local = text({tick(){ throw Error('Step limit'); }});
  const b = local.classes.StringBuilder(2,2).Append('a');
  const lamp = local.classes.Rune(0x1f4a1);
  assert.throws(()=>b.Append(lamp),RangeError);
  assert.throws(()=>b.Insert(0,lamp),RangeError);
  assert.throws(()=>b.AppendFormat('{0}',[1]),/Step limit/);
  assert.throws(()=>b.EnumerateRunes().MoveNext(),/Step limit/);
  assert.equal(b.ToString(),'a');
});

test('StringBuilder capacities honor the configured maximum and preserve contents on failure',()=>{
  const b = StringBuilder(2,8);
  assert.equal(b.Capacity,2);
  assert.equal(b.MaxCapacity,8);
  assert.equal(b.EnsureCapacity(5),5);
  assert.equal(b.EnsureCapacity(3),5);
  b.AppendJoin('|','ab',null,'cd');
  assert.equal(b.ToString(),'ab||cd');
  assert.ok(b.Capacity >= b.Length && b.Capacity <= 8);
  assert.throws(()=>{ b.Capacity = 4; },RangeError);
  assert.throws(()=>b.EnsureCapacity(9),RangeError);
  assert.throws(()=>b.Append('a',3),RangeError);
  assert.throws(()=>b.Replace('|','xx!'),RangeError);
  assert.equal(b.ToString(),'ab||cd');
  b.Capacity = 6;
  assert.equal(b.Capacity,6);
  assert.throws(()=>StringBuilder(3,2),RangeError);
  assert.throws(()=>StringBuilder(0,0),RangeError);
  assert.throws(()=>StringBuilder().EnsureCapacity(1048577),RangeError);
});

test('StringBuilder.Replace respects literal matches and UTF-16 replacement ranges',()=>{
  const b = StringBuilder('x💡aaaa💡x');
  assert.equal(b.Replace('aa','$&',3,3),b);
  assert.equal(b.ToString(),'x💡$&aa💡x');
  b.Replace('💡',null).Replace('aa','aaa');
  assert.equal(b.ToString(),'x$&aaax');
  assert.throws(()=>b.Replace('','x'),TypeError);
  assert.throws(()=>b.Replace('a','x',1,b.Length),RangeError);
  assert.throws(()=>b.Replace('a','x',{valueOf(){ throw Error('host call'); }}),RangeError);
  assert.throws(()=>b.Append(['a','bc']),TypeError);
  assert.equal(b.ToString(),'x$&aaax');
});

test('StringBuilder processing charges sequence and replacement work to the interpreter budget',()=>{
  for (const edit of [b=>b.AppendJoin('-', [1,2,3]), b=>b.Replace('x','xx'), b=>b.Append(['a','b','c'])]) {
    let remaining = 2;
    const limited = text({tick(){ if (--remaining < 0) throw Error('Step limit'); }});
    const b = limited.classes.StringBuilder('xxx');
    assert.throws(()=>edit(b),/Step limit/);
    assert.equal(b.ToString(),'xxx');
  }
});

test('UTF-16 byte order, BOM, astral symbols and invalid code units match Encoding', () => {
  const { Unicode, BigEndianUnicode } = Encoding;
  assert.deepEqual(Unicode.GetBytes('A💡'), [65, 0, 61, 216, 161, 220]);
  assert.deepEqual(BigEndianUnicode.GetBytes('A💡'), [0, 65, 216, 61, 220, 161]);
  assert.equal(Unicode.GetString([255,254,65,0,66]), '\ufeffA\ufffd');
  assert.equal(Unicode.GetString([255,254,65,0,66], 2, 2), 'A');
  assert.deepEqual(Unicode.GetBytes('\ud800'), [253, 255]);
  assert.equal(Unicode.GetByteCount('A💡'), 6);
  assert.equal(Unicode.GetCharCount(Unicode.GetBytes('A💡')), 3);
  assert.deepEqual(Unicode.GetChars([65,0,66,0]), ['A', 'B']);
  assert.equal(Encoding.Latin1.GetString([128,255]), '\u0080ÿ');
  assert.deepEqual(Encoding.ASCII.GetBytes('😀'), [63,63]);
  assert.throws(() => Unicode.GetString([0,256]), RangeError);
  assert.throws(() => Unicode.GetBytes('a', 1, 1), RangeError);
  assert.throws(() => Unicode.GetString(new Array(2)), RangeError);
});

test('System.Text is loaded for scripts and composes with the invariant provider', async () => {
  const instance = await new CSharpInterpreter().createAsync([
    'using System; using System.Text; using System.Globalization;',
    'class Example { string Label() {',
    'var data = Encoding.Unicode.GetBytes("a|b,c");',
    'var parts = Encoding.Unicode.GetString(data).Split(new char[] { (char)124, (char)44 }, StringSplitOptions.RemoveEmptyEntries);',
    'var buffer = new StringBuilder(string.Join("/", parts), 32);',
    'buffer.Remove(0, 1).Insert(0, "A");',
    'return string.Format(CultureInfo.InvariantCulture, "{0} {1:G17}", buffer.ToString(), 0.1);',
    '} }'
  ].join('\n'));
  assert.equal(instance.invoke('Label'), 'A/b/c 0.10000000000000001');
});
