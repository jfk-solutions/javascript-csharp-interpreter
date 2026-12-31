import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { binaryReader } from '../src/clr/binary-reader.js';
import { memoryStream } from '../src/clr/memory-stream.js';
import { encodings } from '../src/clr/encoding.js';

function fixture(context = {}) {
  const { classes:{ MemoryStream } } = memoryStream(context);
  return { MemoryStream, BinaryReader:binaryReader(context) };
}
const thrown = name => error => error.value?.Name === name;

test('BinaryReader rejects invalid decimal flags and oversized 64-bit prefixes',()=>{
  const { MemoryStream, BinaryReader } = fixture();
  for (const flags of [[1,0,0,0],[0,0,29,0],[0,0,0,1]]) {
    const reader = BinaryReader(MemoryStream([...Array(12).fill(0),...flags]));
    assert.throws(()=>reader.ReadDecimal(),thrown('IOException'));
  }
  const reader = BinaryReader(MemoryStream([...Array(9).fill(128),2]));
  assert.throws(()=>reader.Read7BitEncodedInt64(),thrown('FormatException'));
});

test('BinaryReader reads little-endian primitives without rounding 64-bit values',()=>{
  const { MemoryStream, BinaryReader } = fixture();
  const data = [
    1,255,255, 0x34,0x12, 0xff,0xff,
    0x78,0x56,0x34,0x12, 0,0,0,128,
    255,255,255,255,255,255,255,255, 0,0,0,0,0,0,0,128,
    0,0,128,63, 0,0,0,0,0,0,4,64
  ];
  const reader = BinaryReader(MemoryStream(data));
  assert.equal(reader.ReadBoolean(),true);
  assert.equal(reader.ReadByte(),255);
  assert.equal(reader.ReadSByte(),-1);
  assert.equal(reader.ReadUInt16(),0x1234);
  assert.equal(reader.ReadInt16(),-1);
  assert.equal(reader.ReadUInt32(),0x12345678);
  assert.equal(reader.ReadInt32(),-2147483648);
  assert.equal(reader.ReadUInt64(),18446744073709551615n);
  assert.equal(reader.ReadInt64(),-9223372036854775808n);
  assert.equal(reader.ReadSingle(),1);
  assert.equal(reader.ReadDouble(),2.5);
  assert.equal(reader.BaseStream.Position,data.length);
  assert.throws(()=>reader.ReadByte(),thrown('EndOfStreamException'));
});

test('short reads consume available bytes and strict reads throw at EOF',()=>{
  const { MemoryStream, BinaryReader } = fixture();
  const stream = MemoryStream([1,2,3]);
  const reader = BinaryReader(stream);
  const buffer = [9,9,9,9,9];
  assert.throws(()=>reader.Read(buffer,3,3),thrown('ArgumentException'));
  assert.throws(()=>reader.ReadBytes(-1),thrown('ArgumentOutOfRangeException'));
  assert.equal(stream.Position,0);
  assert.equal(reader.Read(buffer,1,4),3);
  assert.deepEqual(buffer,[9,1,2,3,9]);
  assert.equal(reader.Read(buffer,0,1),0);
  stream.Position = 1;
  assert.deepEqual(reader.ReadBytes(2147483647),[2,3]);
  assert.deepEqual(reader.ReadBytes(1),[]);
  stream.Position = 0;
  assert.throws(()=>reader.ReadUInt32(),thrown('EndOfStreamException'));
  assert.equal(stream.Position,3);
});

test('PeekChar restores the byte cursor across variable-width and fixed-width encodings',()=>{
  const { MemoryStream, BinaryReader } = fixture();
  const { UTF8, Unicode, BigEndianUnicode, ASCII, Latin1 } = encodings();
  for (const codec of [UTF8, Unicode, BigEndianUnicode, ASCII, Latin1]) {
    const data = codec.GetBytes('é');
    const reader = BinaryReader(MemoryStream([...data,255]),codec);
    const expected = codec === ASCII ? '?' : 'é';
    assert.equal(reader.PeekChar(),expected.charCodeAt(0));
    assert.equal(reader.BaseStream.Position,0);
    assert.equal(reader.ReadChar(),expected);
    assert.equal(reader.ReadByte(),255);
    assert.equal(reader.Read(),-1);
    assert.equal(reader.PeekChar(),-1);
    assert.throws(()=>reader.ReadChar(),thrown('EndOfStreamException'));
  }
});

test('length-prefixed strings use byte counts and reject invalid 7-bit prefixes',()=>{
  const { MemoryStream, BinaryReader } = fixture();
  const reader = BinaryReader(MemoryStream([2,195,169,128,1,...new Array(128).fill(65),0]));
  assert.equal(reader.ReadString(),'é');
  assert.equal(reader.ReadString(),'A'.repeat(128));
  assert.equal(reader.ReadString(),'');
  assert.throws(()=>BinaryReader(MemoryStream([2,65])).ReadString(),thrown('EndOfStreamException'));
  assert.throws(()=>BinaryReader(MemoryStream([255,255,255,255,16])).ReadString(),thrown('FormatException'));
  assert.throws(()=>BinaryReader(MemoryStream([255,255,255,255,15])).ReadString(),thrown('IOException'));
});

test('BinaryReader rejects foreign streams and preserves caller ownership with leaveOpen',()=>{
  const { MemoryStream, BinaryReader } = fixture();
  let reads = 0;
  assert.throws(()=>BinaryReader({get Read() { reads++; }}),TypeError);
  assert.equal(reads,0);
  assert.throws(()=>BinaryReader(fixture().MemoryStream([1])),TypeError);
  const stream = MemoryStream([6,7]);
  const reader = BinaryReader(stream,encodings().UTF8,true);
  assert.equal(reader.ReadByte(),6);
  reader.Dispose();
  reader.Close();
  assert.throws(()=>reader.ReadByte(),thrown('ObjectDisposedException'));
  assert.equal(stream.ReadByte(),7);
  BinaryReader(stream).Close();
  assert.equal(stream.CanRead,false);
});

test('interpreted BinaryReader retains primitive types and catchable EOF',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.IO;
    using System.Text;
    class Test {
      string Run() {
        using var stream = new MemoryStream(new byte[] { 1, 2, 255, 255, 255, 255, 65 });
        using var reader = new BinaryReader(stream, Encoding.ASCII, true);
        var value = reader.ReadUInt16();
        var number = reader.ReadUInt32();
        int next = reader.PeekChar();
        var tail = reader.ReadBytes(2);
        try { reader.ReadByte(); }
        catch (EndOfStreamException) {
          return $"{value.GetType().Name}/{value}/{number}/{next}/{tail[0]}/{reader.BaseStream.Position}";
        }
        return "unexpected";
      }
    }`);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'UInt16/513/4294967295/65/65/7');
});
