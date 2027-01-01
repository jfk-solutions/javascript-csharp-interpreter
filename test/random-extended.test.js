import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { random } from '../src/clr/system/random.js';

test('seeded mixed Int64 and byte sequences retain .NET 11 draw order',()=>{
  for (const [seed,first,small,full,wide,integer,bytes] of [
    [0,7083764782846131554n,71,8809242164060617816n,2045268904599,1358625013,'19DBC82B7C343B37'],
    [42,1157699022552916256n,33,-6020072225335518028n,1121712283519,1085775344,'ADBF3A6FB74D2555'],
    [-2147483648,7083764782846131554n,71,8809242164060617816n,2045268904599,1358624999,'19DBC8177C341D37']
  ]) {
    const r = random(seed);
    assert.equal(r.NextInt64(),first);
    assert.equal(r.NextInt64(123),small);
    assert.equal(r.NextInt64(-(1n<<63n),(1n<<63n)-1n),full);
    assert.equal(r.NextInt64(-10000000000,4200000000000),wide);
    assert.equal(r.NextInt64(1),0);
    assert.equal(r.NextInt64(0),0);
    assert.equal(r.NextInt64(-1,-1),-1);
    assert.equal(r.Next(),integer);
    const data = new Uint8Array(8);
    r.NextBytes(data);
    assert.equal(Buffer.from(data).toString('hex').toUpperCase(),bytes);
  }
});

test('Random.Shared has a stable per-session identity, supports byte spans and typed Int64 results',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Probe {
      bool Run() {
        var r = Random.Shared;
        if (r.GetType()!=typeof(Random) || !object.ReferenceEquals(r,Random.Shared)) return false;
        byte[] data = {77,0,0,88};
        r.NextBytes(data.AsSpan(1,2));
        if (data[0]!=77 || data[3]!=88) return false;
        for (int i=0;i<100;i++) {
          var x = r.NextInt64(-2,3);
          if (x.GetType()!=typeof(long) || x < -2 || x >= 3) return false;
        }
        return r.NextInt64(long.MaxValue,long.MaxValue)==long.MaxValue;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),true);
});

test('Random reports argument errors with .NET parameter names',t=>{
  const app = new CSharpInterpreter().create(`
    using System;
    class Probe {
      string Error(int kind) {
        var r = new Random(7);
        try {
          if (kind==0) r.NextInt64(-1);
          if (kind==1) r.NextInt64(20,-10);
          if (kind==2) r.NextBytes((byte[])null);
          if (kind==3) r.Next(-1);
          if (kind==4) r.Next(1,0);
        } catch (ArgumentNullException e) { return e.ParamName; }
          catch (ArgumentOutOfRangeException e) { return e.ParamName; }
        return "missing";
      }
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.deepEqual([0,1,2,3,4].map(i=>app.invoke('Error',i)),['maxValue','minValue','buffer','maxValue','minValue']);
});

test('NextBytes rejects incompatible or read-only data and never calls accessors',t=>{
  const app = new CSharpInterpreter().create(`
    using System;
    class Probe {
      void ReadOnly() {
        ReadOnlySpan<byte> data = stackalloc byte[5];
        Random.Shared.NextBytes(data);
      }
      void Wrong() => Random.Shared.NextBytes(new int[3]);
    }`,'Probe');
  t.after(()=>app.dispose());
  assert.throws(()=>app.invoke('ReadOnly'),/writable byte span/);
  assert.throws(()=>app.invoke('Wrong'),/byte array/);
  let touched = false;
  const access = ()=>{touched=true;};
  const r = random(1);
  assert.throws(()=>r.NextBytes(Object.defineProperty([0],0,{get:access,set:access})),TypeError);
  assert.throws(()=>r.NextBytes(Object.freeze([1])),TypeError);
  const data = Object.defineProperty(new Uint8Array(1),'length',{get:access});
  r.NextBytes(data);
  assert.equal(touched,false);
  assert.throws(()=>r.NextBytes(new Uint8Array(1048577)),RangeError);
});

test('NextBytes charges the active budget on both shared and seeded random generators',t=>{
  const app = new CSharpInterpreter({maxSteps:48}).create(`
    using System;
    class Probe {
      void Seeded(byte[] dst) => new Random(0).NextBytes(dst);
      void Shared(byte[] dst) => Random.Shared.NextBytes(dst);
    }`,'Probe');
  t.after(()=>app.dispose());
  for (const method of ['Shared','Seeded']) {
    assert.throws(()=>app.invoke(method,Array(100).fill(0)),/Step limit/);
    app.invoke(method,[0]);
  }
});
