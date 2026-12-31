import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import {decimal} from '../src/decimal.js';

test('repeated conversions use the current receiver, checked context and session',t=>{
  const engine = new CSharpInterpreter();
  const source = `
    class Counter {
      static int calls;
      public int Offset;
      public static explicit operator int(Counter c) => ++calls + c.Offset;
      public static explicit operator checked int(Counter c) => ++calls - c.Offset;
    }
    class App {
      public int Run(int n, bool safe) {
        var value = new Counter { Offset = n };
        return safe ? checked((int)value) : (int)value;
      }
    }`;
  for (let i=0;i<2;i++) {
    const app = engine.create(source,'App');
    t.after(()=>app.dispose());
    assert.equal(app.invoke('Run',10,false),11);
    assert.equal(app.invoke('Run',20,true),-18);
    assert.equal(app.invoke('Run',30,false),33);
    assert.equal(app.invoke('Run',40,true),-36);
  }
});

test('overload priority applies only after static argument conversions for methods and constructors',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Runtime.CompilerServices;
    class Choice {
      public string Name;
      [OverloadResolutionPriority(4)] public Choice(List<int> items) => Name = "list";
      public Choice(int[] items) => Name = "array";
    }
    class App {
      [OverloadResolutionPriority(5)] string Pick(List<int> x) => "list";
      [OverloadResolutionPriority(4)] string Pick(Action x) => "delegate";
      [OverloadResolutionPriority(3)] string Pick(Guid x) => "guid";
      [OverloadResolutionPriority(2)] string Pick(IEnumerable<char> x) => "chars";
      [OverloadResolutionPriority(1)] string Pick(int x) => "int";
      string Pick(object x) => "object";
      [OverloadResolutionPriority(1)] string Read(int[] items) => "array";
      string Read(List<int> items) => "list";
      public string Run() {
        object boxed = 42;
        var list = new List<int>();
        return $"{Pick(42)}/{Pick(boxed)}/{Pick(list)}/{Pick(() => { })}/{Pick("abc")}/{Read(list)}/{new Choice(new int[0]).Name}";
      }
    }`,'App');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'int/object/list/delegate/chars/list/array');
});

test('priority applies across partial files only after external approval',t=>{
  const script = new CSharpInterpreter().create([
    {path:'First.cs',source:`partial class App {
      const int Higher = 3;
      public string Pick(int n) => "exact";
      public string Run() => Pick(1);
    }`},
    {path:'Second.cs',source:`using P = System.Runtime.CompilerServices.OverloadResolutionPriorityAttribute;
      partial class App { [P(Higher)] public string Pick(long n) => "wide"; }`}
  ],'App');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'wide');
  assert.equal(script.invoke('Pick',1),'wide');
  assert.equal(script.invokeWhere('Pick',m=>m.parameters[0].type==='int',1),'exact');
});

function create(members) {
  return new CSharpInterpreter().create('class Sample {' + members + '}');
}

test('inline expression trees retain their captured cells across an awaited sibling',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    using System.Threading.Tasks;
    class Sample {
      int z = 2;
      async Task<int> Go() { await Task.Yield(); z = 5; return 3; }
      int Eval(Expression<Func<int,int>> expression, int value) => expression.Compile()(value);
      async Task<int> Run() => Eval(x => x + z, await Go());
      int Direct() => Eval(x => 2 * x, 3);
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Direct'),6);
  assert.equal(await instance.invoke('Run'),8);
});

test('explicit FromResult type arguments target inline expression trees',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    using System.Threading.Tasks;
    class Sample {
      async Task<int> Run() {
        int z = 2;
        var first = await Task.FromResult<Expression<Func<int,int>>>(x => x + z);
        var second = await ValueTask.FromResult<Expression<Func<int,int>>>(x => 3 * x);
        z = 4;
        return second.Compile()(first.Compile()(1));
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(await instance.invoke('Run'),15);
});

test('named expression tree arguments and ordinary delegate overloads keep separate targets',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int Eval(Expression<Func<int,int>> expr, int n) => expr.Compile()(n);
      int Eval(Func<int,int> fn, string s) => fn(s.Length);
      int Compose(Expression<Func<int,int>> first, Expression<Func<int,int>> last)
        => last.Compile()(first.Compile()(4));
      int Run() => Eval(x => x + 1, 3) + Eval(n => n * 2, "abc")
        + Compose(last: n => n * 3, first: n => n - 2);
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),16);
});

test('expression tree aliases are resolved in the file declaring the parameter',async t=>{
  const instance = await new CSharpInterpreter().createAsync([
    {path:'Api.cs',source:`
      using System.Linq.Expressions;
      using Tree = System.Linq.Expressions.Expression<System.Func<int,int>>;
      static class Api { public static int Eval(Tree tree) => tree.Compile()(4); }
    `},
    {path:'Sample.cs',source:'class Sample { int Run() => Api.Eval(x => x + 3); }'}
  ],'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),7);
});

test('caller defaults belong to the visible interface and follow named argument order',t=>{
  const script = new CSharpInterpreter().create(`
    using System.Runtime.CompilerServices;
    interface IReport {
      string Describe(int left, int right,
        [CallerArgumentExpression(nameof(left))] string expression = "-",
        [CallerMemberName] string caller = "-");
    }
    class Report : IReport {
      public string Describe(int a, int b, string text = "manual", string source = "manual")
        => $"{a}/{b}/{text}/{source}";
    }
    class Sample {
      int calls;
      int Next() => ++calls;
      string Run() {
        IReport report = new Report();
        return report.Describe(right: Next(), left: Next() + 5) + "/" + calls;
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'7/1/Next() + 5/Run/2');
});

test('caller metadata is injected only after overload selection and never overrides explicit values',t=>{
  const script = create(`
    string Pick(int n) => "one";
    string Pick(int n, [System.Runtime.CompilerServices.CallerMemberNameAttribute] string member = "fallback")
      => member;
    string Location([System.Runtime.CompilerServices.CallerLineNumber] int line = 23,
      [System.Runtime.CompilerServices.CallerFilePath] string file = "host")
      => $"{line}/{file}";
    string Run() => Pick(1) + "/" + Pick(1, "given") + "/" + Location(0, "");
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'one/given/0/');
  assert.equal(script.invoke('Location'),'23/host');
});

test('caller attributes use the call site file and line across source files',t=>{
  const script = new CSharpInterpreter().create([
    {path:'Helpers.cs',source:`using System.Runtime.CompilerServices;
      using Member = System.Runtime.CompilerServices.CallerMemberNameAttribute;
      static class Helpers {
        public static string Read([Member] string name = "-", [CallerLineNumber] object line = null,
          [CallerFilePath] string source = "-") => $"{name}/{line}/{line.GetType().Name}/{source}";
      }`},
    {path:'/virtual/Caller.cs',source:'class Sample {\n string Run() =>\n Helpers.Read();\n}'}
  ],'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Run/3/Int32//virtual/Caller.cs');
});

test('namespace-qualified overloads distinguish value types, enum constants and delegate declarations',t=>{
  const script = new CSharpInterpreter().create(`
    namespace Left { struct Key {} enum Mode { On } delegate int Read(); }
    namespace Right { struct Key {} enum Mode { On } delegate int Read(); }
    class Sample {
      string Pick(Left.Key key) => "L";
      string Pick(Right.Key key) => "R";
      string State(Right.Mode mode) => "R";
      string State(Left.Mode mode) => "L";
      string Map(Left.Read read) => "L";
      string Map(Right.Read read) => "R";
      string Run() {
        var m = Right.Mode.On;
        return Pick(new Left.Key()) + Pick(new Right.Key())
             + State(Left.Mode.On) + State(m)
             + Map((Left.Read)null) + Map((Right.Read)null);
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'LRLRLR');
});

test('namespace aliases preserve array, generic, ref, dynamic and lambda parameter identity',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using A = Left.Item;
    using B = Right.Item;
    namespace Left { class Item {} }
    namespace Right { class Item {} }
    class Sample {
      string Pick(Left.Item item) => "L";
      string Pick(Right.Item item) => "R";
      string Change(ref Left.Item item) => "L";
      string Change(ref Right.Item item) => "R";
      string Rows(Left.Item[] data) => "L";
      string Rows(Right.Item[] data) => "R";
      string Read(Func<Left.Item,int> f) => "L";
      string Read(Func<Right.Item,int> f) => "R";
      string ListOf(List<Left.Item> items) => "L";
      string ListOf(List<Right.Item> items) => "R";
      string Run() {
        A a = new A();
        B b = null;
        dynamic item = new B();
        return Change(ref a) + Change(ref b) + Pick(a) + Pick(item)
             + Rows(new A[0]) + Rows((B[])null) + Read((A x)=>1) + Read((B x)=>2)
             + ListOf(new List<A>()) + ListOf(new List<B>());
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'LRLRLRLRLR');
});

test('field, property and method results bind in their declaration namespace',t=>{
  const script = new CSharpInterpreter().create(`
    namespace Left { class Item {} class Source { public Item Field; public Item Get() => null; } }
    namespace Right { class Item {} class Source { public Item Value => null; } }
    class Sample {
      string Pick(Left.Item item) => "L";
      string Pick(Right.Item item) => "R";
      string Run() => Pick(new Left.Source().Field) + Pick(new Right.Source().Value) + Pick(new Left.Source().Get());
      string Ambiguous() => Pick(null);
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'LRL');
  assert.throws(()=>script.invoke('Ambiguous'),/Ambiguous method invocation/);
});

test('lambda inference follows nested DTO declarations across files without running getters',t=>{
  const script = new CSharpInterpreter().create([
    {path:'Data.cs',source:`
      namespace Data;
      public record Detail(long Width);
      public class Holder<T> { public T Value => throw new Exception(); }
      public class Row : Holder<Detail> { public uint Count; }
    `},
    {path:'Fields.cs',source:'partial class Sample { Data.Row Current => throw new Exception(); int width; }'},
    {path:'Read.cs',source:`
      using Data;
      partial class Sample {
        string Kind<T,R>(T input, Func<T,R> select) => typeof(R).Name;
        string ByField() => Kind(1, n => Current.Value.Width);
        string Run() {
          var row = new Row();
          short width = 2;
          return ByField() + Kind(row, x => x.Count) + Kind(row, x => x.Value.Width)
               + Kind(1, n => width) + Kind(1, n => this.width) + Kind(1, n => { var Current = 3M; return Current; });
        }
      }
    `}
  ],'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64UInt32Int64Int16Int32Decimal');
});

test('empty LINQ projections preserve field, property, anonymous and nullable result types',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Detail { public long Width => throw new Exception(); }
    class Row { public Detail Item; public uint Count; }
    class Sample {
      Row Current => throw new Exception();
      string Run() {
        var empty = new Row[0];
        var a = empty.Select(x => x.Item.Width).ToArray();
        var b = empty.Select(x => new { Total = x.Count }).Select(x => x.Total).ToArray();
        var c = empty.Select(x => Current.Item.Width).ToArray();
        var d = new int?[0].Select(x => x.HasValue ? x.Value : x.GetValueOrDefault()).ToArray();
        return $"{a.GetType().Name} {b.GetType().Name} {c.GetType().Name} {d.GetType().Name}";
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64[] UInt32[] Int64[] Int32[]');
});

test('lambda members respect hidden base fields and static declarations without initialization',t=>{
  const script = create(`
    class Parent { public long Code; }
    class Child : Parent { public new string Code; }
    static class Config {
      static Config() { Missing(); }
      public static Child Record => throw new Exception();
    }
    string Kind<T,R>(T input, Func<T,R> select) => typeof(R).Name;
    string Run() {
      Parent item = new Child();
      return Kind(item, x => x.Code) + Kind(new Child(), x => x.Code)
           + Kind(1, n => Config.Record.Code);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64StringString');
});

test('lambda inference resolves ref, in and out overloads without accessing storage',t=>{
  const script = create(`
    int calls;
    string Choose(int n) => "value";
    long Choose(ref int n) { calls++; n++; return n; }
    byte Read(in long n) { calls++; return 0; }
    bool Write(out int n) { calls++; n = 1; return true; }
    string Write(out long n) { calls++; n = 2L; return "long"; }
    string Kind<T,R>(T n, Func<T,R> projection) => typeof(R).Name;
    string Run() {
      var a = Kind(2, n => Choose(n));
      var b = Kind(2, n => Choose(ref n));
      var c = Kind(2L, n => Read(in n));
      var d = Kind(2, n => Write(out n));
      var e = Kind(2, n => Write(out long _));
      return $"{a} {b} {c} {d} {e} {calls}";
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'String Int64 Byte Boolean String 0');
});

test('generic lambda calls infer by-reference bounds and propagate out declarations by name',t=>{
  const script = create(`
    class Box<T> { public T Value; }
    short field;
    T Read<T>(ref T item) => throw new Exception();
    TOut Make<TOut>(out TOut item) => throw new Exception();
    bool Copy<T>(T source, out T target) => throw new Exception();
    string Kind<T,R>(T n, Func<T,R> projection) => typeof(R).Name;
    string Run() {
      var a = Kind(1U, n => Read(ref n));
      var b = Kind(1, n => Make(out long value));
      var c = Kind(1, n => Copy(n, out _));
      var d = Kind(1L, n => { Copy(target:out var item, source:n); return item; });
      var e = Kind(1U, n => { if (Copy(n,out var item)) return item; return 0U; });
      var f = Kind(1U, n => Copy(n,out var item) ? item : 0U);
      var g = Kind(1, n => Read(ref field));
      var h = Kind(new Box<long>(), b => Read(ref b.Value));
      return $"{a} {b} {c} {d} {e} {f} {g} {h}";
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'UInt32 Int64 Boolean Int64 UInt32 UInt32 Int16 Int64');
});

test('lambda inference resolves overloads in the caller without running the receiver or method',t=>{
  const script = new CSharpInterpreter().create(`
    static class Inspector {
      public static string Kind<T,R>(T value, Func<T,R> selector) => typeof(R).Name;
      static byte Label(int number) => 0;
    }
    class Base {
      protected bool Flag(int number) => true;
    }
    class Sample : Base {
      int calls;
      string Label(int number) { calls++; return "x"; }
      long Label(long number) { calls++; return 0; }
      string Run() {
        var a = Inspector.Kind(2, n => Label(n));
        var b = Inspector.Kind(2L, n => this.Label(n));
        var c = Inspector.Kind(2, n => Flag(n));
        return $"{a} {b} {c} {calls}";
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'String Int64 Boolean 0');
});

test('nested generic calls infer lambda result types from metadata without initialization',t=>{
  const script = create(`
    static class Utility {
      static Utility() { Missing(); }
      public static T Identity<T>(T value) => value;
      public static TResult Convert<TResult>(int count = 0) => default;
      public static T[] Wrap<T>(T item) => new T[] {item};
    }
    string Kind<T,R>(T value, Func<T,R> selector) => typeof(R).Name;
    string Item<T,R>(T value, Func<T,R[]> selector) => typeof(R).Name;
    string Run() => Item(2U, x => Utility.Wrap(Utility.Identity(x)))
                  + Kind(2, x => Utility.Convert<bool>(count:x));
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'UInt32Boolean');
});

test('overload ranking uses the result of a call on an inferred lambda parameter',t=>{
  const script = create(`
    class Box<T> { public T Read() => throw new Exception(); }
    string Pick(Func<Box<int>,int> selector) => "int";
    string Pick(Func<Box<int>,long> selector) => "long";
    string Run() => Pick(box => box.Read());
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'int');
});

test('lambda overloads compare arity, explicit inputs and explicit or inferred results',t=>{
  const script = create(`
    string Source(Func<int,string> f) => "I";
    string Source(Func<long,string> f) => "L";
    string Target(Func<int,int> f) => "I";
    string Target(Func<int,long> f) => "L";
    string Target(Func<int,int,int> f) => "B";
    string Ignore(Action<int> a) => "A";
    string Run() => Source((long x) => x.ToString()) + Target(x => x+1)
                  + Target(long (int x) => x) + Target((x,y) => x+y) + Ignore(delegate {});
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'LILBA');
});

test('custom delegate inference follows Invoke instead of generic parameter order',t=>{
  const script = create(`
    delegate TResult Map<TResult,TInput>(TInput input);
    delegate bool Check<T>(T a,T b);
    int calls;
    string Inspect<T,R>(Map<R,T> map) => typeof(T).Name + typeof(R).Name;
    string Pair<T>(Check<T> check) => typeof(T).Name;
    string Run() {
      var a = Inspect((long x) => { calls++; return x.ToString(); });
      var b = Inspect(bool (string s) => s.Length > 0);
      var c = Pair((uint x,uint y) => x < y);
      return $"{a} {b} {c} {calls}";
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64String StringBoolean UInt32 0');
});

test('lambda output bounds follow local variables, branches and indexed inputs',t=>{
  const script = create(`
    string Kind<T,R>(Func<T,R> f) => typeof(R).Name;
    string Run() {
      var a = Kind((int x) => { if (x>0) return 1L; return 0; });
      var b = Kind((long[] values) => { var first = values[0]; return first; });
      var c = Kind((int n) => n switch { 0 => 2L, _ => 1 });
      return $"{a} {b} {c}";
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64 Int64 Int64');
});

test('lambda chains infer dependent output types independently of argument order',t=>{
  const script = create(`
    string Chain<A,B,C>(Func<A,B> first, Func<B,C> second, A value) =>
        typeof(A).Name + typeof(B).Name + typeof(C).Name;
    string Run() => Chain(second:y=>y.Length, first:x=>x.ToString(), value:1L);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64StringInt32');
});

test('fully typed lambdas supply a natural Func bound for an unconstrained T',t=>{
  const script = create(`
    bool IsNatural<T>(T f) => typeof(T) == typeof(Func<long,string>);
    bool Run() => IsNatural((long n) => n.ToString());
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),true);
});

test('expanded List params use fresh CLR lists and preserve ordinary list arguments',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Sample {
      int Count(params List<int> values) => values.Count;
      int Append(params List<int> values) { values.Add(4); return values.Count; }
      string Describe<T>(params List<T> values) => typeof(T).Name + values.Count;
      string Boxes(params List<object> values) => values[0].GetType().Name + values[1].GetType().Name;
      int Rows(params List<int[]> values) => values.Count;
      string Run() {
        var existing = new List<int>() {1,2};
        return $"{Count(1,2,3)},{Append()},{Append()},{Append(existing)},{existing.Count},"
             + Describe(existing) + Describe(1U,2U) + Boxes(1U,1L) + Rows(new int[] {1,2});
      }
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'3,1,1,3,3,Int323UInt322UInt32Int641');
});

test('expanded HashSet params deduplicate typed values and retain existing set identity',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Sample {
      int Count(params HashSet<int> xs) => xs.Count();
      int Add(params HashSet<int> xs) { xs.Add(4); return xs.Count; }
      int Boxes(params HashSet<object> xs) => xs.Count;
      int Groups(params HashSet<HashSet<int>> xs) => xs.Count;
      string Describe<T>(params HashSet<T> xs) => typeof(T).Name + xs.Count;
      string Run() {
        var data = new HashSet<int>{1,2};
        return $"{Count(1,1,2)},{Add()},{Add()},{Add(data)},{data.Count},{Groups(data)},"
             + Describe(data) + Describe(1L,1L,2L) + Boxes(1,1U,1L,1U);
      }
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'2,1,1,3,3,1,Int323Int6423');
});

test('mutable interface params use fresh lists and preserve an existing collection',async t=>{
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Sample {
      int Append(params IList<int> xs) { xs.Add(5); return xs.Count; }
      int Insert(params ICollection<int> xs) { xs.Add(5); return xs.Count; }
      int[] Run() {
        var set = new HashSet<int>{1,5};
        return new[] {Append(1,1),Insert(1,1),Insert(xs:set),set.Count};
      }
    }
  `);
  t.after(()=>script.dispose());
  assert.deepEqual(script.invoke('Run'),[3,3,2,2]);
});

test('script collection params construct and populate only the selected overload',async t=>{
  const script = await new CSharpInterpreter({classes:{Bag(){throw Error('Host factory called');}}}).createAsync(`
    using System.Collections;
    using System.Collections.Generic;
    class Bag : IEnumerable<int> {
      public static int Created;
      public int Sum;
      public Bag() { Created++; }
      public void Add(int x) { Sum = 10*Sum+x; }
      public IEnumerator<int> GetEnumerator() { yield return Sum; }
      IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    class Sample {
      int Sum(params Bag data) => data.Sum;
      int Pick(int value) => value;
      int Pick(params Bag data) => data.Sum;
      public string Run() {
        int first = Pick(5);
        int made = Bag.Created;
        var existing = new Bag {3,4};
        return $"{first},{made},{Sum(7,8)},{Sum()},{Sum(existing)},{Bag.Created}";
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'5,0,78,0,34,3');
});

test('open templates with missing inference bounds do not participate in overload selection',t=>{
  const script = create(`
    string Pick<T>(T value) => "T";
    string Pick(object value) => "O";
    string ArrayOrObject<T>(T[] data) => "A";
    string ArrayOrObject(object data) => "O";
    string Unused<T>(int value) => "I";
    string Unused(long value) => "L";
    string Run() => Pick(null) + Pick<string>(null) + ArrayOrObject(null)
                 + ArrayOrObject((byte[])null) + Unused(1) + Unused<bool>(1);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'OTOALI');
});

test('generic params infer declared array elements even for null and respect object casts',t=>{
  const script = create(`
    string Read<T>(params T[] args) => typeof(T).Name + (args == null ? "-" : args.Length.ToString());
    string Run() {
      uint[]? empty = null;
      return Read((int[])null) + Read(empty) + Read((object)new int[] {1,2}) + Read((object)null);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int32-UInt32-Object1Object1');
});

test('jagged params distinguish an expanded array element from a normal argument array',t=>{
  const script = create(`
    int Size(params int[][] rows) => rows == null ? -1 : rows.Length;
    int Count<T>(params T[] rows) => rows == null ? -1 : rows.Length;
    string Run() {
      int[] row = new int[] { 1, 2 };
      int[][] data = new int[][] { row,row };
      return $"{Size(row)},{Size((int[])null)},{Size(data)},{Size((int[][])null)}"
           + $",{Count<int[]>(row)},{Count<int[]>((int[])null)},{Count<int[]>(data)}";
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'1,1,2,-1,1,1,2');
});

test('object parameters retain numeric identity across casts, named arguments and forwarding', t=>{
  const script = create(`
    string Name(object value) => value.GetType().Name;
    string Pair(object left, System.Object right) => Name(left) + Name(right);
    string Run() {
      object n = 1U;
      long? small = 1L;
      return Pair(right: (object)1.0, left: n) + Pair((byte)1, small);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'UInt32DoubleByteInt64');
});

test('object selects statically while dynamic dispatch sees the boxed value type', t=>{
  const script = create(`
    class Base {}
    class Child : Base {}
    string Pick(int n) => "int";
    string Pick(uint n) => "uint";
    string Pick(object n) => n is uint && !(n is int) ? "object" : "wrong";
    string Pick(Base n) => "base";
    string Pick(Child n) => "child";
    string Forward(object n) {
      dynamic d = n;
      return Pick(n) + Pick(d);
    }
    string Run() {
      Base b = new Child();
      dynamic d = b;
      return Forward(1U) + Pick(d);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'objectuintchild');
});

test('expanded object params preserve equal-valued boxes through array forwarding', t=>{
  const script = create(`
    string Name(object n) => n.GetType().Name;
    string Join(params object[] xs) => Name(xs[0]) + Name(xs[1]) + Name(xs[2]);
    string Pack(params object[] xs) => Join(xs);
    string Run() {
      object n = 1L;
      return Pack(1U, n, (object)1.0);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'UInt32Int64Double');
});

test('object params pack value arrays and object casts as one element', t=>{
  const script = create(`
    int Size(params object[] values) => values == null ? -1 : values.Length;
    string Run() {
      string[] words = new string[] { "a", "b" };
      return $"{Size(new int[] {1,2})},{Size(words)},{Size((object)words)},{Size((object)null)},{Size(null)},{Size()}"
           + $",{Size((string)null)},{Size((int[])null)},{Size((string[])null)}";
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'1,2,1,1,-1,0,1,1,-1');
});

test('equivalent generic signatures prefer nested array and constructed parameters', t=>{
  const script = create(`
    class Box<T> {}
    string Pick<T>(T arg) => "outer";
    string Pick<T>(T[] arg) => "array";
    string Pick<T>(T[][] arg) => typeof(T).Name;
    string Read<T>(Box<Box<T>> arg) => typeof(T).Name;
    string Read<T>(Box<T> arg) => "box";
    string Read<T>(T arg) => "outer";
    string Run() => Pick(new int[0][]) + Read(new Box<Box<bool>>());
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int32Boolean');
});

test('generic specificity follows inherited interfaces and named argument order', t=>{
  const script = create(`
    interface ISource<T> {}
    class Box<T> {}
    class Base<T> : ISource<Box<T[]>> {}
    class Values : Base<long> {}
    string Read<T>(ISource<T> arg, int id) => "source";
    string Read<T>(ISource<Box<T>> arg, int id) => "box";
    string Read<T>(ISource<Box<T[]>> arg, int id) => typeof(T).Name;
    string Run() => Read(id: 1, arg: new Values());
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64');
});

test('generic specificity cannot offset a less specific parameter elsewhere', t=>{
  const script = create(`
    int Pick<T,U>(T[] a, U b) => 1;
    int Pick<T,U>(U a, T[] b) => 2;
    int Run() => Pick(new int[0], new int[0]);
  `);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Run'),/Ambiguous method invocation/);
});

test('generic collection candidates require compatible element types and allow covariance', t=>{
  const script = create(`
    class Parent {}
    class Child : Parent {}
    string Read(IEnumerable<string> arg) => "string";
    string Read<T>(IEnumerable<T> arg) => typeof(T).Name;
    string Pick(IEnumerable<Parent> arg) => "parent";
    string Pick(object arg) => "object";
    string Run() => Read(new int[0]) + Pick(new Child[0]) + Pick(new bool[0]);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int32parentobject');
});

test('extension caller attributes retain receiver and argument syntax and the original source location',t=>{
  const files = [
    {path:'Extensions.cs',source:`using System.Runtime.CompilerServices;
static class Extensions {
  public static string Describe<T>(this T source, int amount,
    [CallerArgumentExpression("source")] string expr = "",
    [CallerArgumentExpression("amount")] string arg = "",
    [CallerMemberName] string owner = "",
    [CallerFilePath] string file = "",
    [CallerLineNumber] int line = 0)
    => expr + "|" + arg + "|" + owner + "|" + file + "|" + line;
  public static string Change(this ref int value,
    [CallerArgumentExpression("value")] string expr = "") {
    value++;
    return expr;
  }
  extension(int n) {
    public string Label([CallerArgumentExpression("n")] string receiver = "",
      [CallerMemberName] string owner = "") => receiver + ":" + owner;
    public string this[int x, [CallerArgumentExpression("n")] string receiver = "",
      [CallerArgumentExpression("x")] string arg = "", [CallerMemberName] string owner = ""]
      => receiver + ":" + arg + ":" + owner;
  }
}`},
    {path:'Sample.cs',source:`class Sample {
  int count;
  int Next() => ++count;
  public string Run() => (Next() + 1).Describe(amount: count * 2) + "|" + count;
  public string Override() => Next().Describe(owner: "manual", amount: 3, expr: "given");
  public string Reference() => count.Change() + "|" + count;
  public string Conditional() { string s = "hello"; return s?.Describe(4); }
  public string Static() => Extensions.Describe(Next(), 1);
  public string Multiline() => Next()
    .Describe(5);
  public string Block() => (2 + 3).Label();
  public string Index() => (3 + 4)[count + 1];
}`}
  ];
  const session = new CSharpInterpreter().createSession(files);
  t.after(()=>session.dispose());
  for (const [method,expected] of [
    ['Run','Next() + 1|count * 2|Run|Sample.cs|4|1'],
    ['Override','given|3|manual|Sample.cs|5'],
    ['Reference','count|1'],
    ['Conditional','s|4|Conditional|Sample.cs|7'],
    ['Static','Next()|1|Static|Sample.cs|8'],
    ['Multiline','Next()|5|Multiline|Sample.cs|10'],
    ['Block','2 + 3:Block'],
    ['Index','3 + 4:count + 1:Index']
  ]) assert.equal(session.create('Sample').invoke(method),expected,method);
});

test('extension overloads compare the original generic receiver shapes',t=>{
  const script = new CSharpInterpreter().create(`
    static class Extensions {
      public static string Describe<T>(this IEnumerable<T> values) => "flat";
      public static string Describe<T>(this IEnumerable<T[]> values) => typeof(T).Name;
    }
    class Sample { string Run() => (new int[0][]).Describe(); }
  `, 'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int32');
});

test('null selects the most specific reference target without running initializers', t=>{
  const script = create(`
    class Base { static Base() { Missing(); } }
    class Derived : Base {}
    string Choose(object arg) => "O";
    string Choose(Base arg) => "B";
    string Choose(Derived arg) => "D";
    string Text(object arg) => "O";
    string Text(string arg) => "S";
    string Run() {
      Base b = null;
      object boxed = null;
      return Choose(null) + Choose(b) + Choose(boxed) + Text(null) + Text(boxed);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'DBOSO');
  assert.equal(script.invoke('Choose',null),'D');
});

test('reference conversions follow class and interface hierarchy independently of declaration order', t=>{
  const script = create(`
    interface IRoot<T> {}
    interface IDerived<T> : IRoot<T[]> {}
    class Base : IDerived<int> {}
    class Middle : Base {}
    class Leaf : Middle {}
    string Class(Middle arg) => "M";
    string Class(Base arg) => "B";
    string Interface(IRoot<int[]> arg) => "R";
    string Interface(IDerived<int> arg) => "I";
    string Mixed(IDerived<int> arg) => "I";
    string Mixed(Base arg) => "B";
    string Run() {
      Leaf leaf = new();
      IRoot<int[]> root = leaf;
      return Class(leaf) + Interface(leaf) + Interface(null) + Mixed(leaf) + Mixed(null) + Interface(root);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'MIIBBR');
});

test('unrelated interfaces stay ambiguous and declared base arguments cannot downcast', t=>{
  const script = create(`
    interface ILeft {}
    interface IRight {}
    class Base {}
    class Child : Base, ILeft, IRight {}
    string Choose(ILeft arg) => "L";
    string Choose(IRight arg) => "R";
    string Choose(object arg) => "O";
    string Narrow(Child arg) => "C";
    string Narrow(object arg) => "O";
    string Ambiguous() => Choose(new Child());
    string Run() { Base item = new Child(); return Narrow(item) + Choose(item); }
  `);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Ambiguous'),/Ambiguous/);
  assert.throws(()=>script.invoke('Choose',null),/Ambiguous/);
  assert.equal(script.invoke('Run'),'OO');
});

test('array and generic collection targets compare using their reference conversions', t=>{
  const script = create(`
    class Base {}
    class Child : Base {}
    string Pick(Base[] values) => "B";
    string Pick(Child[] values) => "C";
    string Pick(object[] values) => "O";
    string Read(IEnumerable<int> values) => "E";
    string Read(ICollection<int> values) => "C";
    string Read(IList<int> values) => "L";
    string Run() => Pick(null) + Read(new int[] {1}) + Read(null);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'CLL');
});

test('implicit source operators run only for selected arguments and never for rejected overloads', t=>{
  const script = create(`
    class Amount {
      public static int Calls;
      public static implicit operator int(Amount value) { Calls++; return 7; }
      public static implicit operator string(Amount value) { Calls++; return "seven"; }
    }
    int Read(object value) => -1;
    int Read(int value) => value;
    int Exact(int value) => -1;
    int Exact(Amount value) => 0;
    int Choose(int value) => 1;
    int Choose(string value) => 2;
    int Count() => Amount.Calls;
    int Ambiguous() => Choose(new Amount());
    int Identity() => Exact(new Amount());
    int Selected() => Read(new Amount());
    int Sum(params int[] values) => values[0] + values[1];
    int Expanded() => Sum(new Amount(),new Amount());
  `);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Ambiguous'),/Ambiguous/);
  assert.equal(script.invoke('Identity'),0);
  assert.equal(script.invoke('Count'),0);
  assert.equal(script.invoke('Selected'),7);
  assert.equal(script.invoke('Count'),1);
  assert.equal(script.invoke('Expanded'),14);
  assert.equal(script.invoke('Count'),3);
});

test('destination operators distinguish implicit and explicit conversions during overload selection', t=>{
  const script = create(`
    class Token {
      public int Number;
      public static implicit operator Token(int n) => new Token { Number = n };
      public static explicit operator Token(string n) => new Token { Number = n.Length };
    }
    int Take(Token value) => value.Number;
    int Take(object value) => -1;
    int Implicit() => Take(17);
    int ExplicitOnly() => Take("abc");
    int Cast() => Take((Token)"abc");
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Implicit'),17);
  assert.equal(script.invoke('ExplicitOnly'),-1);
  assert.equal(script.invoke('Cast'),3);
});

test('checked and unchecked narrowing happens before calling a conversion operator',t=>{
  const script = create(`
    struct ByteBox {
      public static int Calls;
      public int Number;
      public static explicit operator ByteBox(byte value) {
        Calls++;
        return new ByteBox { Number = value };
      }
    }
    int Read(int n) => unchecked((ByteBox)n).Number;
    int Checked(int n) => checked((ByteBox)n).Number;
    int Count() => ByteBox.Calls;
  `);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Checked',258),/overflow/i);
  assert.equal(script.invoke('Count'),0);
  assert.equal(script.invoke('Read',258),2);
  assert.equal(script.invoke('Count'),1);
});

test('lifted conversions skip null while a declared nullable operator receives null',t=>{
  const script = create(`
    struct Scale {
      public static int Calls;
      public int Number;
      public static implicit operator Scale(long n) {
        Calls++;
        return new Scale { Number = (int)n };
      }
    }
    struct Optional {
      public int Number;
      public static implicit operator Optional(int n) => new Optional { Number = n };
      public static implicit operator Optional?(int? n) => new Optional { Number = n ?? 23 };
    }
    int Read(Scale? n) => n?.Number ?? -1;
    int Lift(int? x) => Read(x);
    int Declared(int? x) { Optional? result = x; return result?.Number ?? -1; }
    int Count() => Scale.Calls;
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Lift',null),-1);
  assert.equal(script.invoke('Count'),0);
  assert.equal(script.invoke('Lift',8),8);
  assert.equal(script.invoke('Count'),1);
  assert.equal(script.invoke('Declared',null),23);
});

test('incomparable conversion inputs are ambiguous without running either operator',t=>{
  const script = create(`
    class Choice {
      public static int Calls;
      public static implicit operator Choice(int n) { Calls++; return new Choice(); }
      public static implicit operator Choice(uint n) { Calls++; return new Choice(); }
    }
    void Run() { byte n = 4; Choice result = n; }
    int Count() => Choice.Calls;
  `);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Run'),/Ambiguous conversion/);
  assert.equal(script.invoke('Count'),0);
});

test('argument targets use later getter metadata without reading it before construction',t=>{
  const script = create(`
    static int Order;
    class A { public A() { Order = Order * 10 + 1; } }
    class B { public B() { Order = Order * 10 + 2; } }
    string Key { get { Order = Order * 10 + 3; return "b"; } }
    int Pick(A a, int key) => -1;
    int Pick(B b, string key) => Order;
    int Run() => Pick(new(), Key);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),23);
});

test('target typing follows named arguments, expanded params and inferred generic types',t=>{
  const script = create(`
    class Value {
      public int N;
      public Value(int n) { N = n; }
    }
    class Pair {
      public int Code;
      public Pair(Value x, Value y) { Code = 10 * x.N + y.N; }
    }
    int Packed(params Value[] items) => items[0].N + items[1].N;
    T First<T>(T x, T other) => x;
    int Named() => new Pair(y: new(4), x: new(7)).Code;
    int Branches(bool yes) => Packed(yes ? new(2) : new(4), yes switch { true => new(5), _ => new(7) });
    int Generic() => First(default, 13);
    int Explicit() => First<Value>(new(9), new(1)).N;
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Named'),74);
  assert.equal(script.invoke('Branches',true),7);
  assert.equal(script.invoke('Branches',false),11);
  assert.equal(script.invoke('Generic'),0);
  assert.equal(script.invoke('Explicit'),9);
});

test('span overloads prefer read-only literal views and exact declared array or span types',t=>{
  const script = create(`
    string Pick(int[] items) => "A";
    string Pick(Span<int> items) => "S";
    string Pick(System.ReadOnlySpan<int> items) => "R";
    string Views(Span<int> items) => "S";
    string Views(ReadOnlySpan<int> items) => "R";
    string Run() {
      int[] array = [1,2];
      Span<int> mutable = [3];
      ReadOnlySpan<int> view = [4];
      return Pick(items: [5,6]) + Pick([]) + Pick(array) + Pick(mutable) + Pick(view) + Views(array);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'RRASRR');
});

test('expanded span params beat arrays without hiding an exact array argument',t=>{
  const script = create(`
    string Pack(params int[] values) => "A";
    string Pack(params ReadOnlySpan<int> values) => "R";
    string Run() {
      int[] array = [5,7];
      ReadOnlySpan<int> view = array;
      return Pack() + Pack(1) + Pack(2,3) + Pack([4,5]) + Pack(array) + Pack(view);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'RRRRAR');
});

test('span preferences preserve better numeric element conversions and untyped default',t=>{
  const script = create(`
    string A(int[] x) => "A";
    string A(ReadOnlySpan<long> x) => "R";
    string B(short[] x) => "A";
    string B(ReadOnlySpan<int> x) => "R";
    string C(int[] x) => "A";
    string C(ReadOnlySpan<int> x) => "R";
    string Run() => A([1,2]) + B([1,2]) + C(default);
    string Ambiguous() => A([]);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'ARA');
  assert.throws(()=>script.invoke('Ambiguous'),/Ambiguous/);
});

test('generic spans infer from arrays and preserve the original writable storage',t=>{
  const script = create(`
    T Last<T>(System.ReadOnlySpan<T> span) => span[^1];
    T Edit<T>(Span<T> span) { T saved = span[0]; span[0] = span[^1]; return saved; }
    string Pack<T>(params ReadOnlySpan<T> span) => typeof(T).Name + ":" + span.Length;
    int Direct() => Last(new[]{2,3,6});
    string Run() {
      var ns = new[]{2,3,6};
      Span<int> view = ns;
      var x = Last(ns);
      var y = Last(view);
      var z = Edit(ns);
      return $"{x}/{y}/{z}/{ns[0]}/{Pack(ns)}/{Pack(view)}";
    }
    char MissingType() => Last("abc");
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Direct'),6);
  assert.equal(script.invoke('Run'),'6/6/2/6/Int32:3/Int32:3');
  assert.throws(()=>script.invoke('MissingType'),/Unknown method|argument count/);
});

test('generic span and array overloads infer from item types without reevaluating them',t=>{
  const script = create(`
    int calls;
    long Next() { calls++; return 3L; }
    string Pick<T>(T[] values) => "array";
    string Pick<T>(ReadOnlySpan<T> values) => typeof(T).Name;
    string Run() => Pick([1, Next()]) + "/" + calls;
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'Int64/1');
});

test('literal elements rule out incompatible collection parameter types',t=>{
  const script = create(`
    string Choose(int[] values) => "number";
    string Choose(string[] values) => "text";
    string Run() => Choose([1, 2]) + "/" + Choose(["a", "b"]);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'number/text');
});

test('collection builders run only for selected params calls and receive a read-only span',t=>{
  const script = create(`
    [CollectionBuilder(typeof(Factory), nameof(Factory.Make))]
    class Packet : IEnumerable<int> {
      public int Total;
      public Packet(int total) { Total = total; }
      public IEnumerator<int> GetEnumerator() { yield return Total; }
      IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    static class Factory {
      public static int Calls;
      public static Packet Make(int[] items) => throw new Exception("wrong overload");
      public static Packet Make(ReadOnlySpan<string> items) => throw new Exception("wrong element");
      public static Packet Make(ReadOnlySpan<int> items) {
        Calls++;
        int sum = 0;
        foreach (int value in items) sum += value;
        return new Packet(sum);
      }
    }
    int Read(params Packet values) => values.Total;
    int Read(int exact) => -exact;
    int Exact() => Read(4);
    int Empty() => Read();
    int Expanded() => Read(4,5);
    int Literal() => Read([2,4,6]);
    int Existing() => Read(new Packet(7));
    int Count() => Factory.Calls;
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Exact'),-4);
  assert.equal(script.invoke('Existing'),7);
  assert.equal(script.invoke('Count'),0);
  assert.equal(script.invoke('Empty'),0);
  assert.equal(script.invoke('Expanded'),9);
  assert.equal(script.invoke('Literal'),12);
  assert.equal(script.invoke('Count'),3);
});

test('inline array arguments select compatible span overloads and keep writable storage live',t=>{
  const script = create(`
    [InlineArray(3)]
    struct Buffer { int first; }
    void Change(Span<int> values) { values[1] = 17; }
    void Change(Span<long> values) { throw new Exception("wrong element"); }
    int Read(ReadOnlySpan<int> values) => values[1];
    int Read(object value) => -1;
    int Run() {
      Buffer values = default;
      Change(values);
      return Read(values);
    }
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),17);
});

test('aliased collection builder attributes close generic methods over the target arguments',t=>{
  const script = new CSharpInterpreter().create(`
    using Builder = System.Runtime.CompilerServices.CollectionBuilderAttribute;
    [Builder(typeof(Factory), "Create")]
    class Box<T> : IEnumerable<T> {
      public T[] Items;
      public Box(T[] items) { Items = items; }
      public IEnumerator<T> GetEnumerator() { foreach (T item in Items) yield return item; }
      IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    static class Factory {
      internal static Box<T> Create<T>(System.ReadOnlySpan<T> span) => new Box<T>(span.ToArray());
    }
    class Sample {
      string Run() {
        Box<string> left = ["x","y"];
        Box<int> right = [1,2];
        return left.Items[1] + right.Items[0];
      }
    }
  `,'Sample');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),'y1');
});

test('invalid builders cannot reach a writable span, private method or fallback constructor',t=>{
  const script = create(`
    [CollectionBuilder(typeof(Factory), "Create")]
    class Bag : IEnumerable<int> {
      public Bag() { throw new Exception("unexpected constructor"); }
      public IEnumerator<int> GetEnumerator() { yield break; }
      IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    static class Factory {
      static Factory() { throw new Exception("unexpected initializer"); }
      public static Bag Create(Span<int> values) => new Bag();
      private static Bag Create(ReadOnlySpan<int> values) => new Bag();
    }
    void Run() { Bag values = [1]; }
  `);
  t.after(()=>script.dispose());
  assert.throws(()=>script.invoke('Run'),/accessible collection builder/);
});

test('named and expanded arguments retain the source type used to choose a conversion', t=>{
  const script = create(`
    class Token {
      public int Number;
      public static implicit operator Token(int n) => new Token { Number = 1 };
      public static implicit operator Token(uint n) => new Token { Number = 2 };
      public static implicit operator Token(float n) => new Token { Number = 3 };
    }
    int Read(Token first,Token second) => first.Number * 10 + second.Number;
    int Pack(params Token[] items) => Read(items[0],items[1]);
    int Named() => Read(second:1,first:1U);
    int Expanded() => Pack(1.25f,1U);
  `);
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Named'),21);
  assert.equal(script.invoke('Expanded'),32);
});

test('decimal overloads preserve exact values and never accept implicit binary fractions', t => {
  const script = create(`
    string Kind(System.Decimal amount) => "M";
    string Kind(double amount) => "D";
    string Kind(object amount) => "O";
    string Only(decimal amount) => "M";
    string Only(object amount) => "O";
    string Check(double? amount) => "D";
    string Check(string amount) => "S";
    string Check(object amount) => "O";
    string Run(decimal? amount) => Check(amount) + Only(1.0) + Only(1);
  `);
  t.after(()=>script.dispose());
  const amount = decimal('1.0000000000000000000000000001');
  assert.equal(script.invoke('Kind',amount),'M');
  assert.equal(script.invoke('Kind',0.25),'D');
  assert.equal(script.invoke('Kind',{toString(){ throw new Error('Untrusted conversion'); }}),'O');
  assert.throws(()=>script.invoke('Kind',1),/Ambiguous/);
  assert.equal(script.invoke('Run',amount),'OOM');
  assert.equal(script.invoke('Run',null),'OOM');
});

test('host bigint selects signed and unsigned 64-bit overloads by range', () => {
  const script = create(`
    string Kind(ulong n) => "ulong";
    string Kind(long n) => "long";
    string Kind(double n) => "double";
    string Kind(int n) => "int";
  `);
  assert.equal(script.invoke('Kind',42),'int');
  assert.equal(script.invoke('Kind',42n),'long');
  assert.equal(script.invoke('Kind',9223372036854775807n),'long');
  assert.equal(script.invoke('Kind',9223372036854775808n),'ulong');
  assert.equal(script.invoke('Kind',Number.MAX_SAFE_INTEGER + 1),'double');
});

test('numeric overloads prefer signed targets and restrict narrowing to constants', () => {
  const script = create(`
    string Wide(ulong n) => "U";
    string Wide(long n) => "L";
    string Narrow(byte n) => "B";
    string Narrow(sbyte n) => "S";
    string Narrow(object n) => "O";
    string Unsigned(ulong n) => "U";
    string Unsigned(object n) => "O";
    int Code(int n) => n;
    string Run() {
      int number = 1;
      long large = 1L;
      const int small = 1;
      return Wide(1U) + Narrow(1) + Narrow(200) + Narrow(number) + Narrow(small)
        + Unsigned(1L) + Unsigned(large) + Code('A');
    }
  `);
  assert.equal(script.invoke('Run'),'LSBOSUO65');
});

test('typed overloads beat object, including optional and widening conversions', () => {
  const script = create(`
    string F(object n) => "object";
    string F(double n) => "double";
    string F(long n) => "long";
    string F(string n, int index = 1) => "string";
    string G(double n) => "double";
    string G(int n) => "int";
    string Run() {
      double x = 1;
      return F(2) + F(2.5) + F("x") + G(x) + G(1);
    }
  `);
  assert.equal(script.invoke('Run'),'longdoublestringdoubleint');
  assert.equal(script.invoke('F',{}),'object');
  assert.equal(script.invoke('F',null),'string');
});

test('named arguments preserve evaluation order and optional defaults', () => {
  const script = create(`
    int counter;
    int Mix(int a, int b = 4, int c = 5) => a * 100 + b * 10 + c;
    int Run() => Mix(c: ++counter, a: ++counter);
    int Ordered() => Mix(a: 2, 1);
    int Invalid() => Mix(c: 2, 1, a: 3);
    int Duplicate() => Mix(a: 1, a: 2);
  `);
  assert.equal(script.invoke('Run'),241);
  assert.equal(script.invoke('Ordered'),215);
  assert.throws(()=>script.invoke('Invalid'),/wrong argument/);
  assert.throws(()=>script.invoke('Duplicate'),/wrong argument/);
});

test('params binds normal and expanded forms, preferring normal on equal conversions', () => {
  const script = create(`
    int Count(int x) => 100;
    int Count(params int[] xs) => xs.Length;
    int Run() => Count() + Count(7) + Count(2, 4, 6) + Count(xs: new[] { 1, 2 });
  `);
  assert.equal(script.invoke('Run'),105);
});

test('ref, out and in participate in overload selection and maintain aliasing', () => {
  const script = create(`
    void Bump(int n) => n++;
    void Bump(ref int n) => n++;
    void Set(out string n) => n = "text";
    void Set(out int n) => n = 7;
    int Read(int n) => 10;
    int Read(in int n) => 20;
    void Write(in int n) => n = 9;
    int Run() {
      int n = 1;
      Bump(n);
      Bump(ref n);
      Set(out int x);
      return Read(n) + Read(in n) + x + n;
    }
    void Invalid() { int n = 1; Write(in n); }
  `);
  assert.equal(script.invoke('Run'),39);
  assert.throws(()=>script.invoke('Invalid'),/assignment/i);
});

test('ambiguity is reported independently of declaration order', () => {
  const script = create(`
    int F(int a, long b) => 1;
    int F(long a, int b) => 2;
    int G(int a = 1) => 3;
    int G(string a = "x") => 4;
  `);
  assert.throws(()=>script.invoke('F',1,1),/Ambiguous/);
  assert.throws(()=>script.invoke('G'),/Ambiguous/);
});

test('generic identity conversion beats boxing and loses to an exact non-generic method', () => {
  const script = create(`
    int F(object x) => 1;
    int F<T>(T x) => 2;
    int F(int x) => 3;
    int Run() => F("abc") * 10 + F(9);
  `);
  assert.equal(script.invoke('Run'),23);
});

test('named constructor arguments and initializer arguments have separate scopes', () => {
  const script = create(`
    class Pair {
      public int Number;
      public Pair(int x, int y = 2) { Number = x * 10 + y; }
      public Pair(string text) : this(y: text.Length, x: 7) {}
    }
    int Run() => new Pair(y: 8, x: 3).Number + new Pair("abcd").Number;
  `);
  assert.equal(script.invoke('Run'),112);
});

test('more specific script classes and declared base variables select distinct methods', () => {
  const script = create(`
    class Base {}
    class Derived : Base {}
    int Read(Base instance) => 1;
    int Read(Derived instance) => 2;
    int Run() {
      Base item = new Derived();
      return 10 * Read(item) + Read(new Derived());
    }
  `);
  assert.equal(script.invoke('Run'),12);
});

test('nullable value-type dispatch respects the declared type even when a value is present', () => {
  const script = create(`
    int Read(int n) => 1;
    int Read(int? n) => 2;
    int Run(int? item) => 10 * Read(item) + Read(5);
  `);
  assert.equal(script.invoke('Run',3),21);
  assert.equal(script.invoke('Run',null),21);
});

test('literal suffixes distinguish numeric types and char from a string of length one', () => {
  const script = create(`
    string Kind(int n) => "i";
    string Kind(uint n) => "u";
    string Kind(long n) => "l";
    string Kind(ulong n) => "L";
    string Kind(char c) => "c";
    string Kind(string s) => "s";
    string Run() => Kind(1) + Kind(1U) + Kind(1L) + Kind(1UL) + Kind('x') + Kind("x");
  `);
  assert.equal(script.invoke('Run'),'iulLcs');
});
