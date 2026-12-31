import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { text } from '../src/clr/text.js';

const { globals: { Encoding } } = text();

test('encoding code pages, names and BOMs agree with the static instances', () => {
  for (const [encoding, codePage, name, preamble] of [
    [Encoding.UTF8, 65001, 'utf-8', [239,187,191]],
    [Encoding.Unicode, 1200, 'utf-16', [255,254]],
    [Encoding.BigEndianUnicode, 1201, 'utf-16BE', [254,255]],
    [Encoding.ASCII, 20127, 'us-ascii', []],
    [Encoding.Latin1, 28591, 'iso-8859-1', []]
  ]) {
    assert.equal(encoding.CodePage, codePage);
    assert.equal(encoding.WebName, name);
    assert.equal(encoding.IsSingleByte, !preamble.length);
    assert.equal(Encoding.GetEncoding(codePage), encoding);
    assert.equal(Encoding.GetEncoding(name.toUpperCase()), encoding);
    assert.deepEqual(encoding.GetPreamble(), preamble);
    assert.deepEqual(encoding.GetBytes(''), []);
    assert.equal(encoding.GetString(preamble), preamble.length ? '\ufeff' : '');
  }
  Encoding.UTF8.GetPreamble()[0] = 0;
  assert.deepEqual(Encoding.UTF8.GetPreamble(), [239,187,191]);
  assert.throws(() => Encoding.GetEncoding(42), /Unsupported encoding/);
  assert.throws(() => Encoding.GetEncoding('constructor'), /Unsupported encoding/);
});

test('character ranges count UTF-16 code units, including a split surrogate pair', () => {
  const chars = 'x😀y'.split('');
  assert.deepEqual(Encoding.UTF8.GetBytes(chars, 1, 2), [240,159,152,128]);
  assert.equal(Encoding.UTF8.GetByteCount(chars, 1, 2), 4);
  assert.deepEqual(Encoding.UTF8.GetBytes(chars, 1, 1), [239,191,189]);
  assert.equal(Encoding.UTF8.GetString([0,239,187,191,65,66], 1, 4), '\ufeffA');
  assert.throws(() => Encoding.UTF8.GetBytes(['ab']), TypeError);
  assert.throws(() => Encoding.UTF8.GetByteCount(new Array(2)), RangeError);
});

test('destination overloads validate ranges before modifying buffers', () => {
  const bytes = new Uint8Array([1,2,3]);
  assert.throws(() => Encoding.UTF8.GetBytes('ä', 0, 1, bytes, 2), RangeError);
  assert.deepEqual([...bytes], [1,2,3]);
  assert.equal(Encoding.UTF8.GetBytes('ä', 0, 1, bytes, 1), 2);
  assert.deepEqual([...bytes], [1,195,164]);
  const chars = ['!'];
  assert.throws(() => Encoding.UTF8.GetChars(bytes, 1, 2, chars, 1), RangeError);
  assert.deepEqual(chars, ['!']);
  assert.equal(Encoding.UTF8.GetChars(bytes, 3, 0, chars, 1), 0);
  assert.equal(Encoding.UTF8.GetChars(bytes, 1, 2, chars, 0), 1);
  assert.deepEqual(chars, ['ä']);
});

test('byte counts charge the selected range to the execution budget', () => {
  let remaining = 3;
  const { globals: { Encoding } } = text({tick() {
    if (--remaining < 0) throw new RangeError('budget');
  }});
  assert.equal(Encoding.Unicode.GetByteCount('large', 1, 3), 6);
  assert.throws(() => Encoding.UTF8.GetByteCount('x'), /budget/);
});

test('script overloads use typed arrays and round-trip slices into caller buffers', async () => {
  const instance = await new CSharpInterpreter().createAsync(
    'using System.Text; class T { string Run() {' +
    'var enc = Encoding.GetEncoding("UTF-8");' +
    'var bytes = new byte[8]; var chars = new char[4];' +
    'int n = enc.GetBytes("a😀b".ToCharArray(), 1, 2, bytes, 2);' +
    'int m = enc.GetChars(bytes, 2, n, chars, 1);' +
    'return enc.GetString(enc.GetBytes(chars, 1, m)) + ":" + n + ":" + m + ":" +' +
    'enc.GetPreamble().GetType().Name + ":" + enc.GetChars(bytes).GetType().Name;' +
    '} }', 'T');
  assert.equal(instance.invoke('Run'), '😀:4:2:Byte[]:Char[]');
});
