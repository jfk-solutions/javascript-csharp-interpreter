import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function create(body,globals={}) {
  return new CSharpInterpreter({globals}).createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Runtime.CompilerServices;
    using System.Threading;
    using System.Threading.Tasks;
    class C { ${body} }
  `,'C');
}

test('WithCancellation supplies the annotated token without rewriting an unannotated argument',async()=>{
  const script = await create(`
    async IAsyncEnumerable<long> Values([EnumeratorCancellation] CancellationToken token = default) {
      await Task.Yield();
      token.ThrowIfCancellationRequested();
      yield return 7;
    }
    async IAsyncEnumerable<int> Ordinary(CancellationToken token = default) {
      await Task.Yield();
      yield return token.CanBeCanceled ? -1 : 1;
    }
    async Task<int> Read() {
      var c = new CancellationToken(true);
      var values = Values();
      int n = 0;
      try { await foreach (var value in values.WithCancellation(c).ConfigureAwait(false)) return -1; }
      catch (OperationCanceledException e) { if (e.CancellationToken == c) n += 1; }
      await foreach (object value in values.ConfigureAwait(false)) if (value is long) n += 2;
      await foreach (var value in Ordinary().WithCancellation(c)) n += value;
      return n;
    }`);
  assert.equal(await script.invoke('Read'),4);
});

test('linked tokens interrupt pending MoveNextAsync from either source and run async cleanup once',async()=>{
  const calls = [];
  const script = await create(`
    async IAsyncEnumerable<int> Items([EnumeratorCancellationAttribute] CancellationToken token) {
      try {
        yield return 1;
        await Task.Delay(1000,token);
        yield return 2;
      } finally { await Task.Yield(); Record(1); }
    }
    async Task<int> Read(bool first) {
      using var a = new CancellationTokenSource();
      using var b = new CancellationTokenSource();
      var it = Items(a.Token).GetAsyncEnumerator(b.Token);
      if (!await it.MoveNextAsync()) return -1;
      var pending = it.MoveNextAsync();
      if (first) a.Cancel(); else b.Cancel();
      try { await pending; return -2; }
      catch (OperationCanceledException e) {
        if (!e.CancellationToken.IsCancellationRequested) return -3;
      }
      await it.DisposeAsync();
      if (await it.MoveNextAsync()) return -4;
      return 1;
    }`,{Record:n=>calls.push(n)});
  try {
    assert.equal(await script.invoke('Read',true),1);
    assert.equal(await script.invoke('Read',false),1);
    assert.deepEqual(calls,[1,1]);
  } finally { script.dispose(); }
});

test('local iterators keep equal token identity, use the method token by default, and honor replacement',async()=>{
  const script = await create(`
    async Task<int> Read() {
      using var source = new CancellationTokenSource();
      async IAsyncEnumerable<int> Check([EnumeratorCancellation] CancellationToken token = default) {
        await Task.Yield();
        yield return token == source.Token ? 1 : token == CancellationToken.None ? 2 : 3;
      }
      int n = 0;
      await foreach (var x in Check(source.Token)) n = n * 10 + x;
      await foreach (var x in Check(source.Token).WithCancellation(source.Token)) n = n * 10 + x;
      await foreach (var x in Check()) n = n * 10 + x;
      await foreach (var x in Check().WithCancellation(new CancellationToken(true)).WithCancellation(source.Token))
        n = n * 10 + x;
      return n;
    }`);
  assert.equal(await script.invoke('Read'),1121);
});

test('overlapping disposal is rejected without interrupting an active move or skipping cleanup',async()=>{
  const script = await create(`
    int completed;
    async IAsyncEnumerable<int> Items() {
      try { await Task.Yield(); yield return 7; }
      finally { completed++; }
    }
    async Task<int> Read() {
      var it = Items().GetAsyncEnumerator();
      var next = it.MoveNextAsync();
      try { await it.DisposeAsync(); return -1; }
      catch (NotSupportedException) {}
      if (!await next || it.Current != 7) return -2;
      await it.DisposeAsync();
      return completed;
    }`);
  assert.equal(await script.invoke('Read'),1);
});

test('linked tokens are detached on early break, completion and disposal before the first move',async()=>{
  const script = await create(`
    async IAsyncEnumerable<int> Items([EnumeratorCancellation] CancellationToken token) {
      await Task.Yield();
      yield return 1;
    }
    async Task<int> Read() {
      using var a = new CancellationTokenSource();
      using var b = new CancellationTokenSource();
      var values = Items(a.Token);
      for (int i=0;i<100;i++) {
        await foreach (var x in values.WithCancellation(b.Token)) break;
        await foreach (var x in values.WithCancellation(b.Token)) {}
        await values.GetAsyncEnumerator(b.Token).DisposeAsync();
      }
      return 1;
    }
    void Exhaust() {
      var a = new CancellationTokenSource();
      var b = new CancellationTokenSource();
      var values = Items(a.Token);
      for (int i=0;i<257;i++) values.GetAsyncEnumerator(b.Token);
    }`);
  try {
    assert.equal(await script.invoke('Read'),1);
    assert.throws(()=>script.invoke('Exhaust'),/Linked iterator token limit/);
  } finally { script.dispose(); }
});
