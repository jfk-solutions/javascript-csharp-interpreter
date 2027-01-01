import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('skipped task factories and configured awaits contribute types without reading their arguments',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Threading.Tasks;
    class App {
      int calls;
      async Task<bool> Select(bool flag) { calls += 10; await Task.Yield(); return flag; }
      double Data { get { calls++; return 3.0; } }
      string Pick(int n) => "int";
      string Pick(double n) => "double";
      string Pick(long n) => "long";
      double Sync(bool left) => (left ? 1 : Data) / 2;
      public async Task<string> Run(bool left) {
        calls = 0;
        var a = await Select(left) ? 1 : await Task.FromResult(Data).ConfigureAwait(false);
        var b = left ? await System.Threading.Tasks.Task.FromResult<long>(7) : 1;
        var c = left ? 1 : await ValueTask.FromResult(Data).AsTask();
        var d = left ? 1 : await Task.FromResult(Data).WaitAsync(TimeSpan.FromSeconds(1));
        object box = left ? 1 : await Task.FromResult(Data);
        return $"{Pick(a)}/{a / 2}/{Pick(b)}/{Pick(c)}/{Pick(d)}/{box.GetType().Name}/{calls}/{Sync(left)}";
      }
      public async Task<double> Skip() {
        return (await Select(true) ? 1 : await Task.FromException<double>(new Exception("skip"))) / 2;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run',true),'double/0.5/long/double/double/Double/10/0.5');
  assert.equal(await instance.invoke('Run',false),'double/1.5/long/double/double/Double/14/1.5');
  assert.equal(await instance.invoke('Skip'),0.5);
});

test('skipped tuple members infer the same type with or without an awaited element',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    class App {
      int calls;
      double Sample() { calls++; return 3.0; }
      public double Sync(bool flag) => (flag ? (Sample(), 2).Item1 : 1) / 2;
      public async Task<double> Run(bool flag) =>
        (flag ? (await Task.FromResult(Sample()), 2).Item1 : 1) / 2;
      public int Count() => calls;
    }`,'App');
  t.after(()=>instance.dispose());
  for (const flag of [false,true]) {
    const expected = flag ? 1.5 : 0.5;
    assert.equal(instance.invoke('Sync',flag),expected);
    assert.equal(await instance.invoke('Run',flag),expected);
    assert.equal(instance.invoke('Count'),flag ? 2 : 0);
  }
});

test('switch jumps across awaited declarations share locals and bypass the destination guard',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    public class Sample {
      public async Task<int> Run(int key) {
        int calls = 0;
        async Task<int> Next() { await Task.Yield(); return ++calls; }
        switch (await Task.FromResult(key)) {
          case 1:
            int x = await Next(), y = await Next();
            goto Finish;
          case 2 when await Accept():
            x = 4;
            y = 5;
            Finish: await Task.Yield();
            return Read() * 10 + calls;
          default:
            async Task<bool> Accept() { await Task.Yield(); calls += 3; return true; }
            int Read() => 10 * x + y;
            return -1;
        }
      }
    }
  `,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run',1),122);
  assert.equal(await instance.invoke('Run',2),453);
});

test('awaited finally preserves named jumps, goto case and assignments across sections',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    public class Sample {
      public async Task<string> Run(int key) {
        string path = "";
        switch (key) {
          case 1:
            var n = await Task.FromResult(5);
            try { path += "A"; goto Later; }
            finally { await Task.Yield(); path += "F"; }
          case 2:
            n = await Task.FromResult(7);
            Later: path += n;
            goto case 3;
          case 3:
            n = await Task.FromResult(9);
            goto Done;
          default:
            n = 0;
            Done: await Task.Yield();
            return path + "/" + n;
        }
      }
    }
  `,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run',1),'AF5/9');
  assert.equal(await instance.invoke('Run',2),'7/9');
});

test('async expression tree factories return trees and Compile retains live captured cells across awaits',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    using System.Threading.Tasks;
    class App {
      async Task<Expression<Func<int,int>>> Create(int delta) {
        await Task.Yield();
        if (delta > 0) return x => x + delta;
        return x => x - delta;
      }
      async Task<int> Run() {
        int delta = 1;
        Expression<Func<int,int>> tree = x => x + delta;
        var fn = tree.Compile();
        int first = fn(await Task.FromResult(5));
        delta = await Task.FromResult(2);
        int second = fn(await Task.FromResult(5));
        int third = (await Create(3)).Compile()(await Task.FromResult(5));
        int fourth = (await Create(-4)).Compile().Invoke(await Task.FromResult(5));
        return first * 1000 + second * 100 + third * 10 + fourth;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),6789);
});

test('skipped expression tree invocations retain nullable results and omit awaited arguments',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    using System.Threading.Tasks;
    class App {
      int Sync() {
        Expression<Func<int,int>> tree = null;
        var missing = tree?.Compile()(1);
        return missing.GetValueOrDefault(8);
      }
      async Task<int> Run(bool active) {
        int calls = 0;
        Expression<Func<int,int>> tree = null;
        if (active) tree = x => x + 1;
        var a = tree?.Compile()(await Task.FromResult(++calls));
        var b = (await Task.FromResult(tree))?.Compile().Invoke(await Task.FromResult(++calls));
        return a.GetValueOrDefault(8)*100 + b.GetValueOrDefault(9)*10 + calls;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Sync'),8);
  assert.equal(await instance.invoke('Run',false),890);
  assert.equal(await instance.invoke('Run',true),232);
});

test('awaited arguments reach interpolation gates before holes run',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Runtime.CompilerServices;
    using System.Threading.Tasks;
    [InterpolatedStringHandler]
    struct Message {
      public int Value;
      public Message(int length, int count, bool active, out bool enabled) {
        Value = -1;
        enabled = active;
      }
      public void AppendFormatted(int n) { Value = n; }
    }
    class App {
      int calls;
      int Log(bool active, [InterpolatedStringHandlerArgument("active")] Message item) => item.Value;
      public async Task<int> Run(bool active) {
        int value = Log(await Task.FromResult(active), $"{++calls}");
        return value * 10 + calls;
      }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run',false),-10);
  assert.equal(await app.invoke('Run',true),11);
});

test('omitted calls skip receiver evaluation and awaited arguments',async t=>{
  const source = `
    using System.Threading.Tasks;
    partial class App {
      int calls;
      App Receiver() { calls += 100; return this; }
      async Task<int> Next() { calls++; await Task.Yield(); return calls; }
      [System.Diagnostics.Conditional("TRACE_TEST")] void Trace(int i) { calls += 1000; }
      partial void Observe(int i);
      public async Task<int> Run() {
        Receiver().Trace(await Next());
        Receiver().Observe(await Next());
        return await Next();
      }
    }`;
  for (const [symbols,expected] of [[[],1],[['TRACE_TEST'],1102]]) {
    const instance = await new CSharpInterpreter({symbols}).createAsync(source,'App');
    t.after(()=>instance.dispose());
    assert.equal(await instance.invoke('Run'),expected);
  }
});

test('target-typed arguments survive awaits in methods, delegates and constructors',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Threading.Tasks;
    class Box {
      public int Value;
      public Box(int value) { Value = value; }
    }
    class Pair {
      public int Score;
      public Pair(Box box, int ignored, int[] numbers) { Score = box.Value*100 + ignored*10 + numbers[0]; }
    }
    class Bucket : System.Collections.IEnumerable {
      public int Score;
      public Bucket(Box box, int ignored) { Score = box.Value*100 + ignored*10; }
      public void Add(int n) { Score += n; }
      public System.Collections.IEnumerator GetEnumerator() { yield break; }
    }
    class App {
      int calls;
      async Task<int> Next() { calls++; await Task.Yield(); return calls; }
      int Combine(Box box, int ignored, int[] numbers) => box.Value*100 + ignored*10 + numbers[0];
      int Update(ref int count, Box box) => count += box.Value;
      public async Task<int> ByRef() {
        calls = 0;
        int n = 7;
        return Update(ref n, new(await Next()));
      }
      public async Task<int> Call() {
        calls = 0;
        return Combine(numbers:[await Next()],ignored:default,box:new(await Next()));
      }
      public async Task<int> Construct() {
        calls = 0;
        Pair pair = new(new(await Next()),default,[await Next()]);
        return pair.Score;
      }
      public async Task<int> Collection() {
        calls = 0;
        Bucket bucket = [with(new(await Next()),default),await Next()];
        return bucket.Score;
      }
      public async Task<int> Delegate() {
        calls = 0;
        Func<Box,int,int[],int> combine = (box,n,items) => box.Value*100+n*10+items[0];
        return combine(new(await Next()),default,[await Next()]);
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Call'),201);
  assert.equal(await instance.invoke('Construct'),102);
  assert.equal(await instance.invoke('Collection'),102);
  assert.equal(await instance.invoke('Delegate'),102);
  assert.equal(await instance.invoke('ByRef'),8);
});

test('discards still evaluate their RHS and do not shadow declared underscores',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    class App {
      public async Task<int> Run() {
        int calls = 0;
        _ = ++calls;
        _ = await Task.FromResult(++calls);
        return calls;
      }
      public int Named() { int _ = 1; _ = 9; return _; }
    }`,'App');
  t.after(()=>app.dispose());
  assert.equal(await app.invoke('Run'),2);
  assert.equal(app.invoke('Named'),9);
});

test('cooperative sleep suspends direct calls and named helpers while independent jobs progress',async()=>{
  const instance = await new CSharpInterpreter({cooperativeSleep:true}).createAsync(`
    using System;
    using System.Threading;
    class App {
      int state;
      void Pause(){ System.Threading.Thread.Sleep(TimeSpan.FromMilliseconds(1)); state++; }
      public int Run(){ state=1; Pause(); Thread.Sleep(0); return ++state; }
      public int State()=>state;
    }`);
  const work = instance.invokeWhere('Run',()=>true);
  assert.ok(work instanceof Promise);
  assert.equal(instance.invoke('State'),1);
  assert.equal(await work,3);
  assert.equal(instance.invoke('State'),3);
  instance.dispose();
});

test('cooperative sleep retains the invocation budget and cancels outstanding waits on disposal',async()=>{
  const options = {cooperativeSleep:true,maxSteps:100};
  const instance = await new CSharpInterpreter(options).createAsync(`
    using System.Threading;
    class App {
      public void Forever(){Thread.Sleep(-1);}
      public void Loop(){while(true) Thread.Sleep(0);}
    }`);
  await assert.rejects(instance.invoke('Loop'),/Step limit/);
  const pending = instance.invoke('Forever');
  instance.dispose();
  await assert.rejects(pending,/disposed/);
  assert.throws(()=>new CSharpInterpreter({...options,sleep(){}}),/cooperativeSleep/);
});

test('Thread.Sleep delegates to an explicit synchronous clock without blocking the interpreter',async()=>{
  const program = `
    using System;
    using System.Threading;
    class Delay {
      int Read() {
        try { Thread.Sleep(20); Thread.Sleep(TimeSpan.FromMilliseconds(5)); }
        catch (PlatformNotSupportedException) { return -1; }
        return Clock.Now;
      }
    }`;
  const Clock={Now:0};
  const instance=await new CSharpInterpreter({globals:{Clock},sleep:ms=>{Clock.Now+=ms;}}).createAsync(program);
  const isolated=await new CSharpInterpreter().createAsync(program);
  try {
    assert.equal(instance.invoke('Read'),25);
    assert.equal(isolated.invoke('Read'),-1);
  } finally { instance.dispose(); isolated.dispose(); }
});

const create = (members, options) => new CSharpInterpreter(options).createAsync(
  'using System; using System.Threading.Tasks; class C {' + members + '}');

test('deferred iterators use their producing entry on every yield and early disposal',async()=>{
  const session = await new CSharpInterpreter().createSessionAsync(`
    using System.Collections.Generic;
    using System.Threading.Tasks;
    class C {
      static IEnumerable<int> sync;
      static IAsyncEnumerable<int> stream;
      public void Save() { sync = Values(); stream = Stream(); }
      IEnumerable<int> Values() {
        try { yield return HostId; yield return HostId; yield return -1; }
        finally { Record(HostId); }
      }
      async IAsyncEnumerable<int> Stream() {
        try {
          yield return HostId;
          await Task.Yield();
          yield return HostId;
          yield return -1;
        } finally { await Task.Yield(); Record(HostId); }
      }
      public int Read() {
        int n = 0;
        foreach (var value in sync) {
          n = n * 100 + value * 10 + HostId;
          if (n > 99) break;
        }
        return n;
      }
      public async Task<int> ReadAsync() {
        int n = 0;
        await foreach (var value in stream) {
          n = n * 100 + value * 10 + HostId;
          if (n > 99) break;
        }
        return n;
      }
    }`);
  const events = [];
  const entry = id=>session.createWithGlobals({HostId:id,Record:value=>events.push([id,value])},'C');
  try {
    const producer = entry(1), consumer = entry(2);
    producer.invoke('Save');
    assert.equal(consumer.invoke('Read'),1212);
    assert.equal(consumer.invoke('Read'),1212);
    assert.deepEqual(await Promise.all([consumer.invoke('ReadAsync'),producer.invoke('ReadAsync')]),[1212,1111]);
    assert.deepEqual(events,[[1,1],[1,1],[1,1],[1,1]]);
  } finally { session.dispose(); }
});

test('awaited arguments and extension receivers preserve caller text without requiring diagnostics',async()=>{
  const source = `using System.Runtime.CompilerServices;
using System.Threading.Tasks;
static class Extensions {
  public static string Describe(this int value, int other,
    [CallerArgumentExpression("value")] string first = "",
    [CallerArgumentExpression("other")] string second = "",
    [CallerMemberName] string member = "",
    [CallerLineNumber] int line = -1)
    => first + "|" + second + "|" + member + "|" + line;
}
class Stamp {
  public string Text;
  public Stamp(int value,
    [CallerArgumentExpression("value")] string expr = "",
    [CallerMemberName] string member = "",
    [CallerLineNumber] int line = -1)
    { Text = expr + "|" + member + "|" + line; }
  public Stamp(ref int prior, int value,
    [CallerArgumentExpression("prior")] string left = "",
    [CallerArgumentExpression("value")] string right = "",
    [CallerMemberName] string member = "",
    [CallerLineNumber] int line = -1)
    { prior += value; Text = left + "|" + right + "|" + member + "|" + line; }
}
class C {
  async Task<int> Read(int n) { await Task.Yield(); return n; }
  string Log(int value,
    [CallerArgumentExpression("value")] string expr = "",
    [CallerMemberName] string member = "",
    [CallerFilePath] string file = "",
    [CallerLineNumber] int line = -1)
    => expr + "|" + member + "|" + file + "|" + line;
  public async Task<string> Probe() {
    return Log(value: await Read(/* keep */ 1) + 2);
  }
  public async Task<string> Receiver() {
    return (await Read(1)).Describe(other: await Read(2) + 3);
  }
  public async Task<string> Create() {
    var stamp = new Stamp(await Read(4));
    int n = 1;
    var second = new Stamp(ref n, await Read(5));
    return stamp.Text + "/" + second.Text + "/" + n;
  }
}`;
  const script = await new CSharpInterpreter().createAsync([{path:'scripts/flow.cs',source}],'C');
  try {
    const [call,receiver,constructor] = await Promise.all([
      script.invoke('Probe'),script.invoke('Receiver'),script.invoke('Create')
    ]);
    assert.equal(call,'await Read(/* keep */ 1) + 2|Probe|scripts/flow.cs|34');
    assert.equal(receiver,'await Read(1)|await Read(2) + 3|Receiver|37');
    assert.equal(constructor,'await Read(4)|Create|40/n|await Read(5)|Create|42/6');
  } finally { script.dispose(); }
});

test('awaited index arguments retain source metadata and an explicit caller value wins',async()=>{
  const script = await new CSharpInterpreter({diagnostics:true}).createAsync(`
    using System.Runtime.CompilerServices;
    using System.Threading.Tasks;
    class C {
      string this[int x, [CallerArgumentExpression("x")] string expr = "",
        [CallerFilePath] string file = "", [CallerLineNumber] int line = 0]
        => expr + "|" + file + "|" + line;
      async Task<int> Value() { await Task.Yield(); return 2; }
      async Task<string> Probe() {
#line 71 "generated.cs"
        var a = this[await Value() + 1];
        var b = this[await Value(), "explicit"];
        return a + "/" + b;
      }
    }`);
  assert.equal(await script.invoke('Probe'),'await Value() + 1|generated.cs|71/explicit|generated.cs|72');
});

test('async starts synchronously, preserves operand order, and resumes with host results', async () => {
  const calls = [];
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const script = await create(`
    async Task<int> Sum() {
      var result = Mark(1) + await Wait() + Mark(3);
      if (false && await Task.FromResult(true)) Mark(4);
      return result;
    }`,{globals:{Mark(x) { calls.push(x); return x; }, Wait:()=>wait}});
  const task = script.invoke('Sum');
  assert.deepEqual(calls,[1]);
  release(2);
  assert.equal(await task,6);
  assert.deepEqual(calls,[1,3]);
});

test('async lambda results convert inside the return statement before catch and finally unwind',async t=>{
  const instance = await create(`
    class Box {
      public static int Log;
      public int Value;
      public static implicit operator Box(int x) {
        Log = Log*10+x;
        if (x==3) throw new FormatException();
        return new Box { Value=x*10 };
      }
    }
    async Task<int> Run() {
      Func<Task<Box>> read = async () => {
        try { return await Task.FromResult(3); }
        catch (FormatException) { return 5; }
        finally { await Task.Yield(); Box.Log = Box.Log*10+7; }
      };
      Box result = await read();
      return Box.Log*100+result.Value;
    }
    async Task<int> Expression() {
      Func<ValueTask<Box>> read = async () => await Task.FromResult(4);
      return (await read()).Value;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),35750);
  assert.equal(await instance.invoke('Expression'),40);
});

test('async lambdas snapshot returned structs before synchronous or suspended cleanup and repeated awaits',async t=>{
  const instance = await create(`
    struct Point { public int X; }
    async Task<int> Run() {
      Point point = new Point { X = 3 };
      Func<Task<Point>> first = async () => {
        await Task.Yield();
        try { return point; } finally { point.X = 5; }
      };
      Func<Task<Point>> second = async () => {
        try { return point; } finally { await Task.Yield(); point.X = 7; }
      };
      var job = first();
      int n = (await job).X;
      n = n*10 + (await second()).X;
      n = n*10 + point.X;
      return n*10 + (await job).X;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),3573);
});

test('async methods, closures, loops, exceptions and finally', async () => {
  const script = await create(`
    int count;
    async Task<int> Add(int n) => await Task.Run(async () => n + await Task.FromResult(1));
    async Task<int> Sum() {
      try {
        for (int i = 0; i < 3; i++) count += await Add(i);
        await Task.Delay(TimeSpan.FromMilliseconds(1));
        throw new Exception("done");
      } catch (Exception ex) {
        return count + await Task.FromResult(ex.Message.Length);
      } finally { count++; }
    }
    int Count() => count;`);
  assert.equal(await script.invoke('Sum'),10);
  assert.equal(script.invoke('Count'),7);
});

test('step budget survives suspension and disposal cancels timers', async () => {
  const script = await create(`
    async Task Loop() { while (true) await Task.CompletedTask; }
    async Task Pause() { await Task.Delay(30000); }`,{maxSteps:100});
  await assert.rejects(script.invoke('Loop'),/Step limit/);
  const pause = script.invoke('Pause');
  script.dispose();
  await assert.rejects(pause,/disposed/);
});

test('interleaved invocations have independent budgets and nested tasks share them', async () => {
  const script = await create(`
    async Task<int> Read() {
      await Task.CompletedTask;
      var n = 0;
      while (n < 5) n++;
      return n;
    }
    async Task<int> Nested() {
      int total = 0;
      for (int i = 0; i < 10; i++) total += await Task.Run(() => Read());
      return total;
    }`,{maxSteps:120});
  const results = await Promise.all(Array.from({length:10},()=>script.invoke('Read')));
  assert.deepEqual(results,Array(10).fill(5));
  await assert.rejects(script.invoke('Nested'),/Step limit/);
});

test('named arguments across await follow the declared delegate signature and preserve order',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    delegate int Sum(int left = 2,int right = 3);
    class Test {
      async Task<int> Apply(Sum f) {
        int n = 4;
        return f(right:await Task.FromResult(n++),left:n++) + f.Invoke(right:await Task.FromResult(6));
      }
      public async Task<int> Run() => await Apply((a,b) => a*10+b);
    }`,'Test');
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),80);
});

test('Task.WhenAll, switch, and await using with a host resource', async () => {
  const calls = [];
  const script = await create(`
    async Task<int> Read() {
      await using var token = Acquire();
      var values = await Task.WhenAll(Task.FromResult(4),Task.FromResult(5)).ConfigureAwait(false);
      switch (await Task.FromResult(values.Length)) {
        case 2: return await Task.FromResult(values[0]+values[1]);
        default: return -1;
      }
    }`,{globals:{Acquire:()=>({async DisposeAsync() { calls.push('released'); }})}});
  assert.equal(await script.invoke('Read'),9);
  assert.deepEqual(calls,['released']);
});

test('await using disposes the converted value and rejects assignment to a resource', async t=>{
  const log = [];
  const script = await new CSharpInterpreter({globals:{Report:n=>log.push(n)}}).createAsync(`
    using System;
    using System.Threading.Tasks;
    class Lease : IAsyncDisposable {
      int id;
      public static implicit operator Lease(int id) => new Lease { id = id };
      public async ValueTask DisposeAsync() { await Task.Yield(); Report(id); }
    }
    class Test {
      public async Task Run() { await using Lease a = await Task.FromResult(5); }
      public async Task Invalid() { await using Lease a = 7; a = null; }
    }`,'Test');
  t.after(()=>script.dispose());
  await script.invoke('Run');
  assert.deepEqual(log,[5]);
  await assert.rejects(async ()=>script.invoke('Invalid'),/Invalid assignment/);
  assert.deepEqual(log,[5,7]);
});

test('await using honors inherited interface slots, reimplementations and virtual overrides',async t=>{
  const instance = await create(`
    class Base : IAsyncDisposable {
      public int Log;
      public virtual async ValueTask DisposeAsync() { await Task.Yield(); Log = Log*10+1; }
    }
    class Hidden : Base {
      public new ValueTask DisposeAsync() { Log = Log*10+2; return default; }
    }
    class Rebound : Base, IAsyncDisposable {
      public new ValueTask DisposeAsync() { Log = Log*10+3; return default; }
    }
    class Override : Base {
      public override ValueTask DisposeAsync() { Log = Log*10+4; return default; }
    }
    async Task<int> Run() {
      var hidden = new Hidden();
      await using (IAsyncDisposable x = hidden) {}
      await using (hidden) {}
      var rebound = new Rebound();
      await using (IAsyncDisposable x = rebound) {}
      var changed = new Override();
      await using (IAsyncDisposable x = changed) {}
      return hidden.Log*100 + rebound.Log*10 + changed.Log;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),1234);
});

test('await using selects an accessible parameterless pattern or falls back to explicit disposal',async t=>{
  const calls = [];
  const instance = await create(`
    struct Secret : IAsyncDisposable {
      private ValueTask DisposeAsync() { Record(-1); return default; }
      async ValueTask IAsyncDisposable.DisposeAsync() { await Task.Yield(); Record(1); }
    }
    class Required : IAsyncDisposable {
      public ValueTask DisposeAsync(int n) { Record(-2); return default; }
      ValueTask IAsyncDisposable.DisposeAsync() { Record(2); return default; }
    }
    class Optional : IAsyncDisposable {
      public ValueTask DisposeAsync(int n = 3) { Record(n); return default; }
      ValueTask IAsyncDisposable.DisposeAsync() { Record(-3); return default; }
    }
    async Task Run() {
      await using var a = new Optional();
      await using var b = new Required();
      await using var c = new Secret();
    }`,{globals:{Record:n=>calls.push(n)}});
  t.after(()=>instance.dispose());
  await instance.invoke('Run');
  assert.deepEqual(calls,[1,2,3]);
});

test('await using unwinds every declaration even when acquisition or several disposals throw',async()=>{
  const calls = [];
  const script = await create(`
    class Lease : IDisposable, IAsyncDisposable {
      string name;
      public Lease(string n) { name = n; }
      public void Dispose() { Record(name); throw new Exception(name); }
      public async ValueTask DisposeAsync() {
        await Task.Yield();
        Dispose();
      }
    }
    async Task<Lease> Fail() {
      await Task.Yield();
      throw new Exception("opening");
    }
    async Task<string> Read(bool fail) {
      try {
        await using Lease a = new Lease("first"), b = new Lease("second");
        using var c = new Lease("sync");
        await using Lease empty = null;
        await using var d = fail ? await Fail() : new Lease("last");
        throw new Exception("body");
      } catch (Exception e) { return e.Message; }
    }`,{globals:{Record:value=>calls.push(value)}});
  assert.equal(await script.invoke('Read',false),'first');
  assert.deepEqual(calls,['last','sync','second','first']);
  calls.length = 0;
  assert.equal(await script.invoke('Read',true),'first');
  assert.deepEqual(calls,['sync','second','first']);
});

test('awaited cleanup cannot mask a host failure with a catchable script exception',async()=>{
  const calls = [];
  const script = await create(`
    class Lease {
      public async ValueTask DisposeAsync() {
        await Task.Yield();
        Record(1);
        throw new Exception("cleanup");
      }
    }
    async Task Read(bool inBody) {
      try {
        await using var outer = new Lease();
        if (inBody) await Fail();
        await using var inner = Acquire();
      } catch { Record(-1); }
    }`,{globals:{
      Record:value=>calls.push(value),
      Fail:async()=>{ throw new Error('host body'); },
      Acquire:()=>({async DisposeAsync(){ throw new Error('host cleanup'); }})
    }});
  await assert.rejects(script.invoke('Read',true),/host body/);
  await assert.rejects(script.invoke('Read',false),/host cleanup/);
  assert.deepEqual(calls,[1,1]);
});

test('breaking an async iterator while nested finally clauses suspend never resumes the iterator body',async()=>{
  const calls = [];
  const script = await create(`
    async IAsyncEnumerable<int> Sequence() {
      try {
        try { yield return 7; }
        finally { await Task.Yield(); Record(1); }
        Record(-1);
        yield return 8;
      } finally { await Task.Yield(); Record(2); }
      Record(-2);
    }
    async Task<int> Read() {
      await foreach (var n in Sequence()) return n;
      return -1;
    }`,{globals:{Record:value=>calls.push(value)}});
  assert.equal(await script.invoke('Read'),7);
  assert.deepEqual(calls,[1,2]);
});

test('DisposeAsync can precede enumeration or follow an early exit more than once',async()=>{
  const calls = [];
  const script = await create(`
    async IAsyncEnumerable<int> Sequence() {
      try { Record(1); yield return 7; Record(-1); }
      finally { await Task.Yield(); Record(2); }
    }`,{diagnostics:true,globals:{Record:value=>calls.push(value)}});
  const unused = script.invoke('Sequence').GetAsyncEnumerator();
  await unused.DisposeAsync();
  assert.equal(await unused.MoveNextAsync(),false);
  assert.deepEqual(calls,[]);
  const started = script.invoke('Sequence').GetAsyncEnumerator();
  assert.equal(await started.MoveNextAsync(),true);
  assert.equal(await started.DisposeAsync(),undefined);
  await started.DisposeAsync();
  assert.equal(await started.MoveNextAsync(),false);
  assert.deepEqual(calls,[1,2]);
});

test('await foreach and await using await explicit IAsyncDisposable implementations after a fault',async()=>{
  const calls = [];
  const script = await create(`
    class Source : IAsyncDisposable {
      int id;
      public Source(int n) { id = n; }
      public int Current => 1;
      public Source GetAsyncEnumerator() => this;
      public async ValueTask<bool> MoveNextAsync() {
        await Task.Yield();
        throw new FormatException("MoveNextAsync");
      }
      async ValueTask IAsyncDisposable.DisposeAsync() {
        await Task.Yield();
        Record(id);
        if (id == 1) throw new InvalidOperationException("DisposeAsync");
      }
    }
    async Task<string> Read() {
      try {
        await using var outer = new Source(2);
        await foreach (var x in new Source(1)) Record(-1);
      }
      catch (InvalidOperationException e) { Record(3); return e.Message; }
      return "unexpected";
    }`,{globals:{Record:value=>calls.push(value)}});
  assert.equal(await script.invoke('Read'),'DisposeAsync');
  assert.deepEqual(calls,[1,2,3]);
});

test('await foreach dispatches explicit interface members through an awaited move and disposal',async t=>{
  const instance = await create(`
    interface ISource { ICursor GetAsyncEnumerator(); }
    interface ICursor : IAsyncDisposable { int Current { get; } ValueTask<bool> MoveNextAsync(); }
    class Explicit : ISource, ICursor {
      public int Events;
      ICursor ISource.GetAsyncEnumerator() { Events = 1; return this; }
      async ValueTask<bool> ICursor.MoveNextAsync() {
        await Task.Yield();
        Events = Events*10 + 2;
        return true;
      }
      int ICursor.Current => 3;
      async ValueTask IAsyncDisposable.DisposeAsync() {
        await Task.Yield();
        Events = Events*10 + 4;
      }
    }
    async Task<int> Run() {
      var obj = new Explicit();
      ISource source = obj;
      await foreach (var x in source) {
        obj.Events = obj.Events*10 + x;
        break;
      }
      return obj.Events;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),1234);
});

test('await foreach selects the declared source and cursor patterns when subclasses hide them',async t=>{
  const instance = await create(`
    class Cursor {
      public int Events;
      public int Current => 2;
      public ValueTask<bool> MoveNextAsync() { Events = 1; return new ValueTask<bool>(true); }
      public ValueTask DisposeAsync() { Events = Events*10 + 4; return default; }
    }
    class Other : Cursor {
      public new int Current => 9;
      public new ValueTask<bool> MoveNextAsync() { Events = 8; return new ValueTask<bool>(true); }
      public new ValueTask DisposeAsync() { Events = Events*10 + 7; return default; }
    }
    class Source {
      public Cursor cursor = new Other();
      public Cursor GetAsyncEnumerator() => cursor;
    }
    class Child : Source {
      public new Cursor GetAsyncEnumerator() => new Cursor();
    }
    async Task<int> Run(bool child) {
      Source source = child ? new Child() : new Source();
      await foreach (var x in source) {
        source.cursor.Events = source.cursor.Events*10 + x;
        break;
      }
      return source.cursor.Events;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run',true),124);
  assert.equal(await instance.invoke('Run',false),124);
});

test('await foreach disposes an async iterator on early break', async () => {
  const script = await create(`
    int count;
    async IAsyncEnumerable<int> Sequence() {
      try {
        for (int i = 1; i < 10; i++) {
          count++;
          yield return await Task.FromResult(i);
        }
      } finally { count += 10; }
    }
    async Task<int> Read() {
      await foreach (var n in Sequence()) {
        if (n == 3) break;
      }
      return count;
    }`);
  assert.equal(await script.invoke('Read'),13);
});

test('awaits in initializers and index assignments preserve evaluation order', async () => {
  const calls = [];
  const script = await create(`
    async Task<int> Read() {
      var values = new int[] { await Mark(1), await Mark(2) };
      values[await Mark(0)] += await Mark(3);
      var pair = new { A = await Mark(4), B = values[0] };
      return pair.A + pair.B;
    }`,{globals:{async Mark(n) { calls.push(n); return n; }}});
  assert.equal(await script.invoke('Read'),8);
  assert.deepEqual(calls,[1,2,0,3,4]);
});

test('script awaiters may complete inline, schedule once, or throw in GetResult', async () => {
  const script = await create(`
    class Reading(int value) {
      public Reading GetAwaiter() => this;
      public bool IsCompleted => value <= 0;
      public void OnCompleted(Action notify) {
        Task.Run(() => { notify(); notify(); });
      }
      public int GetResult() {
        if (value < 0) throw new Exception("fault");
        return value;
      }
    }
    int total = 0;
    int Total() => total;
    async Task<int> Read() {
      total = 1 + await new Reading(0);
      total += await new Reading(4);
      try { return await new Reading(-1); }
      catch (Exception ex) { return total + ex.Message.Length; }
    }`);
  const task = script.invoke('Read');
  assert.equal(script.invoke('Total'),1);
  assert.equal(await task,10);
  assert.equal(script.invoke('Total'),5);
});

test('script GetAsyncEnumerator, MoveNextAsync, Current and asynchronous disposal', async () => {
  const script = await create(`
    class Sequence {
      public int Current { get; set; }
      public bool Disposed { get; set; }
      public Sequence GetAsyncEnumerator() => this;
      public ValueTask<bool> MoveNextAsync() => new ValueTask<bool>(++Current <= 5);
      public async ValueTask DisposeAsync() {
        await Task.Yield();
        Disposed = true;
      }
    }
    async Task<int> Read() {
      var source = new Sequence();
      int sum = 0;
      await foreach (int n in source) {
        sum += n;
        if (n == 3) break;
      }
      return source.Disposed ? sum : -1;
    }`);
  assert.equal(await script.invoke('Read'),6);
});

test('awaited stackalloc sizes and initializers create managed views after suspension',async t=>{
  const instance = await create(`
    int calls;
    async Task<int> Next() { await Task.Yield(); return ++calls; }
    async Task<int> Size() {
      Span<int> items = stackalloc int[await Next() + 2];
      items[1..].Fill(4);
      return items.Length * 10 + items[1] + items[2];
    }
    async Task<int> Initialize() {
      calls = 0;
      ReadOnlySpan<int> items = stackalloc[] { ++calls, await Next(), ++calls };
      return items[0] * 100 + items[1] * 10 + items[2];
    }
    async Task Invalid() { calls = 0; var items = stackalloc int[await Next()]; }
    int Calls() => calls;
  `);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Size'),38);
  assert.equal(await instance.invoke('Initialize'),123);
  await assert.rejects(instance.invoke('Invalid'),/Unsafe memory access/);
  assert.equal(instance.invoke('Calls'),0);
});

test('awaited collection expressions support span parameters, spreads and mutable slices',async t=>{
  const instance = await create(`
    int Read(ReadOnlySpan<int> values) => values.Slice(1)[0] + values[0];
    async Task<int> Run() {
      int n = Read([await Task.FromResult(5), ..await Task.FromResult(new[]{2,3})]);
      Span<int> items = [n, await Task.FromResult(9)];
      items.Slice(1).Fill(4);
      return items[0] * 10 + items[1];
    }
  `);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),74);
});

test('conditional delegate calls lift results and skip remaining awaited arguments and indexes',async t=>{
  const instance = await create(`
    async Task<int> Invoke(bool active) {
      int calls = 0;
      Func<int,int> fn = null;
      if (active) fn = n => n + 4;
      var value = (await Task.FromResult(fn))?.Invoke(await Task.FromResult(++calls));
      return value.GetValueOrDefault(8) * 10 + calls;
    }
    async Task<int> Index(bool active) {
      int calls = 0;
      Func<int,int[]> fn = null;
      if (active) fn = n => new int[]{ n, n + 1, n + 2 };
      var value = fn?.Invoke(await Task.FromResult(++calls))[await Task.FromResult(++calls)];
      return value.GetValueOrDefault(8) * 10 + calls;
    }
    async Task<int> Parenthesized() {
      Func<int,string> fn = null;
      try { return (fn?.Invoke(await Task.FromResult(5))).Length; }
      catch (NullReferenceException) { return -1; }
    }
  `);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Invoke',false),80);
  assert.equal(await instance.invoke('Invoke',true),51);
  assert.equal(await instance.invoke('Index',false),80);
  assert.equal(await instance.invoke('Index',true),32);
  assert.equal(await instance.invoke('Parenthesized'),-1);
});

test('awaited collection spreads enumerate before the next await, preserving boxed elements and ranges',async()=>{
  const calls = [];
  const script = await create(`
    IEnumerable<int> Stream() {
      try { Record(1); yield return 2; yield return 3; }
      finally { Record(2); }
    }
    async Task<int> Next(int n) { Record(n); await Task.Yield(); return n; }
    async Task<int> Read() {
      int[] input = [0, 4, 5, 6];
      int[] result = [..Stream(), await Next(3), ..await Task.FromResult(input[(await Next(1))..^1])];
      object[] boxed = [2L, 2.0];
      object[] copy = [await Next(7), ..await Task.FromResult(boxed)];
      if (copy[1] is not long || copy[2] is not double) return -1;
      return result.Length * 100 + result[3] * 10 + result[4];
    }`,{globals:{Record:value=>calls.push(value)}});
  assert.equal(await script.invoke('Read'),545);
  assert.deepEqual(calls,[1,2,3,1,7]);
});

test('awaited collection constructor arguments run before spreads and use the expected element type',async()=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Threading.Tasks;
    record Sample(int Id);
    class C {
      async Task<int> Read() {
        List<Sample> samples = [with(await Task.FromResult(5)), new(1), new(await Task.FromResult(2))];
        List<Sample> copy = [..await Task.FromResult(samples), new(3)];
        return copy.Count * 10 + copy[1].Id;
      }
    }`,'C');
  assert.equal(await script.invoke('Read'),32);
});

test('awaited switch arms and with initializers evaluate only the selected branch with its target type',async()=>{
  const calls = [];
  const script = await new CSharpInterpreter({globals:{Record:n=>calls.push(n)}}).createAsync(`
    using System.Threading.Tasks;
    record Point(int Id);
    record Sample(Point Position, int[] Values);
    class C {
      async Task<int> ReadValue(int n) { Record(n); await Task.Yield(); return n; }
      async Task<int> Read() {
        var original = new Sample(new Point(1), new int[] { 0 });
        var copy = (await ReadValue(2)) switch {
          int n when await ReadValue(n+1) == 3 => (await Task.FromResult(original)) with {
            Position = new(await ReadValue(4)),
            Values = [..original.Values, await ReadValue(5)]
          },
          _ => original with { Position = new(await ReadValue(-1)) }
        };
        return original.Position.Id * 100 + copy.Position.Id * 10 + copy.Values[1];
      }
    }`,'C');
  assert.equal(await script.invoke('Read'),145);
  assert.deepEqual(calls,[2,3,4,5]);
});

test('awaited initializers preserve projection types, tuple labels and nested array targets',async()=>{
  const script = await create(`
    class Point {
      public int Id;
      public Point(int id) { Id = id; }
    }
    async Task<int> Read() {
      var projection = new { Ratio = await Task.FromResult(5.0), Count = await Task.FromResult(2) };
      if (projection.Ratio / projection.Count != 2.5) return -1;
      var points = new Point[] { new(await Task.FromResult(3)), new(4) };
      var rows = new int[][] { [await Task.FromResult(5), ..await Task.FromResult(new int[] { 6 })] };
      int first = points[0].Id;
      var pair = (first, second: await Task.FromResult(rows[0][1]));
      return pair.first * 10 + pair.second;
    }`);
  assert.equal(await script.invoke('Read'),36);
});

test('awaited nested member initializers read the existing receiver once per write before its RHS',async()=>{
  const calls = [];
  const script = await create(`
    class Pair { public int A; public int B; }
    class Holder {
      public Pair Value = new Pair();
      public Pair Child { get { Record(0); return Value; } }
    }
    async Task<int> Next(int n) { Record(n); await Task.Yield(); return n; }
    async Task<int> Read() {
      var value = new Holder { Child = { A = await Next(1), B = await Next(2) } };
      return value.Value.A * 10 + value.Value.B;
    }`,{globals:{Record:value=>calls.push(value)}});
  assert.equal(await script.invoke('Read'),12);
  assert.deepEqual(calls,[0,1,0,2]);
});

test('Task.WhenAll accepts a deferred LINQ projection in source order', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    using System.Threading.Tasks;
    int[] values = [2, 4, 6];
    var jobs = values.Select(async n => n + await Task.FromResult(1));
    return await Task.WhenAll(jobs);`);
  assert.deepEqual(await script.invoke('Main'),[3,5,7]);
});

test('disposal interrupts blocked host promises and custom awaiters', {timeout:2000}, async () => {
  let release;
  const script = await create(`
    class Never {
      public Never GetAwaiter() => this;
      public bool IsCompleted => false;
      public void OnCompleted(Action done) => Register(done);
      public int GetResult() => 5;
    }
    async Task<int> Read() => await new Never();
    async Task<int> Host() => await Pending();`,
    {globals:{Register:callback=>{release = callback;},Pending:()=>new Promise(()=>{})}});
  const tasks = [script.invoke('Read'),script.invoke('Host')];
  script.dispose();
  for (const task of tasks) await assert.rejects(task,/disposed/);
  release();
});

test('a custom MoveNextAsync awaiter shares its caller budget across all resumptions', async () => {
  const script = await create(`
    class Sequence {
      public Sequence GetAsyncEnumerator() => this;
      public int Current => 2;
      public Sequence MoveNextAsync() => this;
      public Sequence GetAwaiter() => this;
      public bool IsCompleted => false;
      public void UnsafeOnCompleted(Action continuation) {
        Task.Run(continuation);
      }
      public bool GetResult() => true;
    }
    async Task<int> Read(int limit) {
      int value = 0;
      await foreach (var n in new Sequence()) {
        value += n;
        if (value >= limit) break;
      }
      return value;
    }`,{maxSteps:300});
  assert.equal(await script.invoke('Read',4),4);
  await assert.rejects(script.invoke('Read',10000),/Step limit/);
});

test('Task properties expose status and completed results without blocking', async () => {
  const script = await create(`
    async Task<int> Read() {
      var ready = Task.FromResult(11);
      if (!ready.IsCompleted || ready.Status != TaskStatus.RanToCompletion) return -1;
      var pending = Task.Run(() => ready.Result + 1);
      if (pending.IsCompleted || pending.Status != TaskStatus.WaitingToRun) return -2;
      await pending.ConfigureAwait(false);
      return pending.IsCompletedSuccessfully ? pending.Result : -3;
    }
    int Pending() => Task.Delay(10000).Result;
    async Task<bool> Fault() {
      var job = Task.Run(() => { throw new Exception("failed"); });
      try { await job; }
      catch (Exception) { return job.IsFaulted && job.Status == TaskStatus.Faulted && !job.IsCanceled; }
      return false;
    }`);
  try {
    assert.equal(await script.invoke('Read'),12);
    assert.equal(await script.invoke('Fault'),true);
    assert.throws(()=>script.invoke('Pending'),/pending/);
  } finally { script.dispose(); }
});

function threaded(body,options) {
  return new CSharpInterpreter(options).createAsync(
    'using System; using System.Threading; using System.Threading.Tasks; class C {' + body + '}');
}

test('canceling a source interrupts a delay and prevents queued work', async () => {
  const script = await threaded(`
    int count;
    async Task<bool> Read() {
      using var source = new CancellationTokenSource();
      var token = source.Token;
      var delay = Task.Delay(20000,token);
      var queue = Task.Run(() => count++,token);
      source.Cancel();
      if (!source.IsCancellationRequested || !token.IsCancellationRequested || !delay.IsCanceled) return false;
      try { await delay; } catch (OperationCanceledException) { count += 10; }
      try { await queue; } catch (TaskCanceledException) { count += 20; }
      try { token.ThrowIfCancellationRequested(); } catch (OperationCanceledException) { count += 30; }
      return count == 60 && queue.Status == TaskStatus.Canceled && !CancellationToken.None.CanBeCanceled;
    }`);
  try { assert.equal(await script.invoke('Read'),true); }
  finally { script.dispose(); }
});

test('Task.Delay accepts infinite waits, preserves cancellation tokens and recycles registrations',async t=>{
  const instance = await threaded(`
    async Task<int> Run() {
      for (int i=0; i<100; i++) {
        using var source = new CancellationTokenSource();
        var a = Task.Delay(Timeout.Infinite, source.Token);
        var b = Task.Delay(Timeout.InfiniteTimeSpan, source.Token);
        if (a.IsCompleted || b.IsCompleted) return -1;
        source.Cancel();
        if (!a.IsCanceled || !b.IsCanceled) return -2;
        try { await b; return -3; }
        catch (TaskCanceledException e) { if (e.CancellationToken != source.Token) return -4; }
      }
      return Task.Delay(-1,new CancellationToken(true)).IsCanceled ? 1 : 0;
    }
    Task Wait() => Task.Delay(-1);
    void Fill() { for (int i=0; i<64; i++) Task.Delay(Timeout.Infinite); }
  `);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),1);
  const wait = instance.invoke('Wait');
  assert.throws(()=>instance.invoke('Fill'),/Outstanding timer limit/);
  instance.dispose();
  await assert.rejects(wait,/disposed/i);
});

test('Task.Delay validates each overload and splits long TimeSpan waits without browser timer overflow',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const instance = await threaded(`
    Task timer;
    void Start() { timer = Task.Delay(TimeSpan.FromMilliseconds(4294967294L)); }
    bool Done() => timer.IsCompletedSuccessfully;
    int Validate() {
      int n = 0;
      try { Task.Delay(-2,new CancellationToken(true)); }
      catch (ArgumentOutOfRangeException e) { if (e.ParamName == "millisecondsDelay") n++; }
      try { Task.Delay(TimeSpan.FromMilliseconds(4294967295L)); }
      catch (ArgumentOutOfRangeException e) { if (e.ParamName == "delay") n++; }
      return n;
    }
  `);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Validate'),2);
  instance.invoke('Start');
  t.mock.timers.tick(2147483647);
  assert.equal(instance.invoke('Done'),false);
  t.mock.timers.tick(2147483646);
  assert.equal(instance.invoke('Done'),false);
  t.mock.timers.tick(1);
  assert.equal(instance.invoke('Done'),true);
});

test('a timed cancellation can be rescheduled or disabled before disposal', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const script = await threaded(`
    CancellationTokenSource source = new CancellationTokenSource(50);
    void Set(int n) => source.CancelAfter(n);
    bool Canceled() => source.Token.IsCancellationRequested;
  `);
  script.invoke('Set',-1);
  t.mock.timers.tick(100);
  assert.equal(script.invoke('Canceled'),false);
  script.invoke('Set',5);
  t.mock.timers.tick(5);
  assert.equal(script.invoke('Canceled'),true);
  script.dispose();
});

test('auto-reset signals are consumed once, waits never block and Increment updates its reference', async () => {
  const script = await threaded(`
    AutoResetEvent gate = new AutoResetEvent(false);
    int n = 5;
    int Poll() {
      gate.Set();
      if (!gate.WaitOne() || gate.WaitOne(0)) return -1;
      gate.Set();
      gate.Reset();
      if (gate.WaitOne(TimeSpan.Zero)) return -2;
      return Interlocked.Increment(ref n) + n;
    }
    bool Block() => gate.WaitOne();
  `);
  assert.equal(script.invoke('Poll'),12);
  assert.throws(()=>script.invoke('Block'),/Blocking waits/);
});

test('await preserves long arithmetic and signed promotion without inventing constants', async () => {
  const script = await create(`
    async Task<long> Wide() => 2147483647L + await Task.FromResult(1);
    async Task<long> Shift() => 1L << await Task.FromResult(53);
    async Task<long> Signed() => 4294967295U + await Task.FromResult(1);
    async Task<uint> Constant() => await Task.FromResult(4294967295U) + 1;
    async Task<long> Overflow() => checked(long.MaxValue + await Task.FromResult(1L));
  `);
  assert.equal(await script.invoke('Wide'),2147483648);
  assert.equal(await script.invoke('Shift'),9007199254740992n);
  assert.equal(await script.invoke('Signed'),4294967296);
  assert.equal(await script.invoke('Constant'),0);
  await assert.rejects(script.invoke('Overflow'),error=>error.value?.Name === 'OverflowException');
});

test('awaited floating operands retain their type through declarations and division', async () => {
  const script = await create(`
    async Task<double> Double() {
      var job = Task.FromResult(5d);
      var n = await job.ConfigureAwait(false);
      return n / 2;
    }
    async Task<double> Divide() => 5 / await Task.FromResult<double>(2);
    async Task<double> Lambda() => await Task.Run(async () => 5d) / 2;
    async Task<int> Integer() => await Task.FromResult(5) / 2;
    async Task<double> Update() {
      double n = 5;
      n /= await Task.FromResult(2);
      return n;
    }
  `);
  assert.equal(await script.invoke('Double'),2.5);
  assert.equal(await script.invoke('Divide'),2.5);
  assert.equal(await script.invoke('Lambda'),2.5);
  assert.equal(await script.invoke('Integer'),2);
  assert.equal(await script.invoke('Update'),2.5);
});

test('suspended calls keep overload, pattern and generic lambda argument hints', async () => {
  const script = await create(`
    string Kind(int n) => "int";
    string Kind(long n) => "long";
    string Pick(byte n) => "byte";
    string Pick(object n) => "object";
    R Apply<T,R>(T n, Func<T,R> fn) => fn(n);
    Task<R> ApplyAsync<T,R>(T n, Func<T,Task<R>> fn) => fn(n);
    async Task<string> Wide() => Kind(await Task.FromResult(5L));
    async Task<string> Variable() => Pick(await Task.FromResult(5));
    async Task<string> Pattern() {
      object value = await Task.FromResult(5L);
      return (await Task.FromResult(5L)) switch {
        int i => "int",
        long n when value is long => "long",
        _ => "other"
      };
    }
    async Task<int> Generic() => Apply(await Task.FromResult(2), n => n + 4);
    async Task<int> AsyncGeneric() => await ApplyAsync(await Task.FromResult(2), async n => n + 4);
  `);
  assert.equal(await script.invoke('Wide'),'long');
  assert.equal(await script.invoke('Variable'),'object');
  assert.equal(await script.invoke('Pattern'),'long');
  assert.equal(await script.invoke('Generic'),6);
  assert.equal(await script.invoke('AsyncGeneric'),6);
});

test('awaited logical operators evaluate user-defined true and false exactly once', async () => {
  let log = '';
  const script = await create(`
    class Gate(bool open) {
      public bool Open => open;
      public static bool operator true(Gate g) { Trace("T"); return g.Open; }
      public static bool operator false(Gate g) { Trace("F"); return !g.Open; }
      public static Gate operator &(Gate a, Gate b) { Trace("&"); return b; }
      public static Gate operator |(Gate a, Gate b) { Trace("|"); return b; }
    }
    async Task<Gate> Read(bool open) {
      Trace(open ? "1" : "0");
      await Task.Yield();
      return new Gate(open);
    }
    async Task<bool> And(bool first) {
      var gate = await Read(first) && await Read(false);
      return gate.Open;
    }
    async Task<bool> Or(bool first) {
      var gate = await Read(first) || await Read(true);
      return gate.Open;
    }
    async Task<int> Branch() => await Read(false) ? 1 : 2;
  `,{globals:{Trace:part=>{log += part;}}});
  for (const [method,arg,expected,trace] of [
    ['And',false,false,'0F'], ['And',true,false,'1F0&'],
    ['Or',true,true,'1T'], ['Or',false,true,'0T1|']
  ]) {
    log = '';
    assert.equal(await script.invoke(method,arg),expected);
    assert.equal(log,trace);
  }
  log = '';
  assert.equal(await script.invoke('Branch'),2);
  assert.equal(log,'0T');
});

test('async control flow, pattern guards and exception filters honor implicit bool', async () => {
  const script = await create(`
    class Flag(bool flag) {
      public bool Value => flag;
      public static implicit operator bool(Flag f) => f.Value;
    }
    Task<Flag> Read(bool value) => Task.FromResult(new Flag(value));
    async Task<int> Count() {
      int n = 0;
      if (await Read(false)) return -1;
      for (int i = 0; await Read(i < 2); i++) {
        if (++n > 2) return -2;
      }
      while (await Read(n < 3)) {
        if (++n > 3) return -3;
      }
      do { if (++n > 4) return -4; } while (await Read(false));
      return n;
    }
    async Task<int> Switch() {
      switch (1) {
        case 1 when await Read(false): return -1;
        default: break;
      }
      return 2 switch { 2 when await Read(false) => -2, _ => 2 };
    }
    async Task<int> Filter() {
      try { await Task.Yield(); throw new Exception(); }
      catch (Exception) when (new Flag(false)) { return -1; }
      catch (Exception) { return 1; }
    }
    async Task<bool> Or() => new Flag(false) || await Read(true);
    async Task<bool> And() => new Flag(true) && await Read(false);
  `);
  assert.equal(await script.invoke('Count'),4);
  assert.equal(await script.invoke('Switch'),2);
  assert.equal(await script.invoke('Filter'),1);
  assert.equal(await script.invoke('Or'),true);
  assert.equal(await script.invoke('And'),false);
});

test('boxed async returns keep their runtime type in snapshots, switches and short-circuit expressions',async()=>{
  const script = await create(`
    async Task<object> Compact() {
      object value = 2L;
      await Task.Yield();
      return value;
    }
    async Task<object> Floating() => await Task.FromResult(2.0);
    async Task<int> Read() {
      object left = await Compact();
      object copy = left ?? await Floating();
      if (copy is int || copy is not long) return -1;
      if ((await Compact()).GetType() != typeof(long)) return -2;
      if ((await Floating()) is not double) return -3;
      switch (await Compact()) {
        case int i: return -4;
        case long l: return await Floating() switch { int j => -5, double d => 1, _ => -6 };
      }
      return -7;
    }`);
  assert.equal(await script.invoke('Read'),1);
});

test('null-conditional assignments skip awaited indexes and operands and evaluate live receivers once',async t=>{
  const instance = await create(`
    class Data {
      public int Number = 1;
      public int[] Items = new int[] {1,2};
      public string Name;
    }
    int calls;
    Data target = new Data();
    Data Read(bool alive) { calls = calls*10+1; return alive ? target : null; }
    async Task<Data> ReadAsync(bool alive) { await Task.Yield(); return Read(alive); }
    async Task<int> Index() { calls = calls*10+2; await Task.Yield(); return 1; }
    async Task<int> Next() { calls = calls*10+3; await Task.Yield(); return 5; }
    async Task<string> Text() { calls = calls*10+4; await Task.Yield(); return "ok"; }
    async Task<int> Skip() {
      calls = 0;
      Read(false)?.Number = await Next();
      Read(false)?.Items[await Index()] += await Next();
      (await ReadAsync(false))?.Number += await Next();
      Read(false)?.Name ??= await Text();
      int[] items = null;
      items?[await Index()] = await Next();
      return calls;
    }
    async Task<int> Update() {
      calls = 0;
      (await ReadAsync(true))?.Items[await Index()] += await Next();
      return calls*10 + target.Items[1];
    }
    async Task<int> Coalesce() {
      calls = 0;
      Read(true)?.Name ??= await Text();
      Read(true)?.Name ??= await Text();
      return calls;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Skip'),1111);
  assert.equal(await instance.invoke('Update'),1237);
  assert.equal(await instance.invoke('Coalesce'),141);
});

test('null-conditional event assignments await only the selected add and remove arguments',async t=>{
  const instance = await create(`
    class Data {
      public int Count;
      public event Action Changed { add { Count+=2; } remove { Count-=1; } }
    }
    int calls;
    Data target = new Data();
    Data Read(bool alive) { calls++; return alive ? target : null; }
    async Task<Action> Next() { calls+=10; await Task.Yield(); return ()=>{}; }
    async Task<int> Run() {
      Read(false)?.Changed += await Next();
      Read(true)?.Changed += await Next();
      Read(true)?.Changed -= await Next();
      return calls*10 + target.Count;
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),231);
});

test('awaited indexes, stores, coalescing assignments and ordinary foreach keep object array element types',async()=>{
  const script = await create(`
    async Task<int> Read() {
      object[] items = new object[] { await Task.FromResult(3L), 3, null };
      int i = 0;
      items[await Task.FromResult(i++)] = await Task.FromResult(3.0);
      items[i++] = await Task.FromResult(3L);
      items[i++] ??= await Task.FromResult((short)3);
      if (i != 3 || items[0] is not double || items[1] is not long || items[2] is not short) return -1;
      object existing = items[0] ??= await Task.FromResult(9);
      if (existing is not double) return -2;
      int n = 0;
      foreach (var item in await Task.FromResult(items)) {
        await Task.Yield();
        n = n * 10 + (item switch { int x => 9, long y => 2, double z => 1, short w => 3, _ => 0 });
      }
      return n;
    }`);
  assert.equal(await script.invoke('Read'),123);
});

test('completed tasks and WhenAll retain boxed element types without leaking a failed TrySetResult',async()=>{
  const script = await create(`
    async Task<int> Read() {
      var first = Task.FromResult<object>(4L);
      object value = 4.0;
      var second = Task.FromResult(value);
      var third = new TaskCompletionSource<object>();
      var awaiter = third.Task.GetAwaiter();
      third.SetResult((short)4);
      if (third.TrySetResult(4)) return -1;
      if (first.Result is not long || second.Result is not double || third.Task.Result is not short) return -2;
      if ((await third.Task) is not short || (await first) is not long) return -3;
      if (awaiter.GetResult() is not short || ValueTask.FromResult<object>(4L).Result is not long) return -4;
      int n = 0;
      foreach (var item in await Task.WhenAll(first,second,third.Task)) {
        n = n * 10 + (item switch { long l => 1, double d => 2, short s => 3, _ => 0 });
      }
      return n;
    }`);
  assert.equal(await script.invoke('Read'),123);
});

test('await foreach tracks each yield independently for object and typed streams',async()=>{
  const script = await create(`
    async IAsyncEnumerable<object> Items() {
      yield return 4L;
      yield return await Task.FromResult(4.0);
      yield return 4;
    }
    async IAsyncEnumerable<long> Longs() {
      await Task.Yield();
      yield return 4;
    }
    async Task<int> Read() {
      int n = 0;
      await foreach (var item in Items()) {
        n = n * 10 + (item switch { long l => 1, double d => 2, int i => 3, _ => 0 });
      }
      await foreach (object item in Longs()) if (item is not long) return -1;
      return n;
    }`);
  assert.equal(await script.invoke('Read'),123);
});

test('TaskCompletionSource publishes a single result and WhenAny records the first completion synchronously', async () => {
  const script = await create(`
    async Task<int> Read() {
      var first = new TaskCompletionSource<int>();
      var second = new TaskCompletionSource<int>("job", TaskCreationOptions.RunContinuationsAsynchronously);
      var race = Task.WhenAny(first.Task, second.Task, second.Task);
      if (race.IsCompleted || second.Task.AsyncState != "job") return -1;
      if (!second.TrySetResult(13) || !race.IsCompletedSuccessfully) return -2;
      first.SetResult(5);
      if (race.Result != second.Task || second.TrySetResult(8) || second.TrySetCanceled()) return -3;
      try { second.SetResult(7); return -4; } catch (InvalidOperationException) {}
      return (await await race) / 2;
    }
    async Task<int> Nested() {
      var source = new TaskCompletionSource<Task<int>>();
      var result = Task.FromResult(11);
      source.SetResult(result);
      if (await source.Task != result) return -1;
      return await await source.Task;
    }`);
  assert.equal(await script.invoke('Read'),6);
  assert.equal(await script.invoke('Nested'),11);
});

test('TaskCompletionSource exposes faults and cancellation through generic and non-generic tasks', async () => {
  const script = await threaded(`
    async Task<int> Read() {
      var done = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
      done.SetResult();
      await done.Task;
      if (done.TrySetResult() || done.Task.CreationOptions != TaskCreationOptions.RunContinuationsAsynchronously) return -1;
      var failed = new TaskCompletionSource<int>();
      var canceled = new TaskCompletionSource();
      var token = new CancellationToken(true);
      var race = Task.WhenAny(failed.Task, canceled.Task);
      canceled.SetCanceled(token);
      if (race.Result != canceled.Task || !canceled.Task.IsCanceled) return -2;
      if (!failed.TrySetException(new FormatException("bad")) || !failed.Task.IsFaulted) return -3;
      int n = 0;
      try { await failed.Task; } catch (FormatException e) { if (e.Message == "bad") n++; }
      try { await canceled.Task; } catch (OperationCanceledException e) { if (e.CancellationToken == token) n += 2; }
      try { done.SetException(new Exception()); } catch (InvalidOperationException) { n += 4; }
      var plain = new TaskCompletionSource();
      if (!plain.TrySetCanceled()) return -4;
      try { await plain.Task; } catch (OperationCanceledException e) { if (e.CancellationToken == CancellationToken.None) n += 8; }
      return n;
    }`);
  assert.equal(await script.invoke('Read'),15);
});

test('pending completion sources are bounded and disposed, completed sources free capacity', async () => {
  const script = await create(`
    Task Wait() => new TaskCompletionSource().Task;
    void CompleteMany() {
      for (int i=0; i<300; i++) new TaskCompletionSource().SetResult();
    }
    void Many() {
      for (int i=0; i<300; i++) new TaskCompletionSource();
    }`);
  const waiting = script.invoke('Wait');
  try {
    script.invoke('CompleteMany');
    assert.throws(()=>script.invoke('Many'),/continuation limit/);
  }
  finally { script.dispose(); }
  await assert.rejects(waiting,/disposed/i);
});

test('Task.Wait observes completed tasks and polls pending ones without blocking the host',async t=>{
  const script = await threaded(`
    bool Check() {
      Task.CompletedTask.Wait();
      var source = new TaskCompletionSource<int>();
      if (source.Task.Wait(0) || source.Task.Wait(TimeSpan.Zero)) return false;
      source.SetResult(42);
      source.Task.Wait();
      if (!source.Task.Wait(0) || !source.Task.Wait(TimeSpan.FromSeconds(1))) return false;
      try { source.Task.Wait(-2); return false; }
      catch (ArgumentOutOfRangeException) { return source.Task.Result == 42; }
    }
    bool Cancel() {
      var token = new CancellationToken(true);
      var pending = new TaskCompletionSource().Task;
      Task.CompletedTask.Wait(token);
      if (pending.Wait(0,token)) return false;
      try { pending.Wait(token); return false; }
      catch (OperationCanceledException e) { return e.CancellationToken == token; }
    }
    void Block() => new TaskCompletionSource().Task.Wait();
    bool Timeout() => new TaskCompletionSource().Task.Wait(30);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Check'),true);
  assert.equal(script.invoke('Cancel'),true);
  for (const method of ['Block','Timeout']) assert.throws(()=>script.invoke(method),/pending.*await/);
});

test('Task.Wait aggregates script faults and cancellation while await rethrows the original exception',async t=>{
  const script = await threaded(`
    async Task<bool> Faults() {
      var first = new FormatException("bad");
      var last = new InvalidOperationException("later");
      var failed = Task.FromException(first);
      var pending = new TaskCompletionSource();
      var both = Task.WhenAll(Task.WhenAll(failed,failed),pending.Task);
      pending.SetException(last);
      try { both.Wait(); return false; }
      catch (AggregateException e) {
        if (e.InnerException != first || e.InnerExceptions.Count != 3 ||
            e.InnerExceptions[1] != first || e.InnerExceptions[2] != last) return false;
      }
      try { await both; return false; }
      catch (FormatException e) { return e == first; }
    }
    bool Canceled() {
      var token = new CancellationToken(true);
      try { Task.FromCanceled<int>(token).Wait(0); return false; }
      catch (AggregateException e) {
        return e.InnerExceptions.Count == 1 && e.InnerException is TaskCanceledException c &&
          c.CancellationToken == token;
      }
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(await script.invoke('Faults'),true);
  assert.equal(script.invoke('Canceled'),true);
});

test('Task.Wait charges repeated shared faults to the active execution budget',async t=>{
  const script = await threaded(`
    void Many() {
      Task task = Task.FromException(new FormatException("bad"));
      for (int i = 0; i < 16; i++) task = Task.WhenAll(task,task);
      try { task.Wait(); } catch (Exception) {}
    }
  `,{maxSteps:1500});
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Many'),/Step limit/);
});

test('Task.WaitAsync observes completion and releases timeouts without canceling the original task',async()=>{
  const script = await threaded(`
    async Task<int> Read() {
      var source = new TaskCompletionSource<object>();
      var token = new CancellationTokenSource();
      var pending = source.Task.WaitAsync(token.Token);
      var other = source.Task.WaitAsync(TimeSpan.FromSeconds(30),token.Token);
      if (source.Task.WaitAsync(CancellationToken.None) != source.Task) return -1;
      token.Cancel();
      if (!pending.IsCanceled || !other.IsCanceled || source.Task.IsCompleted) return -2;
      try { await pending; return -3; }
      catch (TaskCanceledException e) { if (e.CancellationToken != token.Token) return -4; }
      var success = source.Task.WaitAsync(TimeSpan.FromSeconds(30));
      source.SetResult(5L);
      if (!success.IsCompletedSuccessfully || success.Result is not long || (await success) is not long) return -5;
      if (source.Task.WaitAsync(TimeSpan.Zero,token.Token) != source.Task) return -6;
      return 1;
    }
    async Task<int> Timeout() {
      var source = new TaskCompletionSource<int>();
      var immediate = source.Task.WaitAsync(TimeSpan.Zero);
      if (!immediate.IsFaulted) return -1;
      try { await immediate; return -2; } catch (TimeoutException) {}
      try { await source.Task.WaitAsync(TimeSpan.FromMilliseconds(1)); return -3; } catch (TimeoutException) {}
      try { source.Task.WaitAsync(TimeSpan.FromMilliseconds(-2)); return -4; } catch (ArgumentOutOfRangeException) {}
      source.SetResult(6);
      return await source.Task;
    }
    async Task<int> Fault() {
      var source = new TaskCompletionSource();
      var wait = source.Task.WaitAsync(TimeSpan.FromSeconds(30));
      source.SetException(new FormatException("bad"));
      try { await wait; } catch (FormatException) { return 7; }
      return -1;
    }`);
  try {
    assert.equal(await script.invoke('Read'),1);
    assert.equal(await script.invoke('Timeout'),6);
    assert.equal(await script.invoke('Fault'),7);
  } finally { script.dispose(); }
});

test('WaitAsync shares timer limits, recycles completed registrations and rejects outstanding waits on disposal',async()=>{
  const script = await create(`
    Task Pending() => new TaskCompletionSource().Task.WaitAsync(TimeSpan.FromSeconds(30));
    void Many() {
      for (int i=0; i<100; i++) {
        var source = new TaskCompletionSource();
        source.Task.WaitAsync(TimeSpan.FromSeconds(30));
        source.SetResult();
      }
    }
    void Exhaust() { for (int i=0; i<65; i++) Pending(); }`);
  const waiting = script.invoke('Pending');
  try {
    script.invoke('Many');
    assert.throws(()=>script.invoke('Exhaust'),/Outstanding timer limit/);
  } finally { script.dispose(); }
  await assert.rejects(waiting,/disposed/i);
});

test('WhenAll publishes its terminal state synchronously, including duplicate inputs and late faults',async()=>{
  const script = await threaded(`
    async Task<int> Read() {
      var a = Task.FromResult(1);
      if (Task.WhenAll(a,a).Result.Length != 2) return -1;
      var b = new TaskCompletionSource<int>();
      var all = Task.WhenAll(b.Task,a,b.Task);
      if (all.IsCompleted) return -2;
      b.SetResult(7);
      if (!all.IsCompletedSuccessfully || all.Result[2] != 7) return -3;
      var end = new TaskCompletionSource<int>();
      var failed = Task.WhenAll(Task.FromCanceled<int>(new CancellationToken(true)),end.Task);
      if (failed.IsCompleted) return -4;
      end.SetException(new FormatException());
      if (!failed.IsFaulted) return -5;
      try { await failed; } catch (FormatException) { return all.Result[0] + all.Result[1]; }
      return -6;
    }`);
  assert.equal(await script.invoke('Read'),8);
});

test('WhenEach observes completion order before enumeration and preserves duplicates and task identity',async()=>{
  const script = await create(`
    async Task<int> Read() {
      var first = new TaskCompletionSource<int>();
      var second = new TaskCompletionSource<int>();
      var jobs = Task.WhenEach(first.Task,second.Task,first.Task);
      second.SetResult(5);
      first.SetResult(3);
      int n = 0;
      await foreach (var task in jobs.ConfigureAwait(false)) {
        if (task != first.Task && task != second.Task) return -1;
        n = n * 10 + (await task) / 2;
      }
      await foreach (var task in jobs) return -2;
      return n;
    }
    async Task<int> Move() {
      var source = new TaskCompletionSource<int>();
      await using var it = Task.WhenEach(source.Task).GetAsyncEnumerator();
      var next = it.MoveNextAsync();
      if (next.IsCompleted) return -1;
      source.SetResult(7);
      if (!await next || it.Current != source.Task || await it.MoveNextAsync()) return -2;
      return 7;
    }`);
  assert.equal(await script.invoke('Read'),211);
  assert.equal(await script.invoke('Move'),7);
});

test('WhenEach yields canceled and faulted inputs and cancels only the enumeration',async()=>{
  const script = await threaded(`
    async Task<int> Read() {
      var token = new CancellationToken(true);
      var jobs = new Task<int>[] {Task.FromCanceled<int>(token),Task.FromException<int>(new FormatException())};
      int n = 0;
      await foreach (var task in Task.WhenEach(jobs)) {
        if (task.IsCanceled) n++;
        if (task.IsFaulted) n += 2;
      }
      try { await foreach (var task in Task.WhenEach(jobs).WithCancellation(token)) return -1; }
      catch (OperationCanceledException) { n += 4; }
      using var source = new CancellationTokenSource();
      var pending = new TaskCompletionSource<int>();
      await using var it = Task.WhenEach(pending.Task).GetAsyncEnumerator(source.Token);
      var next = it.MoveNextAsync();
      source.Cancel();
      try { await next; }
      catch (OperationCanceledException e) { if (e.CancellationToken == source.Token) n += 8; }
      pending.SetResult(1);
      return n + await pending.Task;
    }`);
  assert.equal(await script.invoke('Read'),16);
});

test('WhenEach releases unfinished inputs on break and bounds outstanding sequences until disposal',async()=>{
  const script = await create(`
    TaskCompletionSource<int> source = new TaskCompletionSource<int>();
    async Task Read() {
      for (int i=0; i<300; i++) {
        await foreach (var task in Task.WhenEach(Task.FromResult(i),source.Task)) break;
      }
    }
    async Task Wait() { await foreach (var task in Task.WhenEach(source.Task)) {} }
    void Fill() { for (int i=0; i<300; i++) Task.WhenEach(source.Task); }`);
  await script.invoke('Read');
  const wait = script.invoke('Wait');
  assert.throws(()=>script.invoke('Fill'),/continuation limit/);
  script.dispose();
  await assert.rejects(wait,/disposed/i);
});

test('WhenAny preserves the winning task identity and does not flatten nested results', async () => {
  const script = await create(`
    async Task<int> Read() {
      var slow = Task.Delay(20000);
      var fast = Task.Run(() => 17);
      var winner = await Task.WhenAny(slow, fast);
      if (winner != fast || slow.IsCompleted) return -1;
      var nested = Task.FromResult(fast);
      if (nested.Result != fast || await nested != fast) return -2;
      return await fast;
    }
    async Task<int> Immediate() {
      var jobs = new[] { Task.FromResult(5), Task.FromResult(7) };
      return await await Task.WhenAny(jobs);
    }
    async Task<Task<int>> Choose() =>
      await Task.WhenAny(Task.FromResult(11),Task.FromResult(12));
    async Task<int> Chosen() => await await Choose();
    bool Empty() {
      try { Task.WhenAny(Array.Empty<Task>()); }
      catch (ArgumentException) { return true; }
      return false;
    }`);
  try {
    assert.equal(await script.invoke('Read'),17);
    assert.equal(await script.invoke('Immediate'),5);
    assert.equal(await script.invoke('Chosen'),11);
    assert.equal(script.invoke('Empty'),true);
  } finally { script.dispose(); }
});

test('WhenAny succeeds even when the first completed task failed or was canceled', async () => {
  const script = await threaded(`
    async Task<int> Read() {
      var failed = Task.FromException<int>(new FormatException("bad"));
      var canceled = Task.FromCanceled<int>(new CancellationToken(true));
      var first = await Task.WhenAny(failed,canceled);
      if (!first.IsFaulted || !canceled.IsCanceled) return -1;
      int n = 0;
      try { await first; } catch (FormatException) { n += 1; }
      try { await Task.WhenAll(canceled,failed); } catch (FormatException) { n += 2; }
      try { await ValueTask.FromCanceled<int>(new CancellationToken(true)); }
      catch (OperationCanceledException) { n += 4; }
      try { Task.FromCanceled(CancellationToken.None); }
      catch (ArgumentOutOfRangeException) { n += 8; }
      try { await ValueTask.FromException<int>(new ArgumentException("bad")).AsTask(); }
      catch (ArgumentException) { n += 16; }
      return n;
    }`);
  assert.equal(await script.invoke('Read'),31);
});

test('awaiter notifications share the original budget and stop on disposal', async () => {
  const calls = [], errors = [];
  const script = await create(`
    void Schedule() {
      var ready = ValueTask.FromResult(11).AsTask().GetAwaiter();
      if (ready.IsCompleted) ready.OnCompleted(() => Record(ready.GetResult()));
      Task.CompletedTask.GetAwaiter().UnsafeOnCompleted(() => { while (true) {} });
    }
    async Task Wait() {
      var pending = Pending();
      pending.GetAwaiter().OnCompleted(() => Record(-1));
      await Task.WhenAny(pending,Task.Delay(20000));
    }`,{maxSteps:150,onError:e=>errors.push(e),globals:{
      Pending:()=>new Promise(()=>{}),Record:value=>calls.push(value)
    }});
  script.invoke('Schedule');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,[11]);
  assert.match(errors[0].message,/Step limit/);
  const wait = script.invoke('Wait');
  script.dispose();
  await assert.rejects(wait,/disposed/);
  assert.deepEqual(calls,[11]);
});

test('ref, in and out argument locations remain live across later awaits', async () => {
  const script = await create(`
    int number = 10;
    int[] cells = [10,20];
    int Add(ref int target, int n) => target += n;
    int Read(in int target, int n) => target + n;
    int Copy(int value, int n) => value + n;
    int Write(out int value, int n) => value = n * 2;
    async Task<int> Change() {
      await Task.Yield();
      number = 100;
      cells[0] = 100;
      return 5;
    }
    async Task<int> Local() {
      int n = 1;
      Add(ref n, await Task.FromResult(5));
      return n;
    }
    async Task<int> ReadField() {
      number = 10;
      return Read(in number,await Change());
    }
    async Task<int> ReadImplicit() {
      number = 10;
      return Read(number,await Change());
    }
    async Task<int> CopyField() {
      number = 10;
      return Copy(number,await Change());
    }
    async Task<int> ReadArray() {
      cells[0] = 10;
      return Read(in cells[0],await Change());
    }
    async Task<int> Update() {
      cells[0] = 10;
      Add(ref cells[await Task.FromResult(0)],await Change());
      return cells[0];
    }
    async Task<int> WriteOut() {
      Write(out var output,await Change());
      return output + Write(out _,await Change());
    }`);
  assert.equal(await script.invoke('Local'),6);
  assert.equal(await script.invoke('ReadField'),105);
  assert.equal(await script.invoke('ReadImplicit'),105);
  assert.equal(await script.invoke('CopyField'),15);
  assert.equal(await script.invoke('ReadArray'),105);
  assert.equal(await script.invoke('Update'),105);
  assert.equal(await script.invoke('WriteOut'),20);
});

test('suspended constructors and calls capture receiver and index exactly once', async () => {
  const log = [];
  const script = await create(`
    class Sample {
      public Sample(ref int target, int value) { target += value; }
    }
    int[] cells = [4];
    int[] Locate() { Trace("receiver"); return cells; }
    int Index() { Trace("index"); return 0; }
    async Task<int> Replace() {
      Trace("before");
      await Task.Yield();
      cells = new int[] {100};
      Trace("after");
      return 5;
    }
    void Set(out int target, int n) { target = n; }
    async Task<int> Read() {
      var first = cells;
      var item = new Sample(ref Locate()[Index()], await Replace());
      var second = cells;
      Set(out Locate()[Index()], await Replace());
      return first[0] + second[0] + cells[0];
    }`,{globals:{Trace:step=>log.push(step)}});
  assert.equal(await script.invoke('Read'),114);
  assert.deepEqual(log,['receiver','index','before','after','receiver','index','before','after']);
});

test('ref returns after await are valid but unsafe references cannot cross a suspension', async () => {
  const script = await create(`
    int n = 10;
    ref int Get() => ref n;
    ref int Cell => ref n;
    int Add(ref int value,int other) => value += other;
    int Reverse(int other,ref int value) => value += other;
    async Task<int> Safe() => Reverse(await Task.FromResult(5),ref Get());
    async Task<int> Returned() => Add(ref Get(),await Task.FromResult(1));
    async Task<int> Property() => Add(ref Cell,await Task.FromResult(1));
    async Task<int> Local() {
      ref int alias = ref n;
      return Add(ref alias,await Task.FromResult(1));
    }
    async Task<int> Earlier() {
      ref int alias = ref n;
      return Reverse(await Task.FromResult(1),ref alias);
    }`);
  assert.equal(await script.invoke('Safe'),15);
  for (const name of ['Returned','Property','Local','Earlier'])
    await assert.rejects(script.invoke(name),/Cannot preserve a ref/);
});
