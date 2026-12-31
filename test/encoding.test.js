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

function fixture(t,body,options) {
  const instance = new CSharpInterpreter(options).create('using System; class Sample {'+body+'}','Sample');
  t.after(()=>instance.dispose());
  return instance;
}

test('Base64 offset, CRLF formatting, character arrays and typed decoded bytes',t=>{
  const sample = fixture(t,`
    string Lines(byte[] source) => Convert.ToBase64String(source, 1, 58, Base64FormattingOptions.InsertLineBreaks);
    string Slice() {
      char[] destination = new char[6];
      int count = Convert.ToBase64CharArray(new byte[] {4,65,66,2},1,2,destination,1);
      var decoded = Convert.FromBase64CharArray(destination,1,count);
      return count + ":" + Convert.ToHexString(decoded) + ":" + Convert.ToBase64String(decoded);
    }
    bool Valid() => Convert.FromBase64String(" YQ== ").GetType() == typeof(byte[]);
  `);
  assert.equal(sample.invoke('Lines',Array(59).fill(0)),'A'.repeat(76)+'\r\nAA==');
  assert.equal(sample.invoke('Slice'),'4:4142:QUI=');
  assert.equal(sample.invoke('Valid'),true);
});

test('Try codecs support managed span slices and reset out counts on failure',t=>{
  const sample = fixture(t,`
    bool Check() {
      Span<byte> data = stackalloc byte[5];
      Span<char> text = stackalloc char[6];
      if (!Convert.TryFromBase64String("AP8B",data.Slice(1),out int length) || length != 3) return false;
      if (!Convert.TryToBase64Chars(data.Slice(1,3),text,out int n) || n != 4) return false;
      if (!Convert.TryFromBase64Chars(text.Slice(0,n),data,out int count) || count != 3) return false;
      if (Convert.TryFromBase64String("bad",data,out count) || count != 0) return false;
      if (Convert.TryToHexString(data,text,out n) || n != 0) return false;
      return Convert.TryToHexStringLower(data.Slice(0,3),text,out n)
        && n == 6 && text[2] == 'f' && Convert.FromHexString(text)[1] == 255;
    }
  `);
  assert.equal(sample.invoke('Check'),true);
});

test('BitConverter spans, character codes, byte ranges and floating-point bit patterns',t=>{
  const sample = fixture(t,`
    string Render() {
      Span<byte> bytes = stackalloc byte[5];
      if (!BitConverter.TryWriteBytes(bytes.Slice(1),0x1234ABCD)) return "";
      if (BitConverter.TryWriteBytes(bytes,1L)) return "";
      return BitConverter.ToString(bytes.ToArray(),1,4);
    }
    bool Check() => BitConverter.ToChar(BitConverter.GetBytes('Ω'),0) == 'Ω'
      && BitConverter.SingleToUInt32Bits(-1f) == 0xBF800000U
      && BitConverter.Int32BitsToSingle(1065353216) == 1f
      && BitConverter.DoubleToUInt64Bits(-1.0) == 0xBFF0000000000000UL
      && BitConverter.Int64BitsToDouble(4607182418800017408L) == 1.0;
  `);
  assert.equal(sample.invoke('Render'),'CD-AB-34-12');
  assert.equal(sample.invoke('Check'),true);
});

test('byte encoders reject accessors and charge work against the step budget',t=>{
  const sample = fixture(t,'string Encode(byte[] b) => BitConverter.ToString(b);',{maxSteps:50});
  let touched = false;
  const data = Object.defineProperty([],0,{get(){ touched=true; return 42; }});
  assert.throws(()=>sample.invoke('Encode',data),/Expected a byte/);
  assert.equal(touched,false);
  assert.throws(()=>sample.invoke('Encode',Array(100).fill(1)),/limit/i);
});
