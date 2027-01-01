import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const source = body=>'using System; using System.Buffers; class Example { '+body+' }';
async function run(body,options) {
  const script = await new CSharpInterpreter(options).createAsync(source(body),'Example');
  try { return await script.invoke('Run'); }
  finally { script.dispose(); }
}

test('Shared pools keep typed arrays and closed generic identities within a session',async ()=>{
  assert.equal(await run(`
    string Which(byte[] values) => "byte";
    string Which(int[] values) => "int";
    public string Run() {
      var pool = ArrayPool<byte>.Shared;
      byte[] first = pool.Rent(3);
      first[2] = 9;
      pool.Return(first);
      var next = ArrayPool<System.Byte>.Shared.Rent(4);
      var other = ArrayPool<int>.Shared.Rent(1);
      return $"{Which(next)}/{Which(other)}/{next.Length >= 4}/{next[2]}/{other[0]}";
    }`),'byte/int/True/9/0');
});

test('Return clears every pooled slot using independent default values',async ()=>{
  assert.equal(await run(`
    public string Run() {
      var pool = ArrayPool<string>.Create();
      var a = pool.Rent(3);
      a[0] = "one";
      a[a.Length-1] = "last";
      pool.Return(a, clearArray: true);
      var b = pool.Rent(1);
      return $"{a == b}/{b[0] == null}/{b[b.Length-1] == null}";
    }`),'True/True/True');
  assert.equal(await run(`
    struct Point { public int X; }
    public int Run() {
      var pool = ArrayPool<Point>.Shared;
      var a = pool.Rent(2);
      a[0].X = 1;
      pool.Return(a,true);
      var b = pool.Rent(2);
      b[1].X = 2;
      return b[0].X + b[1].X;
    }`),2);
});

test('custom pools limit retained buckets while allowing oversize rentals and zero lengths',async ()=>{
  assert.equal(await run(`
    public string Run() {
      var pool = ArrayPool<int>.Create(maxArraysPerBucket:1, maxArrayLength:16);
      var a = pool.Rent(8);
      var b = pool.Rent(8);
      pool.Return(clearArray:true, array:a);
      pool.Return(b);
      var c = pool.Rent(8);
      var d = pool.Rent(8);
      var large = pool.Rent(30);
      pool.Return(large);
      return $"{a==c}/{b==d}/{large.Length>=30}/{large!=pool.Rent(30)}/{pool.Rent(0).Length}";
    }`),'True/False/True/True/0');
});

test('foreign arrays, crossed leases, duplicate returns and invalid arguments are rejected',async ()=>{
  const host = [19];
  assert.equal(await run(`
    public int Run() {
      int n=0;
      var pool = ArrayPool<int>.Shared;
      var other = ArrayPool<int>.Create();
      var buffer = pool.Rent(3);
      try { other.Return(buffer); } catch (ArgumentException) { n++; }
      pool.Return(buffer);
      try { pool.Return(buffer); } catch (ArgumentException) { n++; }
      try { pool.Return(host,true); } catch (ArgumentException) { n++; }
      try { pool.Return(new int[16]); } catch (ArgumentException) { n++; }
      try { pool.Return(null); } catch (ArgumentNullException) { n++; }
      try { pool.Rent(-1); } catch (ArgumentOutOfRangeException) { n++; }
      try { ArrayPool<int>.Create(0,1); } catch (ArgumentOutOfRangeException) { n++; }
      try { ArrayPool<int>.Create(16,0); } catch (ArgumentOutOfRangeException) { n++; }
      return n;
    }`,{globals:{host}}),8);
  assert.deepEqual(host,[19]);
});

test('separate script sessions never share arrays or pool ownership',async ()=>{
  const engine = new CSharpInterpreter();
  const body = source(`
    public int[] Rent() => ArrayPool<int>.Shared.Rent(3);
    public bool CanReturn(int[] array) {
      try { ArrayPool<int>.Shared.Return(array); return true; }
      catch (ArgumentException) { return false; }
    }`);
  const a = await engine.createAsync(body);
  const b = await engine.createAsync(body);
  try {
    const array = a.invoke('Rent');
    assert.equal(b.invoke('CanReturn',array),false);
    assert.equal(a.invoke('CanReturn',array),true);
    assert.notEqual(b.invoke('Rent'),array);
  } finally { a.dispose(); b.dispose(); }
});

test('array pools respect length and step budgets',async ()=>{
  await assert.rejects(run('public int[] Run() => ArrayPool<int>.Shared.Rent(100001);'),/length limit/);
  await assert.rejects(run('public int[] Run() => ArrayPool<int>.Shared.Rent(1024);',{maxSteps:100}),/Step limit/);
});
