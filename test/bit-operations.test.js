import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

async function sample(t,body,globals) {
  const engine = new CSharpInterpreter({globals});
  const app = await engine.createAsync('using System.Numerics; class App {'+body+'}');
  t.after(()=>app.dispose());
  return app;
}

test('BitOperations loads on demand and preserves small UInt64 arguments',async t=>{
  const source = 'class App { int Run()=>System.Numerics.BitOperations.LeadingZeroCount(1UL); }';
  const engine = new CSharpInterpreter();
  const sync = engine.create(source);
  t.after(()=>sync.dispose());
  assert.throws(()=>sync.invoke('Run'),/Unavailable/);
  const qualified = await engine.createAsync(source);
  t.after(()=>qualified.dispose());
  assert.equal(qualified.invoke('Run'),63);
  const app = await sample(t,`
    bool Zero() => BitOperations.LeadingZeroCount(0U)==32 && BitOperations.TrailingZeroCount(0L)==64 &&
      BitOperations.Log2(0U)==0 && !BitOperations.IsPow2(0UL) && BitOperations.RoundUpToPowerOf2(0U)==0U;
    bool Signed() => BitOperations.TrailingZeroCount(-8)==3 && BitOperations.TrailingZeroCount(long.MinValue)==63 &&
      !BitOperations.IsPow2(int.MinValue) && BitOperations.IsPow2(16L);
    bool Wide() => BitOperations.PopCount(ulong.MaxValue)==64 && BitOperations.PopCount(uint.MaxValue)==32 &&
      BitOperations.Log2(ulong.MaxValue)==63 && BitOperations.LeadingZeroCount(0x8000000000000000UL)==0 &&
      BitOperations.IsPow2(0x8000000000000000UL);
    bool Native() {
      nuint n = 1;
      return BitOperations.LeadingZeroCount(n)==63 && BitOperations.RotateLeft(n,1).GetType()==typeof(nuint);
    }
  `);
  for (const name of ['Zero','Signed','Wide','Native']) assert.equal(app.invoke(name),true,name);
});

test('rotations mask signed offsets and round-up wraps past the highest bit',async t=>{
  const app = await sample(t,`
    uint Right() => BitOperations.RotateLeft(1U,-33);
    ulong Left() => BitOperations.RotateRight(1UL,-63);
    ulong Same() => BitOperations.RotateRight(0xFEDCBA9876543210UL,128);
    ulong Round() => BitOperations.RoundUpToPowerOf2(0x4000000000000001UL);
    bool Overflow() => BitOperations.RoundUpToPowerOf2(0x80000001U)==0U &&
      BitOperations.RoundUpToPowerOf2(ulong.MaxValue)==0UL;
    string Kind(uint n) => "uint";
    string Kind(ulong n) => "ulong";
    string Kind(int n) => "int";
    string Kind(bool n) => "bool";
    string Types() {
      var small = BitOperations.RotateLeft(1UL,1);
      return Kind(small)+Kind(BitOperations.RoundUpToPowerOf2(3U))+
        Kind(BitOperations.PopCount(1UL))+Kind(BitOperations.IsPow2(8));
    }
  `);
  assert.equal(app.invoke('Right'),0x80000000);
  assert.equal(app.invoke('Left'),0x8000000000000000n);
  assert.equal(app.invoke('Same'),0xfedcba9876543210n);
  assert.equal(app.invoke('Round'),0x8000000000000000n);
  assert.equal(app.invoke('Overflow'),true);
  assert.equal(app.invoke('Types'),'ulonguintintbool');
});

test('Crc32C includes leading zero bytes in the selected data overload',async t=>{
  const app = await sample(t,`
    uint FromByte() => BitOperations.Crc32C(0U,(byte)1);
    uint FromShort() => BitOperations.Crc32C(0U,(ushort)1);
    uint FromUInt() => BitOperations.Crc32C(0U,1U);
    uint FromLong() => BitOperations.Crc32C(0U,1UL);
    uint FromMax() => BitOperations.Crc32C(0U,ulong.MaxValue);
    uint FromChar() => BitOperations.Crc32C(0,'A');
    uint FromConstant() => BitOperations.Crc32C(0,1);
  `);
  assert.equal(app.invoke('FromByte'),4067132163);
  assert.equal(app.invoke('FromShort'),329422967);
  assert.equal(app.invoke('FromUInt'),3712330424);
  assert.equal(app.invoke('FromLong'),1228700967);
  assert.equal(app.invoke('FromMax'),3293575501);
  assert.equal(app.invoke('FromChar'),3971309171);
  assert.equal(app.invoke('FromConstant'),4067132163);
});

test('bit operations reject host coercion and invalid arity',async t=>{
  const fake = {valueOf(){assert.fail('host coercion');}};
  const app = await sample(t,`
    int Count() => BitOperations.PopCount(fake);
    uint Shift() => BitOperations.RotateRight(1U,fake);
    uint Missing() => BitOperations.RotateLeft(1U);
    int Extra() => BitOperations.Log2(1U,2U);
  `,{fake});
  assert.throws(()=>app.invoke('Count'),/integer/);
  assert.throws(()=>app.invoke('Shift'),/offset/);
  assert.throws(()=>app.invoke('Missing'),/argument count/);
  assert.throws(()=>app.invoke('Extra'),/argument count/);
});
