import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, stringParts } from '../src/language/lexer.js';
import { parse } from '../src/parser.js';

const words = s => tokenize(s).slice(0, -1).map(token => token.text);

test('Unicode names, number boundaries, operators and UTF-16 offsets', () => {
  assert.deepEqual(words('Größe 東京 @class 0x_FFUL 0b1_0 1_000.0e-2f .5m'),
    ['Größe', '東京', '@class', '0x_FFUL', '0b1_0', '1_000.0e-2f', '.5m']);
  assert.deepEqual(words('1..^2 x??=a?.B<T<U>>() >>>= 1;'),
    ['1', '..', '^', '2', 'x', '??=', 'a', '?.', 'B', '<', 'T', '<', 'U', '>', '>', '(', ')', '>>>=', '1', ';']);
  assert.deepEqual(tokenize('/*😀*/ ü'), [{ text: 'ü', index: 7 }, { text: '', index: 8 }]);
  assert.deepEqual(tokenize('a\\u00df;'), [
    { text: '@aß', index: 0 }, { text: ';', index: 7 }, { text: '', index: 8 },
  ]);
  assert.throws(() => tokenize('\\u0020'), SyntaxError);
});

test('a base prefix, separator or exponent cannot leave an incomplete numeric token', () => {
  const start = 'class C { object M() => ';
  for (const token of ['0x','0B','0x_','0b_2','0xu','1_','1_e2','1_.5','.1_','1.2_',
    '0xFF_','0xF_l','0b0_','1e','1e-','1E+','1.5e_3','.1E+_2','1e3_']) {
    assert.throws(()=>tokenize(token),SyntaxError,token);
    errorAt(start + token + '; }',start.length);
  }
  errorAt(start + '$"{1.2e+_3:X}"; }','1.2e');
  assert.deepEqual(words('0x__ff 0B__1 1__2.3__4e-5__6 1._2 1m_ 0xFUL_'),
    ['0x__ff','0B__1','1__2.3__4e-5__6','1','.','_2','1m','_','0xFUL','_']);
});

test('an adjacent query equals keyword can start an incomplete exponent', () => {
  const join = 'class C { object M(int[] xs) => from x in xs join y in xs on ';
  const tail = 'equals y select x; }';
  for (const number of ['1','1.5','.5']) errorAt(join + number + tail,join.length);
  for (const number of ['1 ','1e2','1f','0b1']) assert.doesNotThrow(()=>parse(join + number + tail));
});

test('optional token ends retain the original spelling and exclude surrounding trivia', () => {
  const first = '@\\u0063lass', last = 'r\u200de\\u0073ult';
  const argument = first + ' /* interior */ +\r\n    ' + last;
  const prefix = '/* 🛠 */\r\n#if ENABLED\r\nCheck(/* before */ ';
  const source = prefix + argument + ' /* after */); // comment\r\n#else\r\nignored\r\n#endif\r\n';
  const tokens = tokenize(source, ['ENABLED'], true);
  assert.deepEqual(tokens.map(({text}) => text), ['Check','(','@class','+','@result',')',';','']);
  assert.deepEqual(tokens.map(({index,end}) => source.slice(index,end)), ['Check','(',first,'+',last,')',';','']);
  assert.equal(tokens[2].index, prefix.length);
  assert.equal(tokens[4].end, prefix.length + argument.length);
  assert.equal(source.slice(tokens[2].index, tokens[4].end), argument);
  assert.deepEqual(tokens.at(-1), {text:'',index:source.length,end:source.length});
  assert.deepEqual(tokens.map(({text,index}) => ({text,index})), tokenize(source, ['ENABLED']));
});

test('token ends include literal suffixes, interpolation bodies and entire operators', () => {
  const literals = [
    '@name', '\\U00000061', '0x_FFuL', '.5e-2m', "'\\u03b1'", '"a\\"b"u8', '@"a""b"U8',
    '"""raw"""u8', '$$"""\r\n  💡 {{F(@x, $"{y,4:D}")}}\r\n  """', '?.', '??=', '>>>=', '..',
  ];
  const source = literals.join(' /* gap */ ');
  const tokens = tokenize(source, undefined, true);
  assert.deepEqual(tokens.map(({index,end}) => source.slice(index,end)), [...literals,'']);
  assert.equal(tokens.at(-2).end, source.length);
  for (const empty of ['', ' // 💡\n', '#if OMIT\nignored\n#endif'])
    assert.deepEqual(tokenize(empty, [], true), [{text:'',index:empty.length,end:empty.length}]);
});

test('a conditional before a fractional literal or open range keeps the dot with its operand', () => {
  assert.deepEqual(tokenize('ok?.5e+2f:.25m'), [
    {text:'ok',index:0}, {text:'?',index:2}, {text:'.5e+2f',index:3},
    {text:':',index:9}, {text:'.25m',index:10}, {text:'',index:14},
  ]);
  assert.deepEqual(words('ok?..^2:1..'), ['ok','?','..','^','2',':','1','..']);
  assert.deepEqual(words('obj?._2 ?? obj?.@class'), ['obj','?.','_2','??','obj','?.','@class']);
  const [fraction, range, text] = parse([
    'class C {',
    '  decimal A(bool ok) => ok?.5m:.2m;',
    '  System.Range B(bool ok) => ok?..^2:1..;',
    '  string D(bool ok) => $"{(ok?.5:.2):F2}";',
    '}',
  ].join('\n')).classes[0].methods.map(method => method.body.expr);
  assert.equal(fraction.yes.decimalText, '.5');
  assert.equal(range.yes.left, null);
  assert.equal(range.yes.right.op, '^');
  assert.equal(text.parts[0].expr.yes.value, .5);
  assert.equal(text.parts[0].format, 'F2');
});

test('escaped keywords stay identifiers and format controls do not change their value', () => {
  assert.deepEqual(words('\\u0069f \\u0061sync @\\u0063lass a\u200cb'),
    ['@if', '@async', '@class', '@ab']);
  assert.deepEqual(words('// comment\u0085x\u2028// comment\u2029y'), ['x', 'y']);
});

test('escaped keywords keep identifier tokens and bind to unescaped namespace and alias names', () => {
  const source = 'using @class = global::@System.@Text; namespace \\u0061sync.@namespace; ' +
    'class C { @\\u0063lass::StringBuilder field; }';
  const alias = tokenize(source).find(token => token.index === source.indexOf('@\\u0063lass'));
  assert.equal(alias.text, '@class');
  const unit = parse(source);
  assert.equal(unit.usings[0].alias, 'class');
  assert.equal(unit.usings[0].name, 'System.Text');
  assert.equal(unit.classes[0].namespace, 'async.namespace');
  assert.equal(unit.classes[0].fields[0].type, 'class.StringBuilder');
  assert.deepEqual([...unit.qualified], ['System.Text', 'async.namespace']);
});

test('ASCII runs stop at Unicode continuations, comments and embedded literal delimiters', () => {
  const source = ' \tname9字,\u00a0alpha\u0301; /* block */ id\\u0041 /= 3; // line\r\nnext';
  const expected = ['name9字', ',', 'alpha\u0301', ';', '@idA', '/=', '3', ';', 'next'];
  assert.deepEqual(words(source), expected);
  assert.equal(tokenize(source).at(-2).index, source.indexOf('next'));
  const text = '$"prefix {F(items[0], @"}", $"inner {x}") /* } */ / scale,4:F2} suffix"';
  assert.deepEqual(stringParts(text), [
    'prefix ', {source:'F(items[0], @"}", $"inner {x}") /* } */ / scale', alignment:4, format:'F2'}, ' suffix',
  ]);
  assert.throws(() => tokenize('first/* missing end'), /Invalid token at offset 5/);
});

test('ordinary tokens and strings retain boundaries at suffixes, comments and EOF', () => {
  const source = ' \tA.B=.5..2; x=>x=="plain"u8; /* " */ ""U8 """raw""" "a\\"b" \r\n';
  const expected = ['A','.','B','=','.5','..','2',';','x','=>','x','==','"plain"u8',';','""U8','"""raw"""','"a\\"b"'];
  let at = 0;
  const tokens = expected.map(text => {
    const index = source.indexOf(text, at);
    at = index + text.length;
    return {text,index};
  });
  assert.deepEqual(tokenize(source), [...tokens,{text:'',index:source.length}]);
  assert.deepEqual(words('A.'), ['A','.']);
  assert.throws(() => tokenize('"text\nmore"'), SyntaxError);
});

test('Roslyn identifier character categories, escapes and source positions', () => {
  const ids = ['\\u2164', '字\u0301', 'a\u203fb', 'क\u093e', '名٣'];
  // Enclosing marks (Me) are not spacing or non-spacing identifier marks.
  assert.throws(() => tokenize('a\u20dd'), SyntaxError);
  assert.deepEqual(words(ids.join('\u001a')), ['@Ⅴ', '字\u0301', 'a\u203fb', 'का', '名٣']);
  assert.deepEqual(words('@\\u0069f a\\uFEFFb @var \\U00000061bc'), ['@if', '@ab', '@var', '@abc']);
  assert.deepEqual(tokenize('a\u200Db;'), [
    { text: '@ab', index: 0 }, { text: ';', index: 3 }, { text: '', index: 4 },
  ]);
  for (const bad of ['\\u0040C', '\\u0031x', '𝒜', '\\U0001d49c', '\\uD800', '\\uDC00'])
    assert.throws(() => tokenize(bad), SyntaxError, bad);
  assert.deepEqual(stringParts('"\\U0001d49c"'), ['𝒜']);
});

test('UTF-8 suffix belongs to the literal only when adjacent and not interpolated', () => {
  assert.deepEqual(words('"x"U8 @"y"u8 """z"""u8 "x" u8 $"hi"u8'),
    ['"x"U8', '@"y"u8', '"""z"""u8', '"x"', 'u8', '$"hi"', 'u8']);
  assert.deepEqual(stringParts('"\\e\\U0001F600"U8'), ['\x1b😀']);
  assert.deepEqual(words('0__1 1L 1e3L 1.2U'), ['0__1', '1L', '1e3', 'L', '1.2', 'U']);
});

test('directives keep source offsets, with nested inactive branches and file-local symbols', () => {
  const source = [
    '#define OK', '#nullable enable', '#if !OK', 'invalid /* syntax', '#if true',
    'x', '#endif', '#elif (OK && !OTHER) || false', 'valid', '#else', 'y', '#endif',
  ].join('\r\n');
  assert.deepEqual(words(source), ['valid']);
  assert.equal(tokenize(source)[0].index, source.lastIndexOf('valid'));
  assert.deepEqual(words('#if OK\nx\n#endif'), []);
  for (const bad of ['#endif', '#if true', '#if A ||\n#endif', '#error stop']) {
    assert.throws(() => tokenize(bad), SyntaxError);
  }
});

test('caller symbols combine with Unicode symbols and #undef affects only this file', () => {
  const symbols = new Set(['DEBUG', 'RELEASE']);
  const source = [
    '#undef RELEASE', '#define \\u03b1', '#if DEBUG && α && !RELEASE', 'ok',
    '#else', '#error wrong branch', '#endif',
  ].join('\u2028');
  assert.equal(tokenize(source, symbols)[0].text, 'ok');
  assert.deepEqual([...symbols], ['DEBUG', 'RELEASE']);
  assert.equal(tokenize('#if RELEASE\nagain\n#endif', symbols)[0].text, 'again');
});

test('long directive symbols compare the first 128 source units without truncating ordinary names', () => {
  const prefix = 'Δ'.repeat(128);
  const source = [
    '#define ' + prefix + 'A', '#if ' + prefix + 'B', 'class ' + prefix + 'C {}', '#endif',
    '#if false', 'ignored', '#elif ' + prefix, 'ok', '#endif',
  ].join('\n');
  assert.deepEqual(words(source), ['class',prefix + 'C','{','}','ok']);
  const undef = '#define ' + prefix + 'A\n#undef ' + prefix + 'B\n#if ' + prefix + '\nwrong\n#endif';
  assert.deepEqual(words(undef), []);
  const external = '#if ' + prefix + 'A\nok\n#endif';
  assert.equal(tokenize(external, [prefix + 'A']).length, 1);
  assert.equal(tokenize(external, [prefix])[0].text, 'ok');
  errorAt('#define ' + prefix + '\\u003F', '\\u003F');
});

test('the directive name limit counts escapes and ignored Unicode format characters before decoding', () => {
  for (const spelling of ['A\\u0042', 'A\u200bB']) {
    const exact = spelling.padEnd(128, 'x');
    const decoded = 'AB' + 'x'.repeat(128 - spelling.length);
    const source = [
      '#define ' + exact, '#if ' + decoded, '#define HIT', '#endif',
      '#undef ' + exact, '#define ' + exact + 'A',
      '#if ' + decoded + 'A', 'wrong', '#elif HIT && ' + exact + 'B', 'long', '#endif',
    ].join('\n');
    assert.deepEqual(words(source), ['long']);
  }
});

test('preprocessor booleans ignore ASCII case while ordinary symbols retain it', () => {
  const source = [
    '#define False', '#undef TRUE', '#define Debug', '#define FALſE',
    '#if False || debug', '#error wrong branch',
    '#elif TRUE && TrUe == !fALse && Debug && FALſE',
    'class Yes {}', '#else', '#error missed branch', '#endif',
  ].join('\r\n');
  assert.deepEqual(words(source), ['class','Yes','{','}']);
  assert.equal(tokenize(source)[0].index, source.indexOf('class Yes'));
  assert.deepEqual(words('#if \\u0054RUE && !FAL\\u0053E\nok\n#endif'), ['ok']);
  assert.equal(tokenize('#if FALSE\n#error wrong branch\n#endif', ['FALSE']).length, 1);
});

test('directive placement, balancing and skipped conditional syntax are validated', () => {
  for (const bad of [
    'code #region A\n#endregion', '#region a', '#endregion', '#define true', '#define @class',
    '#define A B', 'code\n#define B', '#if false\n#region A\n#endif', '#if true\n#elif ||\n#endif',
    '#if false\n#if ||\n#endif\n#endif', '#if true\n#else x\n#endif', '#if false\n#invalid\n#endif',
  ]) assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('Unicode directive boundaries and conditional symbols follow identifier spelling', () => {
  assert.deepEqual(words('\ufeff#!/usr/bin/env dotnet\n#define\u001aΔ\n#if Δ\u001a&& true\nclass A {}\n#endif'),
    ['class', 'A', '{', '}']);
  assert.deepEqual(words('#define \\u0066alse\n#if \\u0066alse\nx\n#else\ny\n#endif'), ['y']);
  assert.deepEqual(words('#define f\u200coo\n#if foo\nx\n#endif'), ['x']);
  for (const bad of [
    '#ifα\n#endif', '#if\\u0061\n#endif', '#regionα\n#endregion', '#define \\u0040A',
    '#if false\n#define true\n#endif', '#if false\n#undef A B\n#endif',
  ]) assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('directive fragments preserve a trailing U+FEFF inside an identifier', () => {
  const source = '#define true\ufeff   // identifier\n#undef false\ufeff\n' +
    '#define EXPORT\ufeff\n#if EXPORT && true\ufeff\nclass A {}\n#endif';
  assert.deepEqual(words(source), ['class','A','{','}']);
  assert.deepEqual(words('#nullable \ufeffenable\n#line \ufeffdefault'), []);
  errorAt('#nullable enable\ufeff', 'enable');
  errorAt('#nullable enable annotations\ufeff', 'annotations');
  errorAt('#line default\ufeff', 'default');
});

test('supplementary letters may start directive text without becoming identifier characters', () => {
  const source = [
    '#region𝒜', '#warning𝔓',
    'class C { string M(int @async, int @if) => $$"""𝒜 {{@\\u0061sync + \\u0069f}}"""; }',
    '#endregion𝒜',
  ].join('\r\n');
  const [label, hole] = parse(source).classes[0].methods[0].body.expr.parts;
  assert.equal(label, '𝒜 ');
  assert.equal(hole.expr.left.name, 'async');
  assert.equal(hole.expr.right.name, 'if');
  assert.equal(tokenize(source)[0].index, source.indexOf('class C'));
  for (const bad of ['#regionα\n#endregion', '#region1\n#endregion', '#region\\U0001D49C\n#endregion'])
    assert.throws(() => tokenize(bad), SyntaxError);
});

test('directive argument keywords can name symbols only with distinct source spellings', () => {
  const keywords = ['default', 'hidden', 'checksum', 'enable', 'disable', 'restore', 'annotations', 'warnings'];
  for (const word of keywords) {
    const escaped = '\\u' + word.charCodeAt(0).toString(16).padStart(4,'0') + word.slice(1);
    const source = [
      '#define ' + escaped, '#if !' + word + '\u200c', '#error missing symbol', '#endif',
      '#undef ' + escaped, '#if ' + escaped, '#error still defined', '#else', 'active', '#endif',
    ].join('\u2028');
    assert.deepEqual(words(source), ['active']);
    assert.equal(tokenize('#if ' + escaped + '\nx\n#endif', [word])[0].text, 'x');
    errorAt('#define ' + word, word);
    errorAt('#if false\n#undef ' + word + '\n#endif', word);
    errorAt('#if false\n#if ' + word + '\n#endif\n#endif', word);
    errorAt('#if true\n#elif ' + word + '\n#endif', word);
  }
  // Directive commands and ordinary C# keywords are legal symbol names here.
  assert.deepEqual(words('#define if\n#define class\n#if if && class\nok\n#endif'), ['ok']);
});

test('checksum pragmas use directive quotes and validate all three fields even in disabled code', () => {
  const valid = '#pragma checksum "C:\\src//a.cs" "{406ea660-64cf-4c82-b6f0-42d48172a799}" "ABCD"';
  assert.deepEqual(words(valid + ' // "comment\nclass C {}'), ['class','C','{','}']);
  // Invalid GUIDs or checksum bytes only produce compiler warnings.
  assert.deepEqual(words('#pragma checksum "a" "unknown" "x"\n#pragma other "ignored'), []);
  errorAt('#pragma checksum "file', '"file');
  errorAt('#pragma checksum "x//y" "algorithm', '"algorithm');
  errorAt('#if false\n#pragma checksum "x" "y" "bytes\n#endif', '"bytes');
  errorAt('#pragma checksum """path""" "a" "b"', '"""path');
});

test('pragma warning numbers use Int32 bounds without truncating analyzer IDs', () => {
  const valid = '#pragma warning disable CS2147483648, 2147483647, IDE0001 // 9999999999';
  assert.deepEqual(words(valid + '\n#pragma warning restore'), []);
  errorAt('#pragma warning disable 2147483648', '2147483648');
  errorAt('#pragma warning restore CS0168, 0002147483648', '0002147483648');
  errorAt('#if false\n#pragma warning disable 1, 99999999999\n#endif', '99999999999');
});

test('line maps and nullable directives accept valid spans, targets and quoted paths', () => {
  const directives = [
    '#line 1', '#line 100 "https://example.invalid/source.cs" // mapped',
    '#line (1, 1) - (1, 65536) 65536 "src.cs"', '#line (12,3)-(12,54) "src.cs"',
    '#line hidden', '#line default', '#nullable disable warnings', '#nullable enable annotations',
    '#nullable restore', '#if false', '#nullable invalid', '#line 0', '#endif',
  ].join('\n');
  assert.deepEqual(words(directives + '\nclass C {}'), ['class', 'C', '{', '}']);
  for (const bad of [
    '#line 0', '#line 2147483648', '#line default "file"', '#line 1"file"',
    '#line (2,1)-(1,1) "file"', '#line (1,1)-(1,65537) "file"', '#line (1,2)-(1,1) "file"',
    '#line (1,1)-(1,1) 0 "file"', '#line (1,1)-(1,1)', '#nullable', '#nullable enable ignored',
  ]) assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('active line directives expose validated metadata and physical UTF-16 offsets', () => {
  const source = [
    '// 📍', '  #line 100 "a//b\\c.cs" // keep path', 'first',
    '#if OFF', '#line 1 "inactive"', '#line invalid', '#else',
    '#line 40', '#endif', '#line hidden', 'second', '#line default',
    '#line (12,3)-(14,5) 7 "mapped.cs"', '#line 60 ""', '#line\u001a70 "a\u001ab"',
  ].join('\r\n');
  const seen = [], spans = [];
  const tokens = tokenize(source, [], true, (index, mapping, isSpan) => {
    seen.push([index,mapping]);
    spans.push(isSpan);
  });
  assert.deepEqual(spans, [false,false,false,false,true,false,false]);
  assert.deepEqual(seen, [
    [source.indexOf('#line 100'), {line:100, path:'a//b\\c.cs'}],
    [source.indexOf('#line 40'), {line:40, path:undefined}],
    [source.indexOf('#line hidden'), {line:'hidden', path:undefined}],
    [source.indexOf('#line default'), {line:'default', path:undefined}],
    [source.indexOf('#line ('), {line:12, path:'mapped.cs'}],
    [source.indexOf('#line 60'), {line:60, path:''}],
    [source.indexOf('#line\u001a'), {line:70, path:'a\u001ab'}],
  ]);
  assert.deepEqual(tokens.map(({index,end}) => source.slice(index,end)), ['first','second','']);
  assert.throws(() => tokenize('#line 1 "x" extra', [], false, () => assert.fail()), SyntaxError);
});

test('script reference syntax preserves quoted slashes and never resolves a reference', () => {
  const script = '#!/usr/bin/env dotnet\n#r ""\n#load "https://example.invalid/a.csx" // test\nRun();';
  assert.deepEqual(words(script), ['Run', '(', ')', ';']);
  for (const bad of ['#r 123', '#load @"file.csx"', 'Run();\n#r "Example.dll"'])
    assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('file-based build directives precede both source tokens and the first #if', () => {
  const source = '#!/usr/bin/env dotnet\n#region project\n#:sdk Microsoft.NET.Sdk\n#endregion\n' +
    '#:property LangVersion=15\n#if true\nclass C {}\n#endif';
  assert.deepEqual(words(source), ['class', 'C', '{', '}']);
  assert.deepEqual(words('class C {}\n#if false\n#:sdk Inactive\n#endif'), ['class', 'C', '{', '}']);
  for (const bad of [
    'using System;\n#:package Example@1.2.3', '#if true\n#:sdk Example\n#endif',
    '#if false\n#else\n#:sdk Example\n#endif', '#if false\n#endif\n#:sdk Example',
  ]) assert.throws(() => tokenize(bad), /Expected #: directive/);
});

test('nested interpolation, quotes, alignment, formatting and escaped braces', () => {
  const text = '$"{{a}} {Get(\"name\", $\"{id}\"),-6:X2} {a /* } */ + 1}"';
  assert.deepEqual(words(text), [text]);
  assert.deepEqual(stringParts(text), [
    '{a} ', { source: 'Get("name", $"{id}")', alignment: -6, format: 'X2' },
    ' ', { source: 'a /* } */ + 1' },
  ]);
  assert.deepEqual(stringParts('@$"Say ""{name}"""'), ['Say "', { source: 'name' }, '"']);
  assert.deepEqual(stringParts('"\\x41\\u00df\\U0001F600\\n"'), ['Aß😀\n']);
  assert.deepEqual(stringParts("'\\''"), ["'"]);
});

test('interpolation recognizes formats and alignment only at the outer expression level', () => {
  assert.deepEqual(stringParts('$"{x // comment, 3\n:N2}"'), [{ source: 'x // comment, 3', format: 'N2' }]);
  assert.deepEqual(stringParts('$"{(global::System.String.Empty)} {x::mm}"'),
    [{ source: '(global::System.String.Empty)' }, ' ', { source: 'x', format: ':mm' }]);
  assert.deepEqual(stringParts('$$"""{{{(flag ? f(1,2) : 0),-5:X2}}}"""'),
    ['{', { source: '(flag ? f(1,2) : 0)', alignment: -5, format: 'X2' }, '}']);
  assert.deepEqual(stringParts('$"{x, Width + 2:000}"'), [{ source: 'x, Width + 2', format: '000' }]);
  assert.deepEqual(stringParts('$@"{x:a\nb}"'), [{ source: 'x', format: 'a\nb' }]);
  for (const bad of ['$$"""{{x:0}a}}"""', '$$"""{{x:"quoted"}}"""', '$"{\n#if true\nx\n#endif\n}"'])
    assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('interpolation retains identifier format characters before alignment, format and closing braces', () => {
  const code = [
    'class C {',
    '  string First(int @class) => $"{class\ufeff,5:X2}";',
    '  string Last(int @true) => $$"""{{true\ufeff  }}""";',
    '  string Nested(int @if) => $"{Read<int,string>(1, $"{if\ufeff:D2}"),-4}";',
    '}',
  ].join('\n');
  const [first,last,nested] = parse(code).classes[0].methods.map(m => m.body.expr.parts[0]);
  assert.equal(first.expr.name, 'class');
  assert.equal(first.alignment, 5);
  assert.equal(first.format, 'X2');
  assert.equal(last.expr.name, 'true');
  assert.deepEqual(nested.expr.types, ['int','string']);
  assert.equal(nested.alignment, -4);
  assert.equal(nested.expr.args[1].parts[0].expr.name, 'if');
  assert.equal(nested.expr.args[1].parts[0].format, 'D2');
});

test('raw strings preserve backslashes and strip multiline indentation', () => {
  assert.deepEqual(stringParts('"""C:\\tmp\\"file" x"""'), ['C:\\tmp\\"file" x']);
  assert.deepEqual(stringParts('$$"""\n    {"a": {{n}}}\n      extra\n    """'),
    ['{"a": ', { source: 'n' }, '}\n  extra']);
});

test('nested raw literals and multiline formats have independent quote, brace and indentation rules', () => {
  const source = [
    'class C {',
    '  string M(int @class) => $$"""',
    '    {"reading":"{{Get<int,string>(1, $"value={@class,5:X2}"),-8:D}}"}',
    '    """;',
    '  string N() => $$"""',
    '   {{F<A,B>("""',
    '    raw"quotes',
    '    """),-2:0;',
    '#}}',
    '   """;',
    '}',
  ].join('\r\n');
  const [outer, nested] = parse(source).classes[0].methods.map(m => m.body.expr.parts);
  assert.equal(outer[0], '{"reading":"');
  assert.equal(outer[2], '"}');
  assert.equal(outer[1].alignment, -8);
  assert.equal(outer[1].format, 'D');
  const inner = outer[1].expr.args[1].parts[1];
  assert.equal(inner.expr.name, 'class');
  assert.equal(inner.alignment, 5);
  assert.equal(inner.format, 'X2');
  assert.equal(nested[1].expr.args[0].value, 'raw"quotes');
  assert.equal(nested[1].format, '0;\r\n#');
});

test('raw strings distinguish empty content lines, interpolation margins and mismatched whitespace', () => {
  for (const margin of ['\u001a', '\ufeff', '\u00a0'])
    assert.deepEqual(stringParts('"""' + margin + '\n' + margin + 'A\n' + margin + '"""'), ['A']);
  assert.deepEqual(stringParts('"""\n\n    """'), ['']);
  assert.deepEqual(stringParts('"""\r\n    a\r\n \r\n    """'), ['a\r\n']);
  assert.deepEqual(stringParts('$$"""\n   a{{b}}\n\n   """'), ['a', { source: 'b' }, '\n']);
  assert.deepEqual(stringParts('$"""a{1+\n2}b"""'), ['a', { source: '1+\n2' }, 'b']);
  for (const bad of [
    '"""\n"""', '"""a\nb"""', '"""\na"""', '"""a""""', '"""\n    a\n\t\n    """',
    '$$"""\n   a\n {{x}}\n   """',
  ]) assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('formats decode standard and verbatim escapes without accepting escaped braces', () => {
  assert.deepEqual(stringParts('$"{x:\\x41}"'), [{ source: 'x', format: 'A' }]);
  assert.deepEqual(stringParts('$@"{x:""abc""}"'), [{ source: 'x', format: '"abc"' }]);
  for (const bad of ['$"\\u007b"', '$"{x:\\u007b}"', '$"{x:0\n}"', '$"{(a]}"'])
    assert.throws(() => tokenize(bad), SyntaxError, bad);
});

test('malformed literals and excessive nesting stop with syntax errors', () => {
  for (const bad of ['"\\j"', '/*', "'ab'", '"\\UFFFFFFFF"', '$"{}"', '$"{x"', '"a\nb"', '$"{'.repeat(140)]) {
    assert.throws(() => tokenize(bad), SyntaxError);
  }
  assert.throws(() => tokenize(' '.repeat(1_000_001)), /length limit/);
  assert.throws(() => tokenize(';'.repeat(100_001)), /Token limit/);
});

// Roslyn's SourceSpan.Start counts UTF-16 code units within the original file.
function errorAt(source, position) {
  const index = typeof position === 'number' ? position : source.lastIndexOf(position);
  assert.ok(index >= 0);
  assert.throws(() => parse(source), error =>
    error instanceof SyntaxError && error.message.endsWith(' at offset ' + index), source);
}

test('diagnostics point to the invalid directive argument, including in an inactive branch', () => {
  errorAt('// 💡\r\n#if ALPHA && (B == )\r\n#endif', ')');
  errorAt('#if OK\n#elif Δ && // missing operand\n#endif', '\n#endif');
  errorAt('#if false\n#define FEATURE extra\n#endif', 'extra');
  errorAt('#if true\n#else unexpected\n#endif', 'unexpected');
  errorAt('#nullable enable annotations extra', 'extra');
  errorAt('#line (2,1) - (1,1) "generated.cs"', '(1,1)');
  errorAt('#line (1,1) - (2,1) 0 "generated.cs"', '0');
  errorAt('#error message // keep this text', 'message');
  errorAt('#if false\n#   invalid\n#endif', 'invalid');
  errorAt('# \tregionα\n#endregion', 'regionα');
  errorAt('#  \\u0069f true\n#endif', '\\u0069f');
  errorAt('#  123', 0);
});

test('invalid identifier escapes report their original position even after earlier normalization', () => {
  const start = 'class C { int ';
  errorAt(start + '@a\\u00df\\u005C; }', '\\u005C');
  errorAt(start + 'a\\U00000061\\u0040; }', '\\u0040');
  errorAt(start + 'a\u200d\\u0301\\u0020; }', '\\u0020');
  errorAt(start + 'a\\u00df𝒜; }', '𝒜');
  errorAt(start + 'a\\u00df\\U0001d49c; }', '\\U0001d49c');
  errorAt(start + '@\\u0031x; }', '@');
  errorAt('class C { string M() => $$"""\r\n  💡 {{F<G,H>($"nested {n\\u0061\\u0020}")}}\r\n  """; }', '\\u0020');
});

test('line span diagnostics locate malformed coordinates, separators and paths', () => {
  const prefix = '// 💡\r\n#line ';
  errorAt(prefix + '(1,column)-(2,2) "f"', 'column');
  errorAt(prefix + '(1 7)-(2,2) "f"', '7');
  errorAt(prefix + '(1,2) (2,3) "f"', '(2,3)');
  errorAt(prefix + '(1,2)-(2,3)42 "f"', '42');
  errorAt(prefix + '(1,2)-(2,3) 42"f"', '"f"');
  errorAt(prefix + '(1,2)-(2,3) 42 "unterminated', '"unterminated');
  errorAt(prefix + '(1,2)-(2,3) 42 "a//b" extra', 'extra');
  errorAt(prefix + '(2,2)-(1,1) 0 "f"', '(1,1)');
  errorAt(prefix + '(1,2)-(2,3) // missing path\r\nclass C {}', '\r\nclass');
  errorAt(prefix + 'defaultx', 'defaultx');
  assert.deepEqual(words(prefix + '(1,2)-(2,3) 42 "a//b"// comment\nclass C {}'),
    ['class','C','{','}']);
});

test('errors in nested interpolation expressions, alignments and raw text use absolute source offsets', () => {
  const start = 'class C { string M() => ';
  errorAt(start + '$"💡 {x +   :N2}"; }', ':N2');
  errorAt(start + '$"value={x +,4:N2}"; }', ',4');
  errorAt(start + '$"value={x, width + :N2}"; }', ':N2');
  errorAt(start + '$"value={   }"; }', '}"');
  errorAt(start + '$"value={x + \\z}"; }', '\\z');
  errorAt(start + '$"prefix {$"nested {x + }"}"; }', '}"}');
  errorAt(start + '$$"""\r\n   ok{{a}}\r\n   {{f(1) + }}\r\n   """; }', '}}');
  errorAt(start + '$$"""\n   ok{{a +\n 2}}\n  x\n   """; }', '  x');
  errorAt(start + '"""\n    first\n \tx\n    """; }', ' \tx');
  errorAt(start + '"""\n text"""; }', '"""');
});

test('a trailing literal width cannot hide a second interpolation alignment', () => {
  const start = 'class C { string M() => ';
  errorAt(start + '$"{1,5,6}"; }', '5,6');
  errorAt(start + '$@"{1,Width,0:X2}"; }', 'Width');
  errorAt(start + '$$"""{{F<A,B>(),5,-6}}"""; }', '5,-6');
  const valid = start + '$"{F<A,B>(),-2:X2}"; }';
  const [part] = parse(valid).classes[0].methods[0].body.expr.parts;
  assert.deepEqual(part.expr.types, ['A','B']);
  assert.equal(part.alignment, -2);
  assert.equal(part.format, 'X2');
});

test('interpolation widths follow the integer parser beyond safe JS integers', () => {
  const start = 'class C { string M() => ';
  const literal = '$"{Get<A,B>(),18446744073709551615:X2}"';
  const [part] = parse(start + literal + '; }').classes[0].methods[0].body.expr.parts;
  assert.deepEqual(part.expr.types, ['A','B']);
  assert.equal(part.alignment.value, 18446744073709551615n);
  assert.equal(part.alignment.numericType, 'ulong');
  assert.equal(part.format, 'X2');
  assert.deepEqual(stringParts('$"{x,0}"'), [{source:'x', alignment:0}]);
  errorAt(start + '$"{x,-18446744073709551616:D}"; }', '18446744073709551616');
  errorAt(start + '$$"""{{x,18446744073709551616}}"""; }', '18446744073709551616');
  errorAt(start + '$"{F<int,string>(1,$"{x,18446744073709551616}")}"; }', '18446744073709551616');
});

test('raw delimiter and multiline format errors identify the affected span', () => {
  const start = 'class C { string M() => ';
  for (const literal of ['"""unfinished', '"""\r\n text\r\n', '$$"""prefix {{x}}']) {
    const source = start + literal;
    errorAt(source, source.length);
  }
  errorAt(start + '$$"""prefix {{x} text"""; }', '{{x');
  errorAt(start + '$$"""prefix {{{x} text"""; }', '{{{x');
  errorAt(start + '$$$"""{{{x:0}} text"""; }', '{{{x');
  errorAt(start + '$$"""prefix {{x:"quoted"}}"""; }', '{{x');
  errorAt(start + '$"prefix {x,5:0\r\n1}"; }', ':0');
});
