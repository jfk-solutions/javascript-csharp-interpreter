import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {CSharpInterpreter} from '../src/index.js';

const source = `
  using System;
  using System.IO;
  using System.Security.Cryptography;
  class Probe {
    public byte[] Static(byte[] input) => SHA256.HashData(input);
    public byte[] Compute(byte[] input) {
      using var sha = SHA256.Create();
      return sha.ComputeHash(input);
    }
    public byte[] Slice(byte[] input, int offset, int count) {
      using var sha = SHA256.Create();
      return sha.ComputeHash(input, offset, count);
    }
    public byte[] Stream(byte[] input, int offset, bool useStatic) {
      using var stream = new MemoryStream(input);
      stream.Position = offset;
      using var sha = SHA256.Create();
      var digest = useStatic ? SHA256.HashData(stream) : sha.ComputeHash(stream);
      if (stream.Position != stream.Length || stream.ReadByte() != -1) return null;
      return digest;
    }
    public byte[] Snapshot(byte[] input) {
      using var sha = SHA256.Create();
      if (sha.Hash != null) return null;
      var result = sha.ComputeHash(input);
      result[0] = (byte)(result[0] ^ 1);
      var copy = sha.Hash;
      copy[1] = (byte)(copy[1] ^ 1);
      return sha.Hash;
    }
    public bool Disposed(byte[] input) {
      var sha = SHA256.Create();
      sha.ComputeHash(input);
      sha.Dispose();
      sha.Dispose();
      try { sha.ComputeHash(input); return false; }
      catch (ObjectDisposedException) { }
      try { var last = sha.Hash; return false; }
      catch (ObjectDisposedException) { return true; }
    }
  }`;

async function probe(t,options) {
  const script = await new CSharpInterpreter(options).createAsync(source,'Probe');
  t.after(()=>script.dispose());
  return script;
}
const sample = length=>Array.from({length},(_,i)=>(i * 37 + 11) & 255);
const digest = input=>[...createHash('sha256').update(Uint8Array.from(input)).digest()];

test('destination checks preserve stream position and TryHashData reports bytes written',async t=>{
  const script=await new CSharpInterpreter().createAsync(`
    using System;
    using System.IO;
    using System.Security.Cryptography;
    class Probe {
      public long Position() {
        using var s = new MemoryStream(new byte[] {1,2,3});
        s.Position = 1;
        try { SHA512.HashData(s,new byte[1]); }
        catch (ArgumentException) { return s.Position; }
        return -1;
      }
      public byte[] Try(int size) {
        var buffer = new byte[size];
        var data = new byte[] {1,2,3};
        bool ok = SHA256.TryHashData(data,buffer,out int written);
        return written == (ok ? 32 : 0) ? buffer : null;
      }
    }`,'Probe');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Position'),1);
  assert.deepEqual(script.invoke('Try',32),digest([1,2,3]));
  assert.deepEqual(script.invoke('Try',1),[0]);
});

test('SHA256.ComputeHash and HashData match Node for byte arrays and selected ranges',async t=>{
  const script = await probe(t);
  for (const length of [0,1,55,56,63,64,65,257]) {
    const bytes = sample(length), expected = digest(bytes);
    assert.deepEqual(script.invoke('Static',bytes),expected);
    assert.deepEqual(script.invoke('Compute',bytes),expected);
    assert.deepEqual(script.invoke('Slice',[255,0,...bytes,42],2,length),expected);
    assert.deepEqual(bytes,sample(length));
  }
});

test('SHA256 stream overloads consume only the remaining bytes and leave the stream open',async t=>{
  const script = await probe(t);
  const input = sample(4113);
  for (const offset of [7,input.length]) {
    const expected = digest(input.slice(offset));
    for (const useStatic of [false,true])
      assert.deepEqual(script.invoke('Stream',input,offset,useStatic),expected);
  }
});

test('SHA256.Hash is a defensive copy and disposed instances reject further access',async t=>{
  const script = await probe(t);
  const input = sample(31);
  assert.deepEqual(script.invoke('Snapshot',input),digest(input));
  assert.equal(script.invoke('Disposed',input),true);
});

test('SHA256 charges large byte inputs to the script step budget',async t=>{
  const script = await probe(t,{maxSteps:80});
  const input = sample(16384);
  for (const method of ['Static','Compute'])
    assert.throws(()=>script.invoke(method,input),/Step limit exceeded/);
});

for (const bits of [256,384,512]) {
  const algorithm = 'SHA'+bits;
  test(algorithm+' sizes, virtual FileStream consumption and destination spans match Node',async t=>{
    const bytes = Uint8Array.from(sample(311));
    const engine = new CSharpInterpreter({virtualFiles:[['/input.bin',bytes]]});
    const script = await engine.createAsync(`
      using System;
      using System.IO;
      using System.Security.Cryptography;
      class Probe {
        public int[] Sizes() {
          using var sha = ${algorithm}.Create();
          return new int[] { sha.HashSize, ${algorithm}.HashSizeInBits, ${algorithm}.HashSizeInBytes };
        }
        public byte[] FromFile(bool useStatic) {
          using var file = new FileStream("/input.bin", FileMode.Open, FileAccess.Read);
          file.Position = 13;
          using var sha = ${algorithm}.Create();
          var hash = useStatic ? ${algorithm}.HashData(file) : sha.ComputeHash(file);
          return file.CanRead && file.Position == file.Length ? hash : null;
        }
        public byte[] IntoSpan(byte[] input) {
          int size = ${algorithm}.HashSizeInBytes;
          Span<byte> output = stackalloc byte[size + 2];
          output.Fill(97);
          int count = ${algorithm}.HashData(input, output.Slice(1, size));
          return count == size ? output.ToArray() : null;
        }
        public bool ShortBuffer(byte[] input) {
          var output = new byte[] { 17 };
          try { ${algorithm}.HashData(input, output); return false; }
          catch (ArgumentException) { return output[0] == 17; }
        }
      }`, 'Probe');
    t.after(()=>script.dispose());
    const expected = [...createHash(algorithm.toLowerCase()).update(bytes.subarray(13)).digest()];
    assert.deepEqual(script.invoke('Sizes'),[bits,bits,bits/8]);
    for (const useStatic of [false,true]) assert.deepEqual(script.invoke('FromFile',useStatic),expected);
    const input = [...bytes.subarray(13)];
    assert.deepEqual(script.invoke('IntoSpan',input),[97,...expected,97]);
    assert.equal(script.invoke('ShortBuffer',input),true);
  });
}
