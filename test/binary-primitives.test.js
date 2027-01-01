import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { binaryPrimitives } from '../src/clr/binary-primitives.js';

test('BinaryPrimitives reads and writes exact endian encodings across numeric widths',()=>{
  const {globals:{BinaryPrimitives:B}} = binaryPrimitives({tick(){}});
  for (const [type,value,hex] of [
    ['Int16',-2,'fffe'], ['UInt16',65535,'ffff'],
    ['Int32',-2147483648,'80000000'], ['UInt32',0xfedcba98,'fedcba98'],
    ['Int64',-9223372036854775808n,'8000000000000000'], ['UInt64',0xffeeddccbbaa9988n,'ffeeddccbbaa9988'],
    ['Single',1.5,'3fc00000'], ['Double',-2.5,'c004000000000000']
  ]) for (const order of ['LittleEndian','BigEndian']) {
    const bytes = Uint8Array.from(Buffer.from(hex,'hex'));
    if (order==='LittleEndian') bytes.reverse();
    const target = new Uint8Array(bytes.length+1);
    B['Write'+type+order](target,value);
    assert.deepEqual(target.subarray(0,-1),bytes);
    assert.equal(B['Read'+type+order](target),value);
    assert.equal(B['TryWrite'+type+order](target,value),true);
    assert.equal(B['TryWrite'+type+order](target.subarray(2),value),false);
  }
});

test('managed byte spans preserve typed reads, out variables and scalar overload selection',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Buffers.Binary;
    class Probe {
      string Run() {
        Span<byte> data = stackalloc byte[12];
        BinaryPrimitives.WriteUInt64BigEndian(data.Slice(2), 0xFFEEDDCCBBAA9988UL);
        ReadOnlySpan<byte> slice = data.Slice(2,8);
        var first = BinaryPrimitives.ReadUInt16BigEndian(slice);
        if (!BinaryPrimitives.TryReadUInt64BigEndian(slice,out var whole)) return "missing";
        var swap = BinaryPrimitives.ReverseEndianness(first);
        return $"{first.GetType().Name}/{swap.GetType().Name}/{swap:X4}/{whole.GetType().Name}/{whole:X16}";
      }
      bool Floats() {
        byte[] data = new byte[12];
        return BinaryPrimitives.TryWriteSingleBigEndian(data,1.5f)
          && BinaryPrimitives.TryWriteDoubleLittleEndian(data.AsSpan(4),-2.5)
          && BinaryPrimitives.TryReadSingleBigEndian(data,out var a) && a.GetType()==typeof(float) && a==1.5f
          && BinaryPrimitives.ReadDoubleLittleEndian(data.AsSpan(4))==-2.5;
      }
      string Reverse() {
        ushort[] words = { 0x1234, 0x5678, 0xabcd, 0 };
        BinaryPrimitives.ReverseEndianness(words.AsSpan(0,3), words.AsSpan(1));
        return $"{words[0]:X4}/{words[1]:X4}/{words[2]:X4}/{words[3]:X4}";
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'UInt16/UInt16/EEFF/UInt64/FFEEDDCCBBAA9988');
  assert.equal(app.invoke('Floats'),true);
  assert.equal(app.invoke('Reverse'),'1234/3412/7856/CDAB');
});

test('short buffers leave bytes unchanged and reset typed outputs',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Buffers.Binary;
    class Probe {
      bool Run() {
        byte[] data = {1,2};
        if (BinaryPrimitives.TryWriteUInt32BigEndian(data,42) || data[0]!=1 || data[1]!=2) return false;
        if (BinaryPrimitives.TryReadInt64LittleEndian(data,out var x) || x!=0 || x.GetType()!=typeof(long)) return false;
        try { BinaryPrimitives.ReadDoubleLittleEndian(data); return false; }
        catch (ArgumentOutOfRangeException) {}
        try { BinaryPrimitives.WriteSingleBigEndian(data,1.5f); return false; }
        catch (ArgumentOutOfRangeException) { return true; }
      }
      void ReadOnly() {
        ReadOnlySpan<byte> data = stackalloc byte[8];
        BinaryPrimitives.WriteUInt16BigEndian(data,42);
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),true);
  assert.throws(()=>app.invoke('ReadOnly'),/writable span/);
});

test('binary operations reject host accessors and forged references without invoking them',()=>{
  let touched = false;
  const touch = ()=>{touched=true;};
  const {globals:{BinaryPrimitives:B}} = binaryPrimitives({tick(){}});
  const input = Object.defineProperty([42,0],1,{get:touch,set:touch});
  assert.throws(()=>B.ReadInt16BigEndian(input),TypeError);
  assert.throws(()=>B.WriteInt16LittleEndian(input,0),TypeError);
  assert.equal(input[0],42);
  assert.throws(()=>B.WriteUInt64BigEndian(new Uint8Array(8),{valueOf:touch}),TypeError);
  assert.throws(()=>B.TryReadInt16BigEndian([1,2],{set:touch}),TypeError);
  const typed = Object.defineProperty(new Uint8Array([0,5]),'length',{get:touch});
  assert.equal(B.ReadUInt16BigEndian(typed),5);
  assert.equal(touched,false);
});

test('span reversal charges per element before storing any results',async t=>{
  const instance = await new CSharpInterpreter({maxSteps:100}).createAsync(`
    using System.Buffers.Binary;
    class Probe {
      void Reverse(int[] source, int[] destination) =>
        BinaryPrimitives.ReverseEndianness(source,destination);
    }`,'Probe');
  t.after(()=>instance.dispose());
  const values = Array(256).fill(3), target = Array(256).fill(1);
  assert.throws(()=>instance.invoke('Reverse',values,target),/Step limit/);
  assert.deepEqual(target,Array(256).fill(1));
});
