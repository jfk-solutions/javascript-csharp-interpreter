import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, stringParts } from '../src/language/lexer.js';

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

test('escaped keywords stay identifiers and format controls do not change their value', () => {
  assert.deepEqual(words('\\u0069f \\u0061sync @\\u0063lass a\u200cb'),
    ['@if', '@async', '@class', '@ab']);
  assert.deepEqual(words('// comment\u0085x\u2028// comment\u2029y'), ['x', 'y']);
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

test('directive placement, balancing and skipped conditional syntax are validated', () => {
  for (const bad of [
    'code #region A\n#endregion', '#region a', '#endregion', '#define true', '#define @class',
    '#define A B', 'code\n#define B', '#if false\n#region A\n#endif', '#if true\n#elif ||\n#endif',
    '#if false\n#if ||\n#endif\n#endif', '#if true\n#else x\n#endif', '#if false\n#invalid\n#endif',
  ]) assert.throws(() => tokenize(bad), SyntaxError, bad);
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

test('raw strings preserve backslashes and strip multiline indentation', () => {
  assert.deepEqual(stringParts('"""C:\\tmp\\"file" x"""'), ['C:\\tmp\\"file" x']);
  assert.deepEqual(stringParts('$$"""\n    {"a": {{n}}}\n      extra\n    """'),
    ['{"a": ', { source: 'n' }, '}\n  extra']);
});

test('raw strings distinguish empty content lines, interpolation margins and mismatched whitespace', () => {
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
