import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('a synchronous enumerator can replace the exception from an awaited body after filter search',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Threading.Tasks;
    class Sample {
      string log = "";
      bool Observe(Exception e){log += e.Message + "/"; return true;}
      public async Task<string> Run(){
        try { foreach(int i in new Cursor()) { await Task.Yield(); throw new Exception("body"); } }
        catch(Exception e) when (Observe(e)) {return log+e.Message;}
        return "none";
      }
    }
    class Cursor : IDisposable {
      public Cursor GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      void IDisposable.Dispose() => throw new Exception("dispose");
    }`,'Sample');
  try { assert.equal(await instance.invoke('Run'),'body/dispose/dispose'); }
  finally { instance.dispose(); }
});

function create(body,globals={}) {
  return new CSharpInterpreter({globals}).createAsync(
    'using System; using System.Threading.Tasks; class C {' + body + '}');
}

test('filter selection precedes ordinary finally, but follows a suspended finally',async()=>{
  const script = await create(`
    int trace;
    bool Filter() { trace = trace * 10 + 1; return true; }
    async Task<int> Ordinary() {
      trace = 0;
      try {
        try { await Task.Yield(); throw new Exception(); }
        finally { trace = trace * 10 + 2; }
      } catch (Exception) when (Filter()) { await Task.Yield(); trace = trace * 10 + 3; }
      return trace;
    }
    async Task<int> Suspended() {
      trace = 0;
      try {
        try { await Task.Yield(); throw new Exception(); }
        finally { await Task.Yield(); trace = trace * 10 + 2; }
      } catch (Exception) when (Filter()) { trace = trace * 10 + 3; }
      return trace;
    }`);
  assert.equal(await script.invoke('Ordinary'),123);
  assert.equal(await script.invoke('Suspended'),213);
});

test('faulting filters are skipped and a nested rethrow after await preserves the original exception',async()=>{
  const script = await create(`
    int attempts;
    bool Reject() { attempts++; throw new InvalidOperationException("guard"); }
    async Task<int> Read() {
      try {
        try { await Task.FromException(new FormatException("input")); }
        catch (Exception) when (Reject()) { return -1; }
        catch (FormatException e) {
          await Task.Yield();
          if (e.Message == "input") throw;
          return -2;
        }
      } catch (FormatException ex) when (ex.Message == "input") { return attempts; }
      return -3;
    }`);
  assert.equal(await script.invoke('Read'),1);
});

test('an awaited finally must not turn a host failure into a catchable script exception',async()=>{
  const script = await create(`
    async Task<int> Read() {
      try {
        try { await Fail(); }
        finally { await Task.Yield(); throw new Exception("cleanup"); }
      } catch { return -1; }
      return 1;
    }`,{Fail:async()=>{ throw new Error('host failure'); }});
  await assert.rejects(script.invoke('Read'),/host failure/);
});

test('filter search resumes between awaited and ordinary disposals and preserves filter bindings',async()=>{
  const calls = [];
  const script = await create(`
    class Lease : IDisposable, IAsyncDisposable {
      public void Dispose() { Record(3); }
      public async ValueTask DisposeAsync() { await Task.Yield(); Record(2); }
    }
    bool Check() { Record(1); return true; }
    async Task<string> Read() {
      try {
        using var outer = new Lease();
        await using var inner = new Lease();
        await Task.Yield();
        throw new FormatException("input");
      } catch (Exception e) when (Check() && e is FormatException format) {
        await Task.Yield();
        Record(4);
        return format.Message;
      }
    }`,{Record:n=>calls.push(n)});
  assert.equal(await script.invoke('Read'),'input');
  assert.deepEqual(calls,[2,1,3,4]);
});

test('a rejected filter is not retried across ordinary cleanup and is isolated from other calls',async()=>{
  const calls = [];
  const script = await create(`
    bool Reject(int id) { Record(id); return false; }
    async Task<int> Read(int id) {
      try {
        try {
          try { await Task.Yield(); throw new FormatException(); }
          finally { Record(id + 10); }
        } catch (FormatException) when (Reject(id)) { return -1; }
        finally { Record(id + 20); }
      } catch (FormatException) { await Task.Yield(); return id; }
    }`,{Record:n=>calls.push(n)});
  assert.deepEqual(await Promise.all([script.invoke('Read',1),script.invoke('Read',2)]),[1,2]);
  assert.deepEqual(calls,[1,11,21,2,12,22]);
});

test('a synchronous helper searches the async caller before unwinding its own catch, finally and using',async()=>{
  const calls = [];
  const script = await create(`
    class Lease : IDisposable { public void Dispose() => Record(4); }
    bool Check(int n) { Record(n); return n == 2; }
    void Helper() {
      using var lease = new Lease();
      try { throw new FormatException("original"); }
      catch (Exception) when (Check(1)) { Record(-1); }
      finally { Record(3); }
    }
    async Task<string> Read() {
      try { await Task.Yield(); Helper(); }
      catch (Exception ex) when (Check(2)) { Record(5); return ex.Message; }
      return "unexpected";
    }`,{Record:n=>calls.push(n)});
  assert.equal(await script.invoke('Read'),'original');
  assert.deepEqual(calls,[1,2,3,4,5]);
});

test('a nested async invocation isolates its synchronous prefix and all suspended turns',async()=>{
  const calls = [];
  const script = await create(`
    void Fail(int id) { try { throw new FormatException(); } finally { Record(id); } }
    bool Guard(int id) { Record(id); return true; }
    async Task Child(int id) {
      if (id == 2) await Task.Yield();
      Fail(id);
    }
    async Task<int> Read(int id) {
      try { await Child(id); }
      catch (FormatException) when (Guard(id+10)) { return id; }
      return -1;
    }`,{Record:n=>calls.push(n)});
  assert.deepEqual(await Promise.all([script.invoke('Read',1),script.invoke('Read',2)]),[1,2]);
  // The two chains may interleave, but their filters must run only when
  // each child has unwound and its task delivers the exception.
  for (const id of [1,2]) assert.deepEqual(calls.filter(n=>n%10===id),[id,id+10]);
});

test('an exception thrown inside a filter helper cannot recursively start another filter search',async()=>{
  const calls = [];
  const script = await create(`
    bool Guard() {
      try { throw new Exception("filter"); }
      finally { Record(1); }
    }
    void Fail() { try { throw new FormatException("body"); } finally { Record(2); } }
    async Task<string> Read() {
      try { await Task.Yield(); Fail(); }
      catch (Exception) when (Guard()) { return "wrong"; }
      catch (FormatException e) { return e.Message; }
      return "missing";
    }`,{Record:n=>calls.push(n)});
  assert.equal(await script.invoke('Read'),'body');
  assert.deepEqual(calls,[1,2]);
});

test('a suspended handler is detached during independent invocations and restored on resume',async()=>{
  const calls = [];
  let release;
  const gate = new Promise(resolve=>{ release = resolve; });
  const script = await create(`
    void Fail(int id) { try { throw new Exception("bad"); } finally { Record(id); } }
    bool Check() { Record(2); return true; }
    async Task Read() {
      try { await Wait(); Fail(3); }
      catch (Exception) when (Check()) { Record(4); }
    }`,{Record:n=>calls.push(n),Wait:()=>gate});
  const waiting = script.invoke('Read');
  try {
    assert.throws(()=>script.invoke('Fail',1),/bad/);
    assert.deepEqual(calls,[1]);
  } finally { release(); }
  await waiting;
  assert.deepEqual(calls,[1,2,3,4]);
});

test('a child task returning synchronously cannot run a parent filter until the parent awaits it',async()=>{
  const calls = [];
  const script = await create(`
    bool Check() { Record(3); return true; }
    async Task Child() {
      try { throw new Exception("bad"); }
      finally { Record(1); }
    }
    async Task Read() {
      try {
        var child = Child();
        Record(2);
        await child;
      } catch (Exception) when (Check()) { Record(4); }
    }`,{Record:n=>calls.push(n)});
  await script.invoke('Read');
  assert.deepEqual(calls,[1,2,3,4]);
});
