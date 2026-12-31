import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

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
