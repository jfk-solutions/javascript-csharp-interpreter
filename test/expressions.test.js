import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { createSession } from '../src/runtime/instance.js';
import { compositeKinds } from '../src/runtime/composites.js';

test('compiled expression delegates retain entry bindings and expire independently of shared tree data',async t=>{
  const session = await new CSharpInterpreter({globals:{Owner:1}}).createSessionAsync(`
    using System;
    using System.Linq.Expressions;
    class Probe {
      static Expression<Func<int>> shared;
      public static int Value() => Owner;
      public void Publish() {
        var call = Expression.Call(typeof(Probe).GetMethod("Value"));
        shared = Expression.Lambda<Func<int>>(call);
      }
      public Func<int> Build() => shared.Compile();
      public Func<int> Capture(int offset) {
        Expression<Func<int>> tree = () => offset + Value();
        return tree.Compile();
      }
      public int Run(Func<int> fn) => fn() * 100 + Owner;
      public object Dynamic(Func<int> fn) => fn.DynamicInvoke();
    }`);
  t.after(()=>session.dispose());
  const globals = {Owner:10};
  const first = session.createWithBindings({globals},'Probe');
  const other = session.createWithBindings({globals:{Owner:20}},'Probe');
  first.invoke('Publish');
  const compiled = first.invoke('Build'), captured = first.invoke('Capture',3);
  globals.Owner = 11;
  assert.equal(compiled(),11);
  assert.equal(other.invoke('Run',compiled),1120);
  assert.equal(other.invoke('Dynamic',captured),14);
  first.dispose();
  for (const fn of [compiled,captured]) {
    assert.throws(()=>fn(),/disposed/i);
    assert.throws(()=>other.invoke('Run',fn),/disposed/i);
    assert.throws(()=>other.invoke('Dynamic',fn),/disposed/i);
  }
  assert.equal(other.invoke('Build')(),20);
});

test('typed collection index assignments convert keys and values once before and after await',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Threading.Tasks;
    class Token {
      public static string Log = "";
      public int Value;
      public static implicit operator Token(int n) { Log += "v"+n; return new Token { Value = n }; }
    }
    struct Key {
      public int Value;
      public static implicit operator Key(int n) { Token.Log += "k"+n; return new Key { Value = n }; }
    }
    struct Pos {
      public static implicit operator int(Pos p) { Token.Log += "i"; return 0; }
    }
    class App {
      public string ListIndex() {
        Token.Log = "";
        var a = new List<Token>{null};
        var result = a[new Pos()] = 5;
        return Token.Log + "/" + result.Value + "/" + a[0].Value;
      }
      public string Init() {
        Token.Log = "";
        var d = new Dictionary<Key,Token> { [1] = 2 };
        var x = d[1];
        return Token.Log + "/" + (x is Token);
      }
      public string Coalesce() {
        Token.Log = "";
        var items = new List<Token>{null};
        var a = items[0] ??= 2;
        var b = items[0] ??= 3;
        return Token.Log + "/" + (a is Token) + "/" + (a == b);
      }
      public async Task<string> Later() {
        Token.Log = "";
        var d = new Dictionary<Key,Token> { [await Task.FromResult(1)] = await Task.FromResult(2) };
        var items = new List<Token>{null};
        var a = items[0] = await Task.FromResult(3);
        var x = d[1];
        return Token.Log + "/" + (x is Token) + "/" + (a is Token);
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('ListIndex'),'iv5/5/5');
  assert.equal(instance.invoke('Init'),'k1v2k1/True');
  assert.equal(instance.invoke('Coalesce'),'v2/True/True');
  assert.equal(await instance.invoke('Later'),'k1v2v3k1/True/True');
});

test('typed collection spreads convert each element before reading the next one',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Threading.Tasks;
    class Token {
      public static string Log = "";
      public int Value;
      public static implicit operator Token(int n) { Log += n; return new Token { Value = n }; }
    }
    [System.Runtime.CompilerServices.InlineArray(2)]
    struct Pair { int field; }
    class App {
      static int[] Source() { Token.Log += "s"; return [2,3]; }
      IEnumerable<int> Stream() {
        Token.Log += "a";
        yield return 2;
        Token.Log += "b";
        yield return 3;
      }
      public string Run() {
        Token.Log = "";
        List<Token> tokens = [1,..Source(),4];
        return Token.Log + "/" + tokens[1].Value + "/" + tokens[2].Value;
      }
      public async Task<string> Later() {
        Token.Log = "";
        Token[] tokens = [1,..await Task.FromResult(Source()),4];
        return Token.Log + "/" + tokens[1].Value + "/" + tokens[2].Value;
      }
      public string Inline() {
        Token.Log = "";
        Pair pair = default;
        pair[0] = 2; pair[1] = 3;
        Token[] tokens = [1,..pair,4];
        return Token.Log;
      }
      public string Lazy() {
        Token.Log = "";
        List<Token> tokens = [1,..Stream(),4];
        return Token.Log;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'1s234/2/3');
  assert.equal(await instance.invoke('Later'),'1s234/2/3');
  assert.equal(instance.invoke('Inline'),'1234');
  assert.equal(instance.invoke('Lazy'),'1a2b34');
});

test('typed collection conversions run in source order across await and named arguments',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Threading.Tasks;
    class Token {
      public static string Log = "";
      public static implicit operator Token(int n) { Log += n; return new Token(); }
    }
    class App {
      int Key() { Token.Log += "k"; return 1; }
      public async Task<string> Run() {
        var map = new Dictionary<int,Token>();
        map.Add(value: await Task.FromResult(2), key: Key());
        var items = new List<Token>();
        items.Add(3);
        return $"{Token.Log}/{map[1] is Token}/{items[0] is Token}";
      }
    }`,'App');
  try { assert.equal(await instance.invoke('Run'),'2k3/True/True'); }
  finally { instance.dispose(); }
});

function run(body,options) {
  return new CSharpInterpreter(options).create('class Demo { object Run() {' + body + '} }').invoke('Run');
}

test('qualified CLR static properties and factories retain the closed generic receiver without imports',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    class Demo {
      string Run() {
        var ints = System.Buffers.ArrayPool<int>.Shared.Rent(1);
        var bytes = System.Buffers.ArrayPool<byte>.Create(16, 1).Rent(2);
        return $"{ints.GetType().Name}/{bytes.GetType().Name}";
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'Int32[]/Byte[]');
});

test('namespace and closed type aliases select the same generic statics across mixed script and CLR namespaces',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using Pool = System.Buffers.ArrayPool<System.Int32>;
    using Buffers = System.Buffers;
    namespace System.Buffers { class LocalType {} }
    class Demo {
      string Run() {
        var ints = Pool.Shared;
        var bytes = Buffers::ArrayPool<byte>.Shared;
        var sameInts = System.Buffers.ArrayPool<int>.Shared;
        var sameBytes = global::System.Buffers.ArrayPool<byte>.Shared;
        return $"{object.ReferenceEquals(ints,sameInts)}/{object.ReferenceEquals(bytes,sameBytes)}/{object.ReferenceEquals(ints,bytes)}";
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'True/True/False');
});

test('Index and Range indexers take precedence over implicit length-based access',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Data {
      public int Length => throw new Exception("Length was read");
      int n;
      public int this[Index i] { get=>n+i.Value; set=>n=value-i.Value; }
      public int this[Range r] { get=>n+r.Start.Value; set=>n=value-r.End.Value; }
    }
    class App {
      int Run() {
        var a = new Data();
        a[^2] = 8;
        a[1..3] += 4;
        return a[^1];
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),9);
});

test('implicit slices read Count once when necessary and leave bounds checking to Slice',t=>{
  const instance = new CSharpInterpreter().create(`
    class Data {
      public int Reads;
      public int Count { get { Reads++; return 6; } }
      public int Slice(int start,int length) => start*10+length;
      public int this[int pos] => pos;
    }
    class App {
      string Run() {
        var d = new Data();
        return $"{d[1..3]},{d.Reads},{d[1..^2]},{d.Reads},{d[..]},{d.Reads},{d[^2]},{d.Reads},{d[7..3]}";
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'12,0,13,1,6,2,4,3,66');
});

test('stored Index and Range values expose offsets and work as array keys',()=>{
  assert.equal(run(`
    var a = new int[]{1,2,3,4};
    System.Index i = 1;
    var j = new System.Index(1,true);
    var r = new System.Range(i,j);
    var (start,count) = r.GetOffsetAndLength(a.Length);
    return $"{a[i]},{a[j]},{a[r].Length},{start},{count},{r.Start.Value},{r.End.IsFromEnd},{a[System.Range.All].Length}";
  `),'2,4,2,1,2,1,True,4');
});

test('Index and Range retain type identity when boxed and have zero-valued defaults',()=>{
  assert.equal(run(`
    object index = ^2, range = 1..^1;
    return index is System.Index && range is System.Range && index is not System.Range
      && default(System.Index).Equals(System.Index.Start)
      && default(System.Range).ToString() == "0..0";
  `),true);
});

test('compiled constructors preserve overloads and initialize fresh instances in binding order', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Box {
      public static int Count;
      public string Label;
      public int Value;
      public int Total { set { Value += value; } }
      public Box(object text) { Count++; Label = "object"; }
      public Box(string text) { Count++; Label = "string"; }
    }
    class Demo {
      string Run() {
        var ctor = typeof(Box).GetConstructor(new[] { typeof(object) });
        var fresh = Expression.New(ctor, Expression.Constant("text"));
        var n = Expression.Parameter(typeof(int), "n");
        var field = Expression.Bind(typeof(Box).GetField("Value"), n);
        var property = Expression.Bind(typeof(Box).GetProperty("Total"), Expression.Add(n, Expression.Constant(1)));
        var body = Expression.MemberInit(fresh, field, property);
        var create = Expression.Lambda<Func<int, Box>>(body, n).Compile();
        int before = Box.Count;
        var first = create(2);
        var second = create(5);
        return $"{before}/{Box.Count}/{first.Label}/{first.Value}/{second.Value}";
      }
      object Unbound() {
        var ctor = typeof(Box).GetConstructor(new[] { typeof(string) });
        var arg = Expression.Parameter(typeof(string), "unbound");
        return Expression.Lambda<Func<Box>>(Expression.New(ctor, arg)).Compile();
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'0/2/object/5/11');
  assert.throws(()=>instance.invoke('Unbound'),/Unbound expression parameter/);
});

test('compiled constructors cannot invoke host factories through type descriptors', async t=>{
  let calls = 0;
  const instance = await new CSharpInterpreter({classes:{External:()=>{ calls++; return {}; }}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Demo {
      object Run() {
        var body = Expression.New(typeof(External));
        return Expression.Lambda<Func<object>>(body).Compile()();
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.throws(()=>instance.invoke('Run'),/script|constructor|type/i);
  assert.equal(calls,0);
});

test('expression powers bind Math.Pow, lift nullable operands and update a single array location', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Demo {
      string Inspect() {
        var x = Expression.Parameter(typeof(double), "x");
        var power = Expression.Power(x, Expression.Constant(3.0));
        var cube = Expression.Lambda<Func<double,double>>(power,x).Compile();
        return $"{power.Method.DeclaringType.Name}.{power.Method.Name}/{power.Type.Name}/{power.ToString()}/{cube(-2)}";
      }
      double? Lifted(double? value) {
        var x = Expression.Parameter(typeof(double?), "x");
        var power = Expression.MakeBinary(ExpressionType.Power,x,x);
        return Expression.Lambda<Func<double?,double?>>(power,x).Compile()(value);
      }
      double Update(double[] values) {
        var array = Expression.Parameter(typeof(double[]), "values");
        var i = Expression.Variable(typeof(int), "i");
        var slot = Expression.ArrayAccess(array, Expression.PostIncrementAssign(i));
        var update = Expression.PowerAssign(slot, Expression.Constant(0.5));
        var block = Expression.Block(new[] { i }, update);
        return Expression.Lambda<Func<double[],double>>(block,array).Compile(true)(values);
      }
      object Invalid() => Expression.Power(Expression.Constant(2),Expression.Constant(3));
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Inspect'),'Math.Pow/Double/(x ** 3)/-8');
  assert.equal(instance.invoke('Lifted',null),null);
  assert.equal(instance.invoke('Lifted',3),27);
  const values = [16,25];
  assert.equal(instance.invoke('Update',values),4);
  assert.deepEqual(values,[4,25]);
  assert.throws(()=>instance.invoke('Invalid'),error=>error.value?.Name==='InvalidOperationException');
});

test('compiled expression blocks keep variables local and evaluate writable indexes once', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Demo {
      int Update(int[] items) {
        var array = Expression.Parameter(typeof(int[]), "v");
        var index = Expression.Variable(typeof(int), "v");
        var element = Expression.ArrayAccess(array, Expression.PostIncrementAssign(index));
        var body = Expression.Block(new[] { index },
          Expression.AddAssign(element, Expression.Constant(3)),
          Expression.AddAssign(element, Expression.Constant(2)),
          index);
        return Expression.Lambda<Func<int[], int>>(body, array).Compile()(items);
      }
      int Invalid() {
        var n = Expression.Variable(typeof(int), "n");
        var inner = Expression.Block(new[] { n }, Expression.PreIncrementAssign(n));
        return Expression.Lambda<Func<int>>(Expression.Block(inner,n)).Compile()();
      }
      int Checked(int start) {
        var n = Expression.Parameter(typeof(int), "n");
        var update = Expression.AddAssignChecked(n, Expression.Constant(1));
        return Expression.Lambda<Func<int,int>>(update, n).Compile()(start);
      }
    }`);
  t.after(()=>instance.dispose());
  const items = [4,5];
  assert.equal(instance.invoke('Update',items),2);
  assert.deepEqual(items,[7,7]);
  assert.throws(()=>instance.invoke('Invalid'),/unbound|not bound|not defined/i);
  assert.equal(instance.invoke('Checked',4),5);
  assert.throws(()=>instance.invoke('Checked',2147483647),/overflow/i);
});

test('compiled assignments use a single getter and setter for each compound property update',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Counter {
      int storage;
      public int Reads, Writes;
      public int Value {
        get { Reads++; return storage; }
        set { Writes++; storage = value; }
      }
    }
    class Demo {
      Func<Counter,int> Build() {
        var input = Expression.Parameter(typeof(Counter), "counter");
        var value = Expression.Property(input, "Value");
        var body = Expression.Block(
          Expression.Assign(value,Expression.Constant(1)),
          Expression.AddAssign(value,Expression.Constant(5)),
          Expression.PostIncrementAssign(value));
        return Expression.Lambda<Func<Counter,int>>(body,input).Compile();
      }
      string Run() {
        var counter = new Counter();
        int previous = Build()(counter);
        return $"{previous}/{counter.Reads}/{counter.Writes}/{counter.Value}";
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'6/2/3/7');
  let writes = 0;
  const fake = {set Value(value) { writes++; }};
  assert.throws(()=>instance.invoke('Build')(fake),/receiver|argument|convert/i);
  assert.equal(writes,0);
});

test('generic calls infer nested collection elements without evaluating spread sources twice', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Demo {
      int calls;
      long[] Empty(){ calls++; return []; }
      string Names<T>(T[] data) => typeof(T).Name + ":" + data.Length;
      string Matrix<T>(List<T[]> rows) => typeof(T).Name + ":" + rows[2].Length;
      string Pair<T>(T[] left,T[] right) => typeof(T).Name + ":" + left.Length + right.Length;
      string SpanName<T>(ReadOnlySpan<T> data) => typeof(T).Name + ":" + data.Length;
      string Nested<T>(T[][] data) => typeof(T).Name + ":" + data.Length;
      string Run() {
        var a = Names([1, ..Empty(), 2]);
        var b = Names([..new[] {1,2L}]);
        var c = Matrix([[], [2], [3L,4]]);
        var d = Pair(right: [], left: [.. "abc"]);
        var e = SpanName([1, 2, 3]);
        var f = Nested([[],[1,2], [3]]);
        return $"{a}/{b}/{c}/{d}/{e}/{f}/{calls}";
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'Int64:2/Int64:2/Int64:2/Char:30/Int32:3/Int32:3/1');
});

test('generic collection builders infer the element type before constructing a value', async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections;
    using System.Collections.Generic;
    using System.Runtime.CompilerServices;
    [CollectionBuilder(typeof(Factory), "Create")]
    class Box<T> : IEnumerable<T> {
      public T[] Items;
      public Box(T[] items) { Items=items; }
      public IEnumerator<T> GetEnumerator(){ foreach (T item in Items) yield return item; }
      IEnumerator IEnumerable.GetEnumerator()=>GetEnumerator();
    }
    static class Factory {
      public static Box<T> Create<T>(ReadOnlySpan<T> span)=>new Box<T>(span.ToArray());
    }
    class Demo {
      string Label<T>(Box<T> b) => typeof(T).Name + ":" + b.Items.Length;
      string Run()=>Label([1,2L]);
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'Int64:2');
});

test('typed interpolation dispatches named alignment and format on generic handlers', t=>{
  const instance = new CSharpInterpreter().create(`
    using System.Runtime.CompilerServices;
    [InterpolatedStringHandler]
    public struct Writer {
      public string Text;
      public Writer(int length,int holes) { Text = "plain"; }
      public Writer(int length,int holes,out bool enabled) {
        Text = $"{length}|{holes}";
        enabled = true;
      }
      public void AppendLiteral(string s) { Text += "/" + s; }
      public void AppendFormatted<T>(T value, int alignment = 0, string format = "-") {
        Text += $"/{value}|{alignment}|{format}";
      }
    }
    class Demo {
      string Run() {
        Writer w = $"{{😅}}{2:X}{3,-4}{4,5:D2}!";
        return w.Text;
      }
      string Fixed() { Writer w = @$"{{ok}}"; return w.Text; }
      string Empty() { Writer w = $""; return w.Text; }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'5|3/{😅}/2|0|X/3|-4|-/4|5|D2/!');
  assert.equal(instance.invoke('Fixed'),'4|0/{ok}');
  assert.equal(instance.invoke('Empty'),'0|0');
});

test('handler aliases use a plain constructor when the out parameter is not bool', t=>{
  const instance = new CSharpInterpreter().create(`
    using Mark = System.Runtime.CompilerServices.InterpolatedStringHandlerAttribute;
    [Mark]
    class Text {
      public string Built;
      public Text(int a, int b, out int enabled) { Built = "wrong"; enabled = 1; }
      public Text(int a, int b) { Built = "plain"; }
      public void AppendFormatted(int i) { Built += i; }
    }
    class Demo { string Run() { Text t = $"{123}"; return t.Built; } }
  `,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'plain123');
});

test('handler constructor and append gates suppress remaining interpolation side effects', t=>{
  const instance = new CSharpInterpreter().create(`
    [System.Runtime.CompilerServices.InterpolatedStringHandlerAttribute]
    struct Gate {
      public string Trace;
      public Gate(int length,int count,out bool enabled) {
        Trace = "#";
        enabled = count < 3;
      }
      public bool AppendLiteral(string text) { Trace += text; return text != "!"; }
      public bool AppendFormatted(int n) { Trace += n; return n != 1; }
    }
    class Demo {
      string Run() {
        int n = 0;
        Gate a = $"a{++n}{++n}{++n}";
        Gate b = $"!{++n}";
        Gate c = $"b{++n}c{++n}";
        return a.Trace + b.Trace + c.Trace + "/" + n;
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'##!#b1/1');
});

test('conditional overloads use expression types before any argument side effects', t=>{
  const instance = new CSharpInterpreter().create(`
    using System.Diagnostics;
    class Demo {
      int visits;
      int Number { get { visits++; return 3; } }
      Demo Make() { visits++; return this; }
      int Next() { visits++; return 4; }
      long Wide() { visits++; return 5L; }
      [Conditional("LOG_VERBOSE")] void Record(int x) { visits += 100; }
      void Record(long x) { visits += 10; }
      [Conditional("LOG_VERBOSE")] void Optional(int? x) { visits += 100; }
      void Optional(int x) { visits += 10; }
      string Run() {
        int i = 0;
        int Local() { visits++; return i; }
        Record(i++);
        Record(i = Next());
        Record(Number);
        Record(Next());
        Record(Local());
        Record(++i + Number);
        Record((int)Wide());
        Record(Wide());
        Optional(Make()?.Next());
        return $"{i}/{visits}";
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'0/11');
});

test('conditional probing uses declarations without reading host or script getters', t=>{
  let reads = 0;
  const host = {get Count() { reads++; return 3; }};
  const instance = new CSharpInterpreter({globals:{Host:host}}).create(`
    class Demo {
      long Count => Host.Count;
      [System.Diagnostics.ConditionalAttribute("TRACE_HOST")] void Log(long value) {}
      void Log(string value) {}
      string Run() {
        Log((long)Host.Count);
        Log(this.Count + 2);
        return "ok";
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'ok');
  assert.equal(reads,0);
});

test('parentheses terminate conditional access before the next member',()=>{
  assert.equal(run('string x=null; return x?.Trim().Length;'),null);
  assert.equal(run('string x=null; return (x?.Trim())?.Length;'),null);
  for (const expression of ['(x?.Trim()).Length','(xs?[0]).Length']) {
    assert.equal(run(`string x=null; string[] xs=null;
      try { return ${expression}; } catch (System.NullReferenceException) { return -1; }`),-1);
  }
});

test('conditional access lifts declared value types for both present and missing receivers',()=>{
  const instance = new CSharpInterpreter().create(`
    class Base { public int Number => 4; }
    class Sample : Base { public int? Optional => null; }
    class Demo {
      object Add(Sample x) => x?.Number + 1;
      string Run(bool present) {
        Sample x = present ? new Sample() : null;
        var sum = x?.Number + 1;
        var hasOptional = x?.Optional.HasValue;
        var fallback = x?.Optional.GetValueOrDefault(7);
        return $"{(x?.Number).HasValue} {sum.GetValueOrDefault(-1)} {hasOptional.HasValue} {fallback.GetValueOrDefault(-1)}";
      }
      bool Missing() {
        Sample x = null;
        try { return (x?.Number).Value == 4; }
        catch (InvalidOperationException) { return true; }
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Add',null),null);
  assert.equal(instance.invoke('Run',false),'False -1 False -1');
  assert.equal(instance.invoke('Run',true),'True 5 True 7');
  assert.equal(instance.invoke('Missing'),true);
});

test('conditional method and index chains infer types without invoking skipped expressions',()=>{
  const instance = new CSharpInterpreter().create(`
    class Sample {
      public Sample Next(int index) => this;
      public int[] Values => [9];
      public string Label => " tag ";
    }
    class Demo {
      string Run(bool present) {
        Sample x = present ? new Sample() : null;
        int calls = 0;
        var n = x?.Next(calls++).Values[calls++ - 1];
        var length = x?.Label.Trim().Length;
        int[] values = x?.Values;
        var first = values?[0];
        return $"{n.HasValue} {n.GetValueOrDefault()} {length.GetValueOrDefault()} {first.HasValue} {calls}";
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run',false),'False 0 0 False 0');
  assert.equal(instance.invoke('Run',true),'True 9 3 True 2');
});

test('conditional access unwraps nullable struct receivers before resolving their own Value member',()=>{
  const instance = new CSharpInterpreter().create(`
    struct Sample {
      public int Value => 6;
      public System.Func<int> Read => () => 8;
    }
    class Demo {
      int Run(bool present) {
        Sample? sample = present ? new Sample() : null;
        return (sample?.Value).GetValueOrDefault(-1) + (sample?.Read()).GetValueOrDefault(-2);
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run',false),-3);
  assert.equal(instance.invoke('Run',true),14);
});

test('update operators, bitwise operations, integer division and explicit conversions',()=>{
  assert.equal(run('int x=3; int y=x++; y <<= 2; return y | ++x;'),13);
  assert.equal(run('int x=5; return x/2;'),2);
  assert.equal(run('var x=2+3; return x/2;'),2);
  assert.equal(run('var x=5.0; return x/2;'),2.5);
  assert.equal(run('return 5/2.0;'),2.5);
  assert.equal(run('return (byte)0x1_ff;'),255);
});

test('Int32 compound writes agree with operator dispatch on overflow and evaluation order',()=>{
  const source=`
    using System;
    class Probe {
      int calls;
      int Next() { calls++; return 3; }
      public string Run(int x) {
        int[] values = new int[] {x};
        int i=0;
        try { checked { values[i++] += Next(); } }
        catch (OverflowException) { return $"overflow/{values[0]}/{i}/{calls}"; }
        values[0] *= 7;
        values[0] /= 2;
        values[0] ^= 5;
        return $"{values[0]}/{i}/{calls}";
      }
    }`;
  for (const extra of ['', 'static class Additions { extension(string) { public static string operator +(string a, int b) => a; } }']) {
    const app = new CSharpInterpreter().create(source+extra,'Probe');
    try {
      assert.equal(app.invoke('Run',2147483647),'overflow/2147483647/1/1');
      assert.equal(app.invoke('Run',4),'29/1/2');
    } finally { app.dispose(); }
  }
});

test('32-bit arithmetic preserves low bits, signedness and expression results before assignment',()=>{
  assert.equal(run('int x=int.MaxValue; return unchecked(x+1);'),-2147483648);
  assert.equal(run('int x=int.MaxValue; return unchecked(x*x);'),1);
  assert.equal(run('uint x=uint.MaxValue; return unchecked(x*x);'),1);
  assert.equal(run('uint x=uint.MaxValue; return x >> 1;'),2147483647);
  assert.equal(run('System.UInt32 x=uint.MaxValue; return x >> 1;'),2147483647);
  assert.equal(run('uint x=uint.MaxValue; int y=1; return x+y;'),4294967296);
  assert.equal(run('uint x=uint.MaxValue; return unchecked(x+1);'),0);
  assert.equal(run('uint x=0; return ~x;'),4294967295);
  assert.equal(run('byte x=255; return unchecked(++x);'),0);
  assert.equal(run('int x=int.MinValue; try {return unchecked(x/-1);} catch (OverflowException) {return 9;}'),9);
  assert.equal(run('int x=int.MinValue; return unchecked(-x);'),-2147483648);
  assert.equal(run('int x=int.MaxValue; try {return checked(x*x);} catch (OverflowException) {return 9;}'),9);
});

test('checked and unchecked expressions enforce explicit numeric bounds',()=>{
  assert.equal(run('int x=256; return unchecked((byte)x);'),0);
  assert.equal(run('int x=256; try { return checked((byte)x); } catch (OverflowException) { return 7; }'),7);
  assert.equal(run('int x=2147483647; try { return checked(x+1); } catch (OverflowException) { return 7; }'),7);
});

test('checked and unchecked casts select distinct user-defined conversions',()=>{
  const instance = new CSharpInterpreter().create(`
    class Reading {
      public int Value;
      public static explicit operator byte(Reading r) => unchecked((byte)r.Value);
      public static explicit operator checked byte(Reading r) => checked((byte)r.Value);
    }
    class Demo {
      int Run() {
        var r = new Reading { Value = 258 };
        int regular = (byte)r;
        checked {
          int nested = unchecked((byte)r);
          try { return (byte)r; }
          catch (OverflowException) { return regular + nested; }
        }
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),4);
});

test('target conversion overloads distinguish compact source values and honor checked fallback',()=>{
  const instance = new CSharpInterpreter().create(`
    class Token {
      public int Id;
      public static explicit operator Token(int n) => new Token { Id = 1 };
      public static explicit operator Token(long n) => new Token { Id = 2 };
      public static explicit operator checked Token(long n) => new Token { Id = 3 };
    }
    class Demo {
      int Run() {
        int narrow = 1;
        long wide = 1;
        object boxed = wide;
        if (boxed as Token != null) return -1;
        Token a = checked((Token)narrow);
        Token b = unchecked((Token)wide);
        Token c = checked((Token)wide);
        return 100 * a.Id + 10 * b.Id + c.Id;
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),123);
});

test('failed compound patterns discard provisional bindings',()=>{
  assert.equal(run('if ([2,3] is [var x, 0]) return 0; return x;', {globals:{x:5}}),5);
  assert.equal(run('int i=0; while (++i is int n && n < 3) {} return i;'),3);
});

test('null conditional chains skip index and call arguments, coalescing assignment is lazy',()=>{
  let count = 0;
  assert.equal(run('var x = Get()?.Read(Next())[Next()] ?? "ok"; x ??= Next(); return x;', {
    globals:{Get:()=>{count++; return null;},Next:()=>assert.fail('unexpected side effect')}
  }),'ok');
  assert.equal(count,1);
});

test('null conditional assignment resolves the target once and skips the right side',()=>{
  const target = {Value:4};
  let count = 0;
  assert.equal(run('Read()?.Value += 2; Read()?.Value = Next(); return Read()?.Value;',{
    globals:{Read:()=>++count === 2 ? null : target, Next:()=>assert.fail('unexpected side effect')}
  }),6);
  assert.equal(count,3);
});

test('array construction, slicing, list patterns and collection expressions',()=>{
  assert.equal(run(`
    int[] a = [1,2,3];
    a[^1]++;
    var b = [0, ..a[1..], 5];
    return b switch { [0, ..var middle, 5] => middle[0] + middle[^1], _ => -1 };
  `),6);
  assert.equal(run('var a = new int[2,3]; a[1,2]++; return a[1,2]+a[0,0];'),1);
  assert.throws(()=>run('return new int[100000,100000];',{maxSteps:100}),/Step limit/);
});

test('anonymous members, property and relational patterns, interpolation',()=>{
  assert.equal(run(`
    var v = new { Count = 2 };
    return v switch {
      { Count: >= 2 and < 5 } x when x.Count != 3 => $"{{{x.Count,3}}}",
      _ => "no"
    };
  `),'{  2}');
});

test('closures share captured variables, dispose invalidates callbacks',()=>{
  const instance = new CSharpInterpreter().create(`
    class Example {
      object Run() {
        int n = 0;
        Func<int,int> add = x => n += x;
        return add;
      }
    }`);
  const add = instance.invoke('Run');
  assert.equal(add(3),3);
  assert.equal(add(4),7);
  instance.dispose();
  assert.throws(()=>add(5),/disposed/);
});

test('explicit host access is required even in expressions and pattern matching',()=>{
  for (const body of ['return a.constructor;', 'return a is { __proto__: var p };','return +a;'])
    assert.throws(()=>run(body,{globals:{a:{}}}),/Unavailable|scalar/);
});

test('lambda defaults, params, explicit result types and references',()=>{
  assert.equal(run(`
    var half = int (int x = 5) => x/2;
    var size = (params int[] xs) => xs.Length;
    var add = (ref int x) => x += size(4,5,6);
    int n = half();
    add(ref n);
    return n;
  `),5);
});

test('lambda invocation uses the parameter contract even when passed through a method',()=>{
  const instance = new CSharpInterpreter().create(`
    delegate int Adjust(int offset=2, int step=9);
    class Test {
      int Apply(Adjust f) => f(step:5) + f.Invoke(offset:4);
      public int Run() => Apply((x,y) => x*10+y);
    }`,'Test');
  assert.equal(instance.invoke('Run'),74);
  instance.dispose();
});

test('inferred and explicit ref-return lambdas preserve the caller storage',()=>{
  assert.equal(run(`
    var first = (ref int a) => ref a;
    var second = ref int (ref int b) => { return ref b; };
    int number = 1;
    first(ref number) = 4;
    second(ref number) += 3;
    return number;
  `),7);
});

test('single literals round to binary32 before conversion and reject overflow',()=>{
  assert.equal(run('return (int)16777217f;'),16777216);
  assert.throws(()=>run('return 1e308F;'),/literal out of range/i);
});

test('unsafe expressions fail before evaluating side effects',()=>{
  for (const body of ['return *Get();','return &Get();','return Get()->Value;', 'return stackalloc int[Get()];'])
    assert.throws(()=>run(body,{globals:{Get:()=>assert.fail('unexpected side effect')}}),/Unsafe/);
});

test('default spans are empty and reference spans preserve array storage',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    class App {
      string First(params ReadOnlySpan<string> items) => items.ToArray()[0];
      public string Run() {
        Span<int> empty = default;
        ReadOnlySpan<string> other = new();
        if (!empty.IsEmpty || other.Length != 0) return "default";
        string[] words = ["red","blue"];
        Span<string> view = words;
        view[0] = "green";
        view[1] = null;
        return First(words[0], "blue") + (words[1] == null ? "!" : "?");
      }
    }`);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'green!');
});

test('span CopyTo and TryCopyTo handle overlapping slices in either direction',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    class Demo {
      string Right() {
        Span<int> x = [1,2,3];
        x[..2].CopyTo(x[1..]);
        return string.Join(",",x.ToArray());
      }
      string Left() {
        int[] data = [1,2,3,4];
        ReadOnlySpan<int> source = data;
        if (!source[1..].TryCopyTo(data)) return "failed";
        return string.Join(",",data);
      }
      string Short() {
        Span<int> source = stackalloc[] { 1,2,3 };
        Span<int> target = stackalloc[] { 7,8 };
        if (source.TryCopyTo(target) || !source[..0].TryCopyTo(target[..0])) return "failed";
        try { source.CopyTo(target); }
        catch (ArgumentException) { return $"{target[0]} {target[1]}"; }
        return "missing exception";
      }
      void ReadOnly() {
        Span<int> x = stackalloc int[2];
        ReadOnlySpan<int> read = x;
        x.CopyTo(read);
      }
      bool Boxes() {
        object[] data = [1L,1,1.0];
        Span<object> items = data;
        items[..2].CopyTo(items[1..]);
        var result = items.ToArray();
        return result[1] is long && result[2] is int && data[1] is long && data[2] is int;
      }
      string Characters() {
        ReadOnlySpan<char> x = "hi";
        Span<char> y = stackalloc char[2];
        x.CopyTo(y);
        return y.ToString();
      }
    }`,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Right'),'1,1,2');
  assert.equal(instance.invoke('Left'),'2,3,4,4');
  assert.equal(instance.invoke('Short'),'7 8');
  assert.throws(()=>instance.invoke('ReadOnly'),/Read-only span/);
  assert.equal(instance.invoke('Boxes'),true);
  assert.equal(instance.invoke('Characters'),'hi');
  assert.throws(()=>run('Span<int> x = stackalloc int[100]; x.CopyTo(x);',{maxSteps:150}),/Step limit/);
});

test('span copies ignore host length overrides and reject destination accessors',()=>{
  const output = new Uint8Array(2);
  let calls = 0;
  Object.defineProperty(output,'length',{get(){ calls++; return 0; }});
  const slots = [0,0];
  Object.defineProperty(slots,0,{set(){ calls++; }});
  const options = {globals:{output,slots}};
  run('Span<byte> x=stackalloc byte[]{5,6}; x.CopyTo(output);',options);
  assert.deepEqual([...output],[5,6]);
  assert.throws(()=>run('Span<int> x=stackalloc[] {1,2}; x.CopyTo(slots);',options),/writable array data/);
  assert.equal(calls,0);
});

test('managed stackalloc views share storage, while ToArray detaches the copy',()=>{
  assert.equal(run(`
    int calls = 0;
    System.Span<int> buffer = stackalloc int[++calls + 3];
    buffer.Fill(2);
    var window = buffer[1..^1];
    var snapshot = window.ToArray();
    ref int first = ref window[0];
    first = 5;
    window.Slice(1).Clear();
    buffer[^1] = 3;
    int sum = 0;
    foreach (var n in buffer) sum += n;
    return $"{calls} {buffer.Length} {buffer[1]} {window[1]} {snapshot[0]} {sum}";
  `),'1 4 5 0 2 10');
});

test('inline array spans preserve live cells through slices and detach ToArray snapshots',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    using System.Runtime.CompilerServices;
    [InlineArray(4)] struct Buffer { int first; }
    class Demo {
      string Run() {
        Buffer data = default;
        Span<int> all = data;
        ReadOnlySpan<int> read = data;
        var window = all[1..^1];
        var tail = read.Slice(1);
        window.Fill(3);
        int[] snapshot = tail.ToArray();
        ref int second = ref window[0];
        second = 7;
        all.Slice(2,1).Clear();
        data[3] = 9;
        int sum = 0;
        foreach (var n in tail) sum += n;
        return $"{data[1]} {tail[0]} {data[2]} {all[^1]} {snapshot[0]} {snapshot[1]} {sum}";
      }
      void Write() { Buffer data = default; ReadOnlySpan<int> view = data; view[1..][0] = 3; }
      void Fill() { Buffer data = default; ReadOnlySpan<int> view = data; view.Slice(1).Fill(3); }
    }`,'Demo');
  assert.equal(instance.invoke('Run'),'7 7 0 9 3 3 16');
  for (const method of ['Write','Fill'])
    assert.throws(()=>instance.invoke(method),/Invalid assignment|Read-only/);
});

test('inline array span snapshots preserve structs and boxed types after later writes',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    using System.Runtime.CompilerServices;
    struct Point { public int X; }
    [InlineArray(2)] struct Points { Point first; }
    [InlineArray(2)] struct Objects { object first; }
    class Demo {
      string Run() {
        Points data = default;
        Span<Point> view = data;
        view.Fill(new Point { X = 5 });
        Point[] snapshot = view.ToArray();
        view[0].X = 7;
        int before = view[1].X;
        view[1..].Clear();
        return $"{snapshot[0].X} {data[0].X} {before} {data[1].X}";
      }
      string Boxes() {
        Objects data = default;
        Span<object> view = data;
        view.Fill(1L);
        object[] snapshot = view.ToArray();
        view[0] = 1;
        return $"{snapshot[0] is long} {view[0] is int} {data[1] is long}";
      }
    }`,'Demo');
  assert.equal(instance.invoke('Run'),'5 7 5 0');
  assert.equal(instance.invoke('Boxes'),'True True True');
});

test('managed stackalloc supports primitive initializers and read-only views',()=>{
  assert.equal(run(`
    ReadOnlySpan<long> numbers = stackalloc[] { 7L, long.MaxValue };
    Span<byte> bytes = stackalloc byte[2] { 255, 3 };
    ReadOnlySpan<byte> view = bytes;
    bytes[1]++;
    return $"{numbers[0]/2} {numbers[^1]} {view[1]} {view[2..].IsEmpty}";
  `),'3 9223372036854775807 4 True');
  for (const update of ['view[0] = 7;', 'view.Slice(0).Fill(8);','view[..].Clear();'])
    assert.throws(()=>run(`Span<int> a=stackalloc int[1]; ReadOnlySpan<int> view=a; ${update}`),
      /Invalid assignment|Read-only/);
});

test('stackalloc bounds and step limits apply before exposing the managed view',()=>{
  for (const size of ['-1','100001','2.5'])
    assert.throws(()=>run(`Span<int> values=stackalloc int[${size}];`),/Invalid array size/);
  assert.throws(()=>run('Span<int> a=stackalloc int[2] {1};'),/Inconsistent array size/);
  assert.throws(()=>run('Span<byte> a=stackalloc byte[4096];',{maxSteps:100}),/step/i);
  assert.equal(run(`
    Span<int> a = stackalloc int[0];
    try { return a[0]; } catch (IndexOutOfRangeException) { return a.IsEmpty; }
  `),true);
});

test('pointer, untyped and incompatible stackalloc targets reject side effects',()=>{
  for (const body of [
    'int* p = stackalloc int[Get()];','var p = stackalloc int[Get()];',
    'Span<string> s = stackalloc string[Get()];','Span<int> p = stackalloc int*[Get()];',
    'Span<int> s = stackalloc long[Get()];','unsafe { Span<int> s = stackalloc int[Get()]; }'
  ]) assert.throws(()=>run(body,{globals:{Get:()=>assert.fail('unexpected side effect')}}),/unsafe|Incompatible/i);
});

test('script-defined operators apply to direct and compound operations',()=>{
  const instance = new CSharpInterpreter().create(`
    class Demo {
      int Value;
      public static Demo operator +(Demo a, Demo b) => new Demo { Value = a.Value + b.Value };
      public static Demo operator -(Demo a) => new Demo { Value = -a.Value };
      public int Run() {
        var a = new Demo { Value = 1 };
        a += new Demo { Value = 2 };
        return (-a).Value;
      }
    }
  `);
  assert.equal(instance.invoke('Run'),-3);
});

test('collection constructor arguments and spreads use the target collection',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Demo {
      int Run() {
        HashSet<int> values = [2,3];
        List<int> items = [with(8), 1, ..values, 4];
        items.Add(5);
        return items.Count + items[1];
      }
    }
  `);
  assert.equal(instance.invoke('Run'),7);
});

test('record positional patterns and with expressions preserve the original',()=>{
  const instance = new CSharpInterpreter().create(`
    record Point(int X, int Y);
    class Demo {
      int Run() {
        var a = new Point(2, 1);
        var b = a with { Y = 4 };
        return b switch { Point(var x, var y) => x + y + a.Y, _ => 0 };
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),7);
});

test('record with uses its copy constructor before overrides and skips field initializers',()=>{
  const instance = new CSharpInterpreter().create(`
    record Stamp(int Value) {
      public static int Starts, Copies;
      public int Extra = ++Starts;
      protected Stamp(Stamp source) { Copies++; Value = source.Value * 2; }
    }
    class Demo {
      int[] Run() {
        var original = new Stamp(3);
        var copy = original with {};
        var changed = original with { Value = 9 };
        return [original.Value, copy.Value, changed.Value, copy.Extra, Stamp.Starts, Stamp.Copies];
      }
    }`,'Demo');
  assert.deepEqual(instance.invoke('Run'),[3,6,9,0,1,2]);
});

test('copy constructors dispatch through the actual record type and honor explicit base arguments',()=>{
  const instance = new CSharpInterpreter().create(`
    record Root(int X) {
      protected Root(Root source) { X = source.X * 2; }
    }
    record Leaf(int X, int B) : Root(X);
    record Shifted(int N) : Root(N) {
      protected Shifted(Shifted source) : base(new Root(source.X + 1)) { N = source.N + 1; }
    }
    class Demo {
      int[] Run() {
        Root first = new Leaf(4, 7);
        var a = first with {};
        var b = new Shifted(3) with {};
        return [a.X, ((Leaf)a).X, ((Leaf)a).B, b.X, b.N];
      }
    }`,'Demo');
  assert.deepEqual(instance.invoke('Run'),[8,8,7,8,4]);
});

test('derived positional parameters share the generic base property across reflection, deconstruction and with',()=>{
  const instance = new CSharpInterpreter().create(`
    record Root<T>(T X);
    record Leaf(int X, int Y) : Root<int>(X + 1);
    class Demo {
      int[] Run() {
        int count = typeof(Leaf).GetProperties().Length;
        var source = new Leaf(4,7);
        var (x, y) = source;
        var copy = source with { X = 8 };
        return [count,x,y,source.X,((Root<int>)source).X,copy.X,((Root<int>)copy).X];
      }
    }`,'Demo');
  assert.deepEqual(instance.invoke('Run'),[2,5,7,5,5,8,8]);
});

test('record linking leaves a shared parsed unit and generic constructor bodies unchanged',()=>{
  const interpreter = new CSharpInterpreter();
  const unit = interpreter.parse(`
    record Root<T>(T X);
    record Leaf<T>(T X,T Y) : Root<T>(Y);
    record Child(int X, int Y) : Root<int>(Y);
    class Demo {
      string Run() {
        var i = new Leaf<int>(1,2);
        var s = new Leaf<string>("a","b");
        var c = new Child(3,4);
        return $"{i.X} {s.X} {c.X}";
      }
    }`);
  const original = JSON.stringify(unit);
  for (let i=0;i<2;i++) {
    const session = createSession(unit,interpreter,[]);
    try {
      assert.equal(session.create('Demo').invoke('Run'),'2 b 4');
      assert.equal(JSON.stringify(unit),original);
    } finally { session.dispose(); }
  }
});

test('positional properties override abstract slots and stay independent of private base members',()=>{
  const instance = new CSharpInterpreter().create(`
    abstract record Root {
      public abstract int X { get; init; }
      private int Y { get; init; } = 11;
      public int BaseY => Y;
    }
    record Child(int X, int Y) : Root;
    class Demo {
      int[] Run() {
        Root original = new Child(3,5);
        Root copy = original with { X = 9 };
        return [original.X,copy.X,((Child)copy).Y,copy.BaseY];
      }
    }`,'Demo');
  assert.deepEqual(instance.invoke('Run'),[3,9,5,11]);
});

test('generic records use the closed copy signature while record structs copy storage',()=>{
  const instance = new CSharpInterpreter().create(`
    record Box<T>(T Value) {
      public int Copies;
      protected Box(Box<T> other) { Value = other.Value; Copies = other.Copies + 1; }
    }
    record struct Number(int N) {
      public Number(Number other) : this(other.N * 10) {}
    }
    class Demo {
      int[] Run() {
        var original = new Box<int>(4);
        var first = original with {};
        var second = first with {};
        var number = new Number(5) with {};
        return [second.Value, original.Copies, first.Copies, second.Copies, number.N];
      }
    }`,'Demo');
  assert.deepEqual(instance.invoke('Run'),[4,0,1,2,5]);
});

test('recursive record copies consume the normal call depth budget',()=>{
  const instance = new CSharpInterpreter({maxDepth:12}).create(`
    record Loop(int X) {
      protected Loop(Loop source) { var nested = source with {}; }
    }
    class Demo { Loop Run() => new Loop(1) with {}; }`,'Demo');
  assert.throws(()=>instance.invoke('Run'),/depth limit/);
});

test('union conversions preserve case types and implicit widening',()=>{
  const instance = new CSharpInterpreter().create(`
    union Result(int, long, string?);
    union Wide(long, string);
    class Demo {
      string Case(Result value) => value switch {
        int i => "int", long l => "long", string s => s, null => "null"
      };
      string Run() {
        Result[] values = [1, 1L, "ok"];
        Wide wide = 1;
        return $"{Case(values[0])}/{Case(values[1])}/{Case(values[2])}/{Case(2L)}/{wide.Value.GetType().Name}";
      }
      bool Equal() {
        Result i = 1, l = 1L, copy = i;
        return i.Equals(copy) && !i.Equals(l) && !object.ReferenceEquals(i,copy);
      }
      void Mutate() { Result r = 1; r.Value = 2; }
    }`,'Demo');
  assert.equal(instance.invoke('Run'),'int/long/ok/long/Int64');
  assert.equal(instance.invoke('Equal'),true);
  assert.throws(()=>instance.invoke('Mutate'),/assignment|read-only/i);
});

test('default unions retain value storage and boxed IUnion exposes the payload',()=>{
  const instance = new CSharpInterpreter().create(`
    using System.Runtime.CompilerServices;
    union Choice<T>(T, string?);
    class Demo {
      string Payload<T>(T value) where T : struct, IUnion => value.Value.GetType().Name;
      bool Empty() {
        Choice<int> zero = default, missing = null;
        var values = new Choice<int>[2];
        Choice<int>? optional = null;
        return zero is null && zero is {} && zero.Value is null &&
          zero.Equals(missing) && zero.Equals(new Choice<int>()) && values[0] is null && !optional.HasValue;
      }
      string Boxed() {
        Choice<long> number = 3L;
        object boxed = number;
        IUnion view = number;
        return $"{number is long}/{boxed is long}/{boxed is IUnion}/{boxed is ValueType}/{view.Value}/{Payload(number)}";
      }
      bool Metadata() => typeof(Choice<int>).IsValueType &&
        typeof(Choice<int>).BaseType == typeof(ValueType) && typeof(IUnion).IsInterface &&
        typeof(IUnion).FullName == "System.Runtime.CompilerServices.IUnion";
    }`,'Demo');
  assert.equal(instance.invoke('Empty'),true);
  assert.equal(instance.invoke('Boxed'),'True/False/True/True/3/Int64');
  assert.equal(instance.invoke('Metadata'),true);
});

test('union case patterns bind the stored value',()=>{
  const instance = new CSharpInterpreter().create(`
    union Result(int, string);
    class Demo {
      int Run(object value) {
        var r = new Result(value);
        return r switch { int n => n, string text => text.Length, _ => -1 };
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run',8),8);
  assert.equal(instance.invoke('Run','abc'),3);
});

test('nested initializers populate getter-only objects, lists and dictionaries',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Settings {
      public int Scale { get; set; }
      public List<int> Samples { get; } = new() { 1 };
      public Dictionary<string,int> Counts { get; } = new();
      public List<int[]> Rows { get; } = new();
    }
    class Panel {
      public Settings Options { get; } = new();
    }
    class Demo {
      int Run() {
        var panel = new Panel {
          Options = {
            Scale = 10,
            Samples = { 2, 3 },
            Counts = { { "A", 4 }, { "B", 5 } },
            Rows = { [6, 7] }
          }
        };
        var s = panel.Options;
        return s.Scale + s.Samples[0] + s.Samples[2] + s.Counts["B"] + s.Rows[0][1];
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),26);
});

test('nested assignments reuse index arguments and respect getter evaluation order',()=>{
  const point = {X:0,Y:0};
  const log = [];
  const grid = {
    get Points() { log.push('get'); return [point]; },
    get Empty() { assert.fail('empty initializer should not read receiver'); }
  };
  run('var grid = new Grid { Points = { [Index()] = { X = 3, Y = 4 } }, Empty = {} };',{
    globals:{Index(){log.push('index'); return 0;}},
    classes:{Grid:()=>grid}
  });
  assert.deepEqual(point,{X:3,Y:4});
  assert.deepEqual(log,['index','get','get']);
});

test('slice patterns match nested lists, empty arrays and string segments',()=>{
  assert.equal(run('int[] a=[1,2,3,4]; return a is [1,.. [2,var y],4] ? y : -1;'),3);
  assert.equal(run('int[] a=[1,4]; return a is [1,.. [],4];'),true);
  assert.equal(run('return "hello" is [\'h\',.. "ell",\'o\'];'),true);
});

test('character spans match string constants by ordinal UTF-16 contents in is and switch patterns',()=>{
  assert.equal(run(`
    Span<char> text = stackalloc char[] { 'a', 'b', 'c' };
    ReadOnlySpan<char> read = text;
    if (text is not "abc" || read is not ['a',.. "bc"]) return -1;
    text[1] = 'B';
    switch (read) {
      case "abc": return -2;
      case "aBc": return text switch { "ab" => -3, "aBc" => 1, _ => -4 };
      default: return -5;
    }
  `),1);
  assert.equal(run(`
    char[] letters = ['a','b'];
    ReadOnlySpan<char> text = letters;
    return text is [.. "ab"] && text is not "aB" && text is not "abc";
  `),true);
});

test('named string patterns on character spans do not initialize the class declaring the constant',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    static class Commands {
      static Commands() => throw new Exception();
      public const string Start = "ab" + "c";
    }
    class Test {
      int Run() {
        const string Code = "abc";
        Span<char> s = stackalloc char[]{ 'a', 'b', 'c' };
        if (s is not Code || s is not Commands.Start) return -1;
        return s switch { Commands.Start => 9, _ => 0 };
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),9);
});

test('empty spans and string-backed ReadOnlySpan slices retain their span members',()=>{
  assert.equal(run(`
    ReadOnlySpan<char> empty = default;
    Span<int> numbers = default;
    return empty is "" && empty is [] && numbers is { IsEmpty:true } && numbers is [.. []];
  `),true);
  assert.equal(run(`
    ReadOnlySpan<char> text = "a🌟b";
    return text is ['a',..var middle,'b'] && middle is "🌟" &&
      middle is { IsEmpty:false, Length:2 } && middle.ToArray().Length == 2;
  `),true);
});

test('array slice patterns retain runtime element identity under covariance and detach their storage',()=>{
  assert.equal(run(`
    object[] entries = new string[] { "one", "two" };
    if (entries is not [_,..var rest]) return false;
    rest[0] = "changed";
    return rest.GetType() == typeof(string[]) && (string)entries[1] == "two";
  `),true);
});

test('patterns share reads across alternatives and skip discarded properties, elements and slices',()=>{
  const instance = new CSharpInterpreter().create(`
    class Probe {
      public int Reads;
      public Probe Child { get { Reads++; return this; } }
      public int Count => 4;
      public int this[int index] { get { Reads++; return index; } }
      public int[] Slice(int start, int count) { Reads++; return [1,2]; }
      public void Deconstruct(out int a, out int b) { Reads++; a = 1; b = 2; }
    }
    class Demo {
      int Run() {
        var p = new Probe();
        if (p is not ({ Child.Count: 1 } or { Child.Count: 4, Child.Child: _ })) return -1;
        if (p is not ([_, 2, .. _] or [_, 1, .. _])) return -2;
        if (p is not (Probe(0, _) or Probe(1, _))) return -3;
        return p.Reads;
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),3);
});

test('slice captures copy array structs and retain shared storage for managed spans',()=>{
  assert.equal(counters(`
    Counter[] values = [s, s];
    if (values is [_, ..var copy]) copy[0].Increment();
    Span<int> buffer = stackalloc[] { 1, 2, 3 };
    if (buffer is [1, .. { Length: 2 } rest]) rest[0] = 9;
    return $"{values[1].N} {buffer[1]}";
  `),'1 9');
});

test('recursive tuple patterns preserve declared element types through renamed labels',()=>{
  assert.equal(run(`
    (long A,(ulong B,int C) Pair) p = (1L,(2UL,3));
    (long X,(ulong Y,int Z) Nested) q = p;
    return q is (X: var x, Nested: (var y, 3)) &&
      x.GetType() == typeof(long) && y.GetType() == typeof(ulong);
  `),true);
});

test('boxed string and character constants stay distinct in patterns',()=>{
  assert.equal(run(`
    object c = 'a';
    object s = "a";
    return c is 'a' && c is not "a" && s is "a" && s is not 'a';
  `),true);
});

test('object array aliases see current box types after writes with equal numeric values',()=>{
  assert.equal(run(`
    object[] data = [1L, 1U];
    ref object slot = ref data[0];
    if (slot is not long) return false;
    data[0] = 1;
    if (slot is not int) return false;
    slot = 1L;
    return data[0] is long && data[1] is uint;
  `),true);
});

test('object array patterns distinguish exact boxed constants and narrow relational operands',()=>{
  assert.equal(run(`
    object[] data = { 2L, 2U, 2UL, (byte)2, 'x', "x" };
    if (data is [2, ..] or [> 1, ..] or [.., "x", _]) return false;
    return data is [long and > 1, 2U, 2UL, byte, 'x', "x"];
  `),true);
});

test('nested list slices copy box types independently and retain object declarations for var patterns',()=>{
  const instance = new CSharpInterpreter().create(`
    class Demo {
      string Pick(object x) => "object";
      string Pick(long x) => "long";
      string Run() {
        object[] values = [0, 2L, 2U, 0];
        if (values is not [_, ..var middle, _]) return "missing";
        values[1] = 2;
        if (middle is not [var x, {} y] || x is 2 || y is 2) return "mistyped";
        if (middle is not [.. [long n, uint]]) return "wrong slice";
        return $"{Pick(x)} {Pick(n)} {x.GetType().Name} {y.GetType().Name} {middle[0].GetType().Name}";
      }
    }
  `);
  assert.equal(instance.invoke('Run'),'object long Int64 UInt32 Int64');
});

test('object pattern captures preserve boxed struct identity while typed captures copy the value',()=>{
  assert.equal(counters(`
    object box = s;
    object[] items = { box };
    if (!(items is [var first]) || !(items is [..var copy])) return "missing";
    if (copy is [Counter unboxed]) unboxed.Increment();
    return $"{object.ReferenceEquals(box,first)} {object.ReferenceEquals(box,copy[0])} {((Counter)box).N}";
  `),'True True 1');
});

test('named positional patterns compose with property subpatterns',()=>{
  const instance = new CSharpInterpreter().create(`
    record Sample(int Id, int[] Values);
    class Demo {
      int Run() {
        var sample = new Sample(7, [1,2,3]);
        return sample switch {
          Sample(Id: var n, Values: [1, ..var rest]) { Values.Length: 3 } => n + rest.Length,
          _ => -1
        };
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),9);
});

test('list patterns prefer Index and Range, preserve relative endpoints and share the Length read',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class View {
      public string Trace = "";
      public int Length { get { Trace += "L"; return 5; } }
      public int this[int pos] => throw new Exception("int indexer");
      public int this[Index pos] { get { Trace += "I"+pos; return pos.GetOffset(5); } }
      public string this[Range r] { get { Trace += "R"+r; return "abc"; } }
      public string Slice(int a,int b) => throw new Exception("Slice");
    }
    class Demo {
      string Nested() {
        var view = new View();
        if (view is {Length: 5} and [0, .. ['a',.. var part], 4]) return view.Trace + "/" + part;
        return "miss";
      }
      string Tail() {
        var view = new View();
        if (view is [0, .. var part]) return view.Trace + "/" + part;
        return "miss";
      }
    }
  `,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Nested'),'LI0R1..^1I^1/bc');
  assert.equal(instance.invoke('Tail'),'LI0R1..^0/abc');
});

test('Range slices preserve boxed types for nested patterns and declared types for var',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class View {
      public int Count => 2;
      public int this[int pos] => pos;
      public object this[Range r] => 42L;
    }
    class Demo {
      string Name(object x) => "object";
      string Name(long x) => "long";
      string Run() {
        var view = new View();
        if (view is [_,.. var part] && view is [.. long x] && view is not [.. 42])
          return Name(part) + "/" + x;
        return "miss";
      }
    }
  `,'Demo');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'object/42');
});

test('patterns invoke script Deconstruct, indexers and Slice',()=>{
  const instance = new CSharpInterpreter().create(`
    class SpanView {
      public int Count => 4;
      public int this[int index] => index + 10;
      public int[] Slice(int start, int count) => [start, count];
      public void Deconstruct(out int first, out int last) {
        first = this[0];
        last = this[Count - 1];
      }
    }
    class Demo {
      int Run() {
        var view = new SpanView();
        if (view is SpanView(first: var a, last: var b) && view is [10, .. [1,2], 13])
          return a + b;
        return -1;
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),23);
});

test('nullable parameters, fields, properties, arrays and return values preserve their type',()=>{
  const instance = new CSharpInterpreter().create(`
    class Demo {
      int? reading;
      int? Reading => reading;
      int? Read() => Reading;
      int Run(int? sample) {
        reading = sample;
        var copy = Read();
        int?[] history = [sample, null];
        if (!sample.HasValue && !reading.HasValue && !Reading.HasValue && !copy.HasValue)
          return Read().GetValueOrDefault(13);
        return Read().Value + history[0].GetValueOrDefault() / 2 + history[1].GetValueOrDefault(1);
      }
    }
  `);
  assert.equal(instance.invoke('Run',null),13);
  assert.equal(instance.invoke('Run',5),8);
  assert.equal(instance.invoke('Run',0),1);
});

test('Nullable<T> supports default construction, fallback values and catchable missing values',()=>{
  assert.equal(run(`
    var empty = new System.Nullable<int>();
    var full = new Nullable<int>(8);
    bool? flag = false;
    if (flag.HasValue && !flag.Value && !empty.HasValue) {
      try { return empty.Value; }
      catch (InvalidOperationException) { return full.Value + empty.GetValueOrDefault(); }
    }
    return -1;
  `),8);
  assert.equal(run('return default(bool?).GetValueOrDefault();'),false);
  assert.equal(run('return ((int?)5).GetValueOrDefault() / 2;'),2);
});

test('nullable reference annotations preserve explicit host wrapper properties',()=>{
  const meter = {Value:4,HasValue:false,GetValueOrDefault(){return 6;}};
  assert.equal(run('IMeter? meter = Meter; return meter.HasValue ? 0 : meter.Value + meter.GetValueOrDefault();',
    {globals:{Meter:meter}}),10);
});

test('array types and composite metadata stay outside ordinary object properties',()=>{
  const type = Symbol.for('csharp.arrayType');
  const tuple = run('return (3, 5);');
  assert.equal(compositeKinds.get(tuple),'tuple');
  assert.equal(compositeKinds.get(run('return new { Id = 3 };')),'anonymous');
  assert.equal(compositeKinds.get(run('return new[] {3,5};')),undefined);
  assert.equal(run('return new[] {3,5};')[type],'int[]');
  assert.equal(run('return new byte[1,2];')[type],'byte[,]');
  assert.equal(run('string[] a = ["ok"]; return a;')[type],'string[]');
  let declared;
  run('var values = new int[2]; Inspect(ref values);',{globals:{Inspect:ref=>{declared=ref.type;}}});
  assert.equal(declared,'int[]');
});

test('date and duration operators compare values and preserve tick precision',()=>{
  assert.equal(run(`
    var start = DateTime.UnixEpoch;
    var delay = TimeSpan.FromTicks(3);
    var end = start + delay;
    return end > start && end - start == delay && end - delay == start &&
           delay + delay == TimeSpan.FromTicks(6);
  `),true);
});

test('type patterns distinguish compact boxed integer types and preserve var bindings',()=>{
  assert.equal(run(`
    object value = 7L;
    if (value is int || value is not (uint or long)) return false;
    if (value is not long) return false;
    var same = value switch { int i => false, long l when l == 7 => true, _ => false };
    value = 7UL;
    if (!same || !(value is ulong u && u.GetType() == typeof(ulong))) return false;
    value = (short)7;
    return value is var s && s.GetType() == typeof(short) && value is not int;
  `),true);
});

test('switch statements inspect the governing type once and apply arm guards',()=>{
  assert.equal(run(`
    int calls = 0;
    object sample = 42UL;
    switch (sample) {
      case long signed: return -1;
      case ulong unsigned when unsigned == 42: calls++; break;
      default: return -2;
    }
    double measured = 42.0;
    object boxed = measured;
    switch (boxed) {
      case int integer: return -3;
      case float single: return -4;
      case double exact when exact > 0: return ++calls;
      default: return -5;
    }
  `),2);
});

test('switch statements infer numeric host scalars and evaluate the source once',()=>{
  const values = [1,1.5,Number.MAX_SAFE_INTEGER,1n << 63n];
  let calls = 0;
  const instance = new CSharpInterpreter({globals:{Next:()=>values[calls++]}})
    .create(`class Demo {
      string Run() {
        switch (Next()) {
          case byte b: return "byte";
          case ulong u: return "ulong";
          case long l: return "long";
          case double d: return "double";
          case int i: return "int";
          default: return "other";
        }
      }
    }`);
  assert.deepEqual(Array.from({length:4},()=>instance.invoke('Run')),['int','double','long','ulong']);
  assert.equal(calls,4);
});

test('nested property and list patterns preserve element and member types',()=>{
  const instance = new CSharpInterpreter().create(`
    class Sample {
      public long Number { get; set; }
      public ulong[] Items { get; set; }
    }
    class Demo {
      bool Run() {
        var s = new Sample { Number = 1L, Items = [2UL, 3UL] };
        if (!(s is { Number: var n, Items: [var first, ..var rest] })) return false;
        foreach (var item in rest) if (item.GetType() != typeof(ulong)) return false;
        return n.GetType() == typeof(long) && first.GetType() == typeof(ulong);
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),true);
});

test('decimal switch comparisons disregard scale while preserving precision',()=>{
  assert.equal(run(`
    decimal amount = 9007199254740993.00001m;
    if (amount is not (> 9007199254740993m and < 9007199254740993.00002m)) return false;
    switch (amount) {
      case 9007199254740993.00002m: return false;
      case 9007199254740993.000010m: return true;
      default: return false;
    }
  `),true);
  assert.equal(run('decimal d = 4.00m; return d is 4 && d is > 3;'),true);
});

test('boxed decimal patterns distinguish equal-looking integers and floating values',()=>{
  assert.equal(run(`
    object boxed = 1.00m;
    if (boxed is double || boxed is 1 || boxed is 1.0) return false;
    if (boxed is not decimal || boxed is not 1m) return false;
    if (!(boxed is decimal and > 0 and < 2)) return false;
    return boxed switch { 1 => false, 1.0m => true, _ => false };
  `),true);
  assert.equal(run('object boxed = 1; return boxed is 1m;'),false);
  assert.equal(run('decimal? missing = null; return missing is null && missing is not 0m;'),true);
});

function counters(body) {
  const instance = new CSharpInterpreter().create(`
    class Label { public int Id; }
    struct Counter {
      public int N;
      public Label Tag;
      public void Increment() { N++; }
    }
    class Demo {
      public string Run() {
        var s = new Counter { N = 1, Tag = new Label { Id = 0 } };
        ${body}
      }
    }
  `,'Demo');
  return instance.invoke('Run');
}

test('array stores copy structs while element receivers stay writable and reference fields stay shared',()=>{
  assert.equal(counters(`
    var cells = new Counter[] { s, s };
    s.N = 7;
    cells[0].Increment();
    cells[1] = s;
    s.N = 9;
    cells[1].Increment();
    cells[0].Tag.Id = 3;
    return $"{s.N} {cells[0].N} {cells[1].N} {cells[1].Tag.Id}";
  `),'9 2 8 3');
});

test('inferred arrays, slices, spreads and multidimensional arrays have independent struct storage',()=>{
  assert.equal(counters(`
    var a = new[] { s, s };
    Counter[] b = [..a, s];
    var c = a[..];
    a[0].Increment();
    c[1].N = 9;
    var grid = new Counter[1,2];
    grid[0,0] = s;
    grid[0,1] = s;
    grid[0,0].N++;
    s.N = 4;
    return $"{a[0].N} {a[1].N} {b[0].N} {b[2].N} {c[0].N} {c[1].N} {grid[0,0].N} {grid[0,1].N}";
  `),'2 1 1 1 1 9 2 1');
});

test('array stores copy unboxed structs but preserve the identity of boxed values',()=>{
  assert.equal(counters(`
    object box = s;
    object[] cells = new object[] { box, null, null };
    cells[1] = box;
    cells[2] ??= box;
    var sliced = cells[..];
    return $"{object.ReferenceEquals(box,cells[0])} {object.ReferenceEquals(box,sliced[1])} {object.ReferenceEquals(box,cells[2])}";
  `),'True True True');
});

test('declared tuple labels follow local, nested and array storage',()=>{
  assert.equal(run(`
    (int X,int Y) p = (1,5);
    (int Y,int X) q = p;
    q.X++;
    (int Key,(int Left,int Right) Point)[] rows = new (int Id,(int X,int Y) Pair)[2];
    rows[0] = (1,p);
    rows[0].Point.Right++;
    return $"{p.Y} {q.Y} {q.Item2} {rows[0].Point.Item2} {rows[1].Point.Left}";
  `),'5 1 6 6 0');
});

test('tuple parameter and result labels are independent of the source labels', t=>{
  const instance = new CSharpInterpreter().create(`
    class Demo {
      (int Left,int Right) Pair() => (1,5);
      (int X,int Y) Change((int First,int Last) value) {
        value.Last += 2;
        return value;
      }
      void Edit(ref (int A,int B) value) { value.B++; }
      int Read((int A,int B)[] values) => values[0].B;
      string Run() {
        var source = Pair();
        var copy = Change(source);
        Edit(ref copy);
        (int X,int Y)[] entries = {copy};
        return $"{source.Right} {copy.Y} {Read(entries)} {Change((3,4)).Y}";
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'5 8 8 6');
});

test('tuple equality compares values positionally regardless of labels',()=>{
  assert.equal(run(`
    (int Key,(int X,int Y) Value) first = (1,(2,3));
    var same = (Id:1,Point:(A:2,B:3));
    return first == same && first != (1,(3,2));
  `),true);
});

test('named tuple members and Item aliases refer to the current tuple copy',()=>{
  assert.equal(counters(`
    var pair = (Left:s, Right:s);
    pair.Left.N++;
    s.N = 5;
    pair.Item2 = s;
    var copy = pair;
    copy.Left.N = 42;
    copy.Right.Increment();
    s.N = 7;
    return $"{s.N} {pair.Item1.N} {pair.Right.N} {copy.Left.N} {copy.Item2.N}";
  `),'7 2 5 42 6');
});

function refExtensions(body) {
  const instance = new CSharpInterpreter().create(`
    static class Extensions {
      public static void Add(this ref int n, int amount) => n += amount;
      extension(ref int n) {
        public void Double() => n *= 2;
        public int Current { get => n; set => n = value; }
      }
    }
    class Demo {
      int field = 1;
      int Property { get; set; }
      int calls;
      Demo Owner() { calls++; return this; }
      int Read() => field;
      string Run() { ${body} }
    }
  `,'Demo');
  return instance.invoke('Run');
}

test('ref extension methods mutate locals, fields and array elements with a single receiver evaluation',()=>{
  assert.equal(refExtensions(`
    int n = 3;
    n.Add(2);
    n.Double();
    Owner().field.Add(4);
    Owner().field.Double();
    int[] a = [1,2];
    int i = 0;
    a[i++].Add(4);
    a[i++].Double();
    return $"{n} {field} {calls} {a[0]} {a[1]} {i}";
  `),'10 10 2 5 4 2');
});

test('ref extension property assignments and updates preserve the original storage',()=>{
  assert.equal(refExtensions(`
    Owner().field.Current = 8;
    Owner().field.Current++;
    int[] a = [3];
    int i = 0;
    a[i++].Current += 4;
    return $"{field} {calls} {a[0]} {i}";
  `),'9 2 7 1');
});

test('ref extension receivers reject temporaries and non-ref properties',()=>{
  for (const expression of ['Read().Add(1)', '(field + 1).Double()', '(-field).Double()', 'Property.Add(1)'])
    assert.throws(()=>refExtensions(expression + '; return "";'), /writable receiver for ref extension/i);
});

test('multiple index arguments are evaluated once for script indexer updates',()=>{
  const instance = new CSharpInterpreter().create(`
    class Demo {
      int number;
      int this[int row, int col] {
        get => number + row * 10 + col;
        set => number = value + row * 10 + col;
      }
      int Run() {
        int i = 1;
        this[i++, i++] += 2;
        return number * 10 + i;
      }
    }
  `,'Demo');
  assert.equal(instance.invoke('Run'),263);
});
