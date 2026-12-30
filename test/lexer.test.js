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
    { text: 'aß', index: 0 }, { text: ';', index: 7 }, { text: '', index: 8 },
  ]);
  assert.throws(() => tokenize('\\u0020'), SyntaxError);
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

test('malformed literals and excessive nesting stop with syntax errors', () => {
  for (const bad of ['"\\j"', '/*', "'ab'", '"\\UFFFFFFFF"', '$"{}"', '$"{x"', '"a\nb"', '$"{'.repeat(140)]) {
    assert.throws(() => tokenize(bad), SyntaxError);
  }
  assert.throws(() => tokenize(' '.repeat(1_000_001)), /length limit/);
  assert.throws(() => tokenize(';'.repeat(100_001)), /Token limit/);
});
