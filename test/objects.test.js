import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { scriptAssignable } from '../src/runtime/assignability.js';
import { erasable } from '../src/runtime/conditional-targets.js';
import { parse } from '../src/parser.js';
import { metadata } from '../src/clr/metadata.js';

function run(source) { return new CSharpInterpreter().create(source,'Test').invoke('Run'); }

test('collection reflection keeps legacy and generic interface names distinct',()=>{
  assert.equal(run(`
    using System.Collections;
    using System.Collections.Generic;
    class Test {
      bool Run() =>
        typeof(IEnumerable) == typeof(System.Collections.IEnumerable) &&
        typeof(IEnumerable) != typeof(IEnumerable<>) &&
        typeof(IEnumerable).IsInterface && typeof(IEnumerator).IsInterface &&
        typeof(IList).IsInterface && !typeof(IList).IsClass && typeof(IList).BaseType == null &&
        typeof(ICollection).IsInterface && typeof(IDictionary).IsInterface &&
        typeof(IDictionaryEnumerator).IsInterface && typeof(IComparer).IsInterface &&
        typeof(IEqualityComparer).IsInterface && !typeof(IList[]).IsInterface &&
        typeof(IReadOnlySet<>).IsInterface && typeof(IReadOnlySet<string>).IsInterface &&
        typeof(IReadOnlySet<int>).Namespace == "System.Collections.Generic";
    }`),true);
});

test('collection and rounding metadata prefer actual script declarations over short CLR names',()=>{
  assert.equal(run(`
    using System;
    using System.Collections;
    using System.Collections.Generic;
    class IList {}
    class IReadOnlySet<T> {}
    class MidpointRounding {}
    class Test {
      bool Run() =>
        typeof(IList).IsClass && !typeof(IList).IsInterface &&
        typeof(IList) != typeof(System.Collections.IList) &&
        typeof(IReadOnlySet<int>).IsClass && !typeof(IReadOnlySet<int>).IsInterface &&
        typeof(IReadOnlySet<int>) != typeof(System.Collections.Generic.IReadOnlySet<int>) &&
        typeof(MidpointRounding).IsClass && !typeof(MidpointRounding).IsEnum &&
        typeof(MidpointRounding) != typeof(System.MidpointRounding);
    }`),true);
});

test('Math.Round overload metadata uses the system MidpointRounding enum',()=>{
  assert.equal(run(`
    using System;
    class Test {
      bool Run() {
        var type = typeof(MidpointRounding);
        var method = typeof(Math).GetMethod("Round",new Type[]{typeof(decimal),typeof(System.MidpointRounding)});
        return type == typeof(System.MidpointRounding) && type.IsEnum && type.IsValueType &&
          type.FullName == "System.MidpointRounding" && type.GetEnumName(1) == "AwayFromZero" &&
          method.GetParameters()[1].ParameterType == type;
      }
    }`),true);
});

test('type relations match vector interfaces, array covariance and CLR integer storage identities',()=>{
  assert.equal(run(`
    using System;
    using System.Collections;
    using System.Collections.Generic;
    interface IItem {}
    class Item : IItem {}
    class Test {
      bool Run() =>
        typeof(IEnumerable<object>).IsAssignableFrom(typeof(string[])) &&
        typeof(Item[]).IsAssignableTo(typeof(IReadOnlyCollection<IItem>)) &&
        typeof(IList<IItem>).IsAssignableFrom(typeof(Item[])) &&
        typeof(string[]).IsAssignableTo(typeof(ICollection<object>)) &&
        typeof(IReadOnlyList<object>).IsAssignableFrom(typeof(int[][])) &&
        typeof(int[]).IsAssignableTo(typeof(IList<uint>)) &&
        typeof(short[]).IsAssignableFrom(typeof(ushort[])) &&
        typeof(int[,]).IsAssignableTo(typeof(IList)) &&
        !typeof(IEnumerable<int>).IsAssignableFrom(typeof(int[,])) &&
        !typeof(IEnumerable<object>).IsAssignableFrom(typeof(int[])) &&
        !typeof(IList<short>).IsAssignableFrom(typeof(int[])) &&
        !typeof(ICollection<byte>).IsAssignableFrom(typeof(bool[])) &&
        !typeof(IEnumerable<>).IsAssignableFrom(typeof(string[])) &&
        !typeof(ISet<string>).IsAssignableFrom(typeof(string[]));
    }`),true);
});

test('collection type relations distinguish mutable interfaces and nested covariance',()=>{
  assert.equal(run(`
    using System.Collections;
    using System.Collections.Generic;
    class Test {
      bool Run() =>
        typeof(IEnumerable<IEnumerable<object>>).IsAssignableFrom(typeof(List<string[]>)) &&
        typeof(List<List<string>>).IsAssignableTo(typeof(IEnumerable<IEnumerable<object>>)) &&
        typeof(IEnumerable<char>).IsAssignableFrom(typeof(string)) &&
        typeof(IEnumerable<object>).IsAssignableFrom(typeof(IList<string>)) &&
        typeof(IReadOnlyList<object>).IsAssignableFrom(typeof(List<string>)) &&
        typeof(IReadOnlySet<int>).IsAssignableFrom(typeof(HashSet<int>)) &&
        typeof(IEnumerable<KeyValuePair<string,int>>).IsAssignableFrom(typeof(Dictionary<string,int>)) &&
        typeof(List<string>).IsAssignableTo(typeof(System.Collections.IList)) &&
        typeof(ICollection).IsAssignableFrom(typeof(Dictionary<string,int>)) &&
        typeof(IEnumerable).IsAssignableFrom(typeof(IList<int>)) &&
        !typeof(ICollection).IsAssignableFrom(typeof(IList<int>)) &&
        !typeof(IList<object>).IsAssignableFrom(typeof(List<string>)) &&
        !typeof(ICollection<object>).IsAssignableFrom(typeof(ICollection<string>)) &&
        !typeof(IList<char>).IsAssignableFrom(typeof(string));
    }`),true);
});

test('collection type relations reject foreign descriptors and unrelated script names',t=>{
  const foreign = {get IsArray(){ throw new Error('probed'); },get Namespace(){ throw new Error('probed'); }};
  const script = new CSharpInterpreter({globals:{foreign}}).create(`
    using System.Collections.Generic;
    namespace Other { class List<T> {} interface IEnumerable<T> {} }
    class Test {
      bool Run() =>
        !typeof(IEnumerable<object>).IsAssignableFrom(foreign) &&
        !typeof(string[]).IsAssignableTo(foreign) &&
        !typeof(IEnumerable<int>).IsAssignableFrom(typeof(Other.List<int>)) &&
        !typeof(Other.IEnumerable<int>).IsAssignableFrom(typeof(int[]));
    }`,'Test');
  t.after(()=>script.dispose());
  assert.equal(script.invoke('Run'),true);
});

test('constructor metadata exposes public script signatures without initialization or invocation',()=>{
  assert.equal(run(`
    using System;
    using System.Reflection;
    class Parent {
      public Parent() {}
      public Parent(double extra) {}
    }
    class Child : Parent {
      static Child() { throw new Exception(); }
      private Child() {}
      public Child(int id,string label = "default") { throw new Exception(); }
      public Child(ref int source) {}
    }
    class Test {
      bool Run() {
        var type = typeof(Child);
        ConstructorInfo[] all = type.GetConstructors();
        all[0] = null;
        ConstructorInfo ctor = type.GetConstructor(new Type[]{typeof(int),typeof(string)});
        var args = ctor.GetParameters();
        var byRef = type.GetConstructor(new [] { typeof(int).MakeByRefType() });
        return all.Length == 2 && type.GetConstructors()[0] != null &&
          type.GetConstructor(Type.EmptyTypes) == null && type.GetConstructor(new []{typeof(double)}) == null &&
          type.GetConstructor(new []{typeof(int)}) == null && byRef.GetParameters()[0].ParameterType.IsByRef &&
          ctor.Name == ".ctor" && ctor.IsConstructor && !ctor.IsStatic && ctor.IsPublic &&
          ctor.DeclaringType == type && ctor.ReflectedType == type &&
          ctor.GetType() == typeof(ConstructorInfo) && args[0].Member == ctor &&
          args[0].Name == "id" && args[1].IsOptional && (string)args[1].DefaultValue == "default";
      }
    }`),true);
});

test('ctor metadata distinguishes primary, default, abstract, explicit and implicit value constructors',()=>{
  assert.deepEqual(run(`
    using System;
    class Plain {}
    class Primary<T>(T key);
    abstract class Base(int id);
    struct Empty {}
    struct Explicit { public Explicit() {} }
    record Sample<T>(T Value);
    record struct Pair(int A,int B);
    static class Utility {}
    class Test {
      int[] Run() => [
        typeof(Plain).GetConstructor(Type.EmptyTypes).GetParameters().Length,
        typeof(Primary<>).GetConstructors()[0].GetParameters()[0].ParameterType.GenericParameterPosition,
        typeof(Primary<string>).GetConstructor(new []{typeof(string)}).GetParameters().Length,
        typeof(Base).GetConstructors().Length, typeof(Empty).GetConstructors().Length,
        typeof(Explicit).GetConstructors().Length, typeof(Sample<int>).GetConstructors().Length,
        typeof(Pair).GetConstructors()[0].GetParameters().Length, typeof(Utility).GetConstructors().Length
      ];
    }`),[0,0,1,0,0,1,1,2,0]);
});

test('constructor descriptors are session-local and never accept forged type entries or invoke',()=>{
  const {classes:[owner]} = parse('class Plain {}');
  const first = metadata(), second = metadata();
  const descriptor = first.describe(owner).GetConstructor([]);
  assert.deepEqual(first.constructorInfo(descriptor),{owner,method:null,parameters:[]});
  assert.equal(second.constructorInfo(descriptor),undefined);
  assert.equal(first.constructorInfo({...descriptor}),undefined);
  assert.equal(descriptor.Invoke,undefined);
  let probes = 0;
  const forged = [];
  Object.defineProperty(forged,0,{get(){ probes++; return first.describe('int'); }});
  assert.throws(()=>first.describe(owner).GetConstructor(forged),/type descriptor/);
  assert.throws(()=>first.describe(owner).GetConstructor([second.describe('int')]),/type descriptor/);
  assert.equal(probes,0);
});

test('partial generic signatures ignore annotation differences on class and unconstrained parameters',()=>{
  const instance = new CSharpInterpreter().create(`
    #nullable enable
    partial class Test<T> where T:class {
      public partial int A(T? value);
      public partial int A(T target) => 1;
      public partial int B<K>(K? value);
      public partial int B<U>(U target) => 2;
      public partial int C<K>(K[]? values) where K:class;
      public partial int C<U>(U?[] items) where U:class => items.Length;
      int Run() => A(value:null) + B<int>(value:7) + C<string>(values:["a","b"]);
    }`,'Test<string>');
  assert.equal(instance.invoke('Run'),5);
});

test('partial signatures retain distinct struct and unmanaged nullable overloads',()=>{
  for (const constraint of ['struct','unmanaged']) {
    const source = `
      partial class Test {
        public partial int Read<T>(T value) where T:${constraint};
        public partial int Read<T>(T? maybe) where T:${constraint};
        public partial int Read<U>(System.Nullable<U> optional) where U:${constraint} => 2;
        public partial int Read<U>(U exact) where U:${constraint} => 1;
        int Run() => Read<int>(maybe:null) * 10 + Read<int>(value:3);
      }`;
    const {classes:[type]} = parse(source);
    assert.deepEqual(type.methods.slice(0,2).map(m=>m.parameters[0].definitionName),['maybe','value']);
    assert.equal(run(source),21);
  }
});

test('Expression.Lambda compiles Func and Action signatures selected from Type arrays',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Test {
      static int observed;
      public static void Set(int n) { observed = n; }
      string Run() {
        var p = Expression.Parameter(typeof(int), "x");
        Type[] types = { typeof(int), typeof(int) };
        var func = Expression.GetDelegateType(types);
        types[1] = typeof(void);
        var action = Expression.GetDelegateType(types);
        var plus = Expression.Lambda(func, Expression.Add(p, Expression.Constant(1)), p);
        var put = Expression.Lambda(action, Expression.Call(typeof(Test), "Set", null, p), p);
        var result = plus.Compile().DynamicInvoke(41);
        put.Compile(true).DynamicInvoke(result);
        return $"{func == Expression.GetFuncType(typeof(int), typeof(int))}/{action == Expression.GetActionType(typeof(int))}/{Expression.GetDelegateType(typeof(void)) == typeof(Action)}/{observed}";
      }
    }`,'Test');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'True/True/True/42');
});

test('delegate signature factories reject malformed input without invoking host getters',async t=>{
  let probes = 0;
  const fake = {get FullName(){ probes++; return 'System.Void'; }};
  const array = Object.defineProperty([],0,{get(){ probes++; return fake; }});
  const instance = await new CSharpInterpreter({globals:{fake,array}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Test {
      int Run() {
        int failures = 0;
        try { Expression.GetFuncType(); } catch (ArgumentException) { failures++; }
        try { Expression.GetActionType(typeof(void)); } catch (ArgumentException) { failures++; }
        try { Expression.GetDelegateType(typeof(void),typeof(int)); } catch (ArgumentException) { failures++; }
        try { Expression.GetActionType(null); } catch (ArgumentNullException) { failures++; }
        try { Expression.GetFuncType(fake); } catch (ArgumentException) { failures++; }
        try { Expression.GetDelegateType(array); } catch (ArgumentException) { failures++; }
        return failures;
      }
    }`,'Test');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),6);
  assert.equal(probes,0);
});

test('Expression.Call compiles typed Math and string overloads, snapshotting the argument list',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Test {
      string Run() {
        var n = Expression.Parameter(typeof(int),"n");
        var abs = Expression.Call(typeof(Math),"Abs",null,n);
        var slice = Expression.Call(Expression.Constant("abcd"),"Substring",Type.EmptyTypes,abs);
        var upper = Expression.Call(slice,"ToUpperInvariant",null);
        Expression[] args = { upper, Expression.Constant("!") };
        var join = Expression.Call(typeof(string),"Concat",null,args);
        args[1] = Expression.Constant("?");
        var read = Expression.Lambda<Func<int,string>>(join,n).Compile();
        return $"{abs.Method.Name}:{abs.Type.Name}:{join.Arguments.Count}:{read(-2)}";
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),'Abs:Int32:2:CD!');
});

test('Expression.Call only reuses method descriptors bound in the current session',async()=>{
  const source = `
    using System;
    using System.Linq.Expressions;
    class Test {
      object Method() => Expression.Call(typeof(Math),"Abs",null,Expression.Constant(1)).Method;
      bool Reject(object method) {
        try { Expression.Call(method,Expression.Constant(-3)); }
        catch (ArgumentException) { return true; }
        return false;
      }
    }`;
  const engine = new CSharpInterpreter();
  const a = await engine.createAsync(source,'Test');
  const b = await engine.createAsync(source,'Test');
  const method = a.invoke('Method');
  assert.equal(a.invoke('Reject',method),false);
  assert.equal(b.invoke('Reject',method),true);
  assert.equal(a.invoke('Reject',{...method}),true);
  a.dispose();
  b.dispose();
});

test('Expression.Call defers script method execution and supports generics and virtual dispatch',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Root { public virtual int Score(int n) => n; }
    class Child : Root { public override int Score(int n) => n + 4; }
    class Test {
      static int calls;
      public static T Echo<T>(T value) { calls++; return value; }
      string Run() {
        var p = Expression.Parameter(typeof(Root),"x");
        var score = Expression.Call(p,"score",null,Expression.Constant(5));
        var echo = Expression.Call(typeof(Test),"Echo",new Type[]{typeof(int)},score);
        var run = Expression.Lambda<Func<Root,int>>(echo,p).Compile();
        return $"{echo.Method.GetGenericArguments()[0].Name}:{calls}:{run(new Child())}:{calls}";
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),'Int32:0:9:1');
});

test('Expression.Call rejects unknown methods and untrusted host objects before probing members',async()=>{
  let probes = 0;
  const host = {get Secret() { probes++; return ()=>42; },get Type() { probes++; return {}; }};
  const instance = await new CSharpInterpreter({globals:{host}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Test {
      int Run() {
        int failures = 0;
        try { Expression.Call(typeof(Math),"Abs",null,Expression.Constant("a")); }
        catch (InvalidOperationException) { failures++; }
        try { Expression.Call(Expression.Constant(host),"Secret",null); }
        catch (InvalidOperationException) { failures++; }
        try { Expression.Call(host,"Secret",null); } catch (ArgumentException) { failures++; }
        return failures;
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),3);
  assert.equal(probes,0);
});

test('expression member factories resolve script declarations without evaluating getters',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Root<T> { public T Data; }
    class Item : Root<string> {
      public int Reads;
      public string Label { get { Reads++; return Data; } }
    }
    class Test {
      string Run() {
        var item = new Item { Data = "abc" };
        var p = Expression.Parameter(typeof(Item), "p");
        var field = Expression.Field(p,"data");
        var label = Expression.PropertyOrField(p,"LABEL");
        var size = Expression.Property(label,"length");
        var read = Expression.Lambda<Func<Item,int>>(size,p).Compile();
        return $"{field.Member.Name}:{field.Type.Name}:{label.Member.Name}:{size.Type.Name}:{item.Reads}:{read(item)}:{item.Reads}";
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),'Data:String:Label:Int32:0:3:1');
});

test('expression member factories reject wrong member kinds, static members and host probes',async()=>{
  let probes = 0;
  const host = {
    get Secret() { probes++; return 17; },
    get Type() { probes++; return null; },
    toString() { probes++; return 'Value'; }
  };
  const instance = await new CSharpInterpreter({globals:{host}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Item { public int Value; public string Text => ""; public static int Shared; }
    class Test {
      int Run() {
        int failures = 0;
        var p = Expression.Parameter(typeof(Item),"p");
        try { Expression.Property(p,"Value"); } catch (ArgumentException) { failures++; }
        try { Expression.Field(p,"Text"); } catch (ArgumentException) { failures++; }
        try { Expression.PropertyOrField(p,"Shared"); } catch (ArgumentException) { failures++; }
        try { Expression.PropertyOrField(Expression.Constant(host),"Secret"); }
        catch (ArgumentException) { failures++; }
        try { Expression.Property(host,"Secret"); } catch (ArgumentException) { failures++; }
        try { Expression.Field(p,host); } catch (ArgumentException) { failures++; }
        return failures;
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),6);
  assert.equal(probes,0);
});

test('only optional partial declarations without an implementation omit calls and side effects',()=>{
  assert.equal(run(`
    partial class Test {
      int n;
      Test Make() { n++; return this; }
      partial void Trace(int x);
      void Trace(string text) { n += 3; }
      partial void Active(int x);
      int Run() {
        Make().Trace(++n);
        Trace("active");
        Active(++n);
        return n;
      }
    }
    partial class Test { partial void Active(int value) { n += value; } }
    `),8);
  const methods = parse(`partial class Test {
    partial void Optional();
    private partial void Required();
    partial void Out(out int value);
    static extern partial void External();
    partial int Value();
  }`).classes[0].methods;
  assert.deepEqual(methods.map(erasable),[true,false,false,false,false]);
});

test('conditional calls omit factory receivers, property getters, arguments and overrides',()=>{
  const source = `
    using System.Diagnostics;
    class Log {
      [Conditional("TRACE_UI")] public virtual void Emit(int x) { }
    }
    class Test : Log {
      int reads;
      Test Make() { reads++; return this; }
      Test Current { get { reads++; return this; } }
      public override void Emit(int x) { reads += 10; }
      public int Run() {
        Make().Emit(++reads);
        Current.Emit(++reads);
        this.Emit(++reads);
        base.Emit(++reads);
        Emit(++reads);
        return reads;
      }
    }`;
  assert.equal(run(source),0);
  assert.equal(new CSharpInterpreter({symbols:['TRACE_UI']}).create(source,'Test').invoke('Run'),47);
});

test('conditional target lookup respects imports, qualified names and local function shadowing',()=>{
  const source = `
    using System.Diagnostics;
    using static Diagnostics.Log;
    namespace Diagnostics {
      public static class Log {
        [Conditional("LOG_EVENTS")] public static void Write(int value) { }
      }
    }
    class Test {
      void Trace(int value) { }
      public int Run() {
        [Conditional("LOG_LOCAL")] static void Trace(int value) { }
        int n = 0;
        Write(++n);
        global::Diagnostics.Log.Write(++n);
        Trace(++n);
        return n;
      }
    }`;
  for (const [symbols,expected] of [[[],0],[['LOG_EVENTS'],2],[['LOG_LOCAL'],1]]) {
    const app = new CSharpInterpreter({symbols}).create(source,'Test');
    assert.equal(app.invoke('Run'),expected);
  }
});

test('conditional target discovery never initializes a static receiver or reads its host-backed property',()=>{
  let probes = 0;
  const instance = new CSharpInterpreter({globals:{Probe:()=>++probes}}).create(`
    using System.Diagnostics;
    class Sink {
      static Sink() { Probe(); }
      [Conditional("OBSERVE")] public static void Log(int x) {}
      [Conditional("OBSERVE")] public void Emit(int x) {}
    }
    class Test {
      Sink Receiver { get { Probe(); return new Sink(); } }
      public int Run() {
        Sink.Log(Probe());
        Receiver.Emit(Probe());
        return 0;
      }
    }`,'Test');
  assert.equal(instance.invoke('Run'),0);
  assert.equal(probes,0);
});

test('inline arrays alias the declared field and preserve element refs across other writes',()=>{
  assert.equal(run(`
    using System.Runtime.CompilerServices;
    [InlineArray(Buffer.Size + 1)]
    struct Buffer {
      public const int Size = 2;
      private int first;
      public int First { get => first; set => first = value; }
    }
    class Test {
      int Run() {
        Buffer b = default;
        b.First = 3;
        ref int start = ref b[0];
        ref int end = ref b[2];
        start++;
        b[1] = 5;
        end += 6;
        return 100 * b.First + 10 * b[1] + b[2];
      }
    }`),456);
});

test('nested generic inline arrays copy struct elements independently and retain shared class references',()=>{
  assert.equal(run(`
    [System.Runtime.CompilerServices.InlineArrayAttribute(2)]
    struct Pair<T> { private T first; }
    struct Point { public int X; }
    class Box { public int X; }
    class Test {
      int Run() {
        Pair<Pair<Point>> grid = default;
        grid[1][1].X = 7;
        var copy = grid;
        copy[1][1].X++;
        copy[0][1].X = 3;
        Pair<Box> refs = default;
        refs[1] = new Box();
        var refsCopy = refs;
        refsCopy[1].X = 9;
        return grid[1][1].X * 1000 + copy[1][1].X * 100 +
               (copy[0][1].X + grid[0][1].X) * 10 + refs[1].X;
      }
    }`),7839);
});

test('inline copies preserve boxed numeric types at the first and final element',()=>{
  assert.equal(run(`
    using System.Runtime.CompilerServices;
    [InlineArray(2)] struct Pair { private object first; }
    class Test {
      string Run() {
        Pair a = default;
        a[0] = 1;
        a[1] = 1L;
        var b = a;
        a[1] = null;
        return b[0].GetType().Name + ":" + b[1].GetType().Name;
      }
    }`),'Int32:Int64');
});

test('built-in struct equality and hashing reject inline arrays as in .NET 9 and later',()=>{
  assert.equal(run(`
    using System;
    using System.Runtime.CompilerServices;
    [InlineArray(2)] struct Pair { private int first; }
    class Test {
      int Run() {
        Pair a = default, b = default;
        int failures = 0;
        try { a.Equals(b); } catch (NotSupportedException) { failures++; }
        try { a.GetHashCode(); } catch (NotSupportedException) { failures++; }
        return failures;
      }
    }`),2);
});

test('inline array bounds are catchable and invalid lengths cannot call host functions',()=>{
  assert.equal(run(`
    using System;
    using System.Runtime.CompilerServices;
    [InlineArray(2)] struct Pair { private int first; }
    class Test {
      int Read(int index) {
        Pair p = default;
        try { return p[index]; }
        catch (IndexOutOfRangeException) { return 1; }
      }
      int Run() => Read(-1) + Read(0) + Read(2);
    }`),2);
  let calls = 0;
  for (const length of ['0','100001','Probe()']) {
    const runtime = new CSharpInterpreter({globals:{Probe:()=>++calls}});
    assert.throws(()=>runtime.create(`
      using System.Runtime.CompilerServices;
      [InlineArray(${length})] struct Buffer { int first; }
      class Test { int Run() { Buffer b = default; return b[0]; } }`,'Test').invoke('Run'),
      /Invalid inline array length/);
  }
  assert.equal(calls,0);
  for (const fields of ['', 'int a, b;', 'int Value { get; set; }']) {
    assert.throws(()=>run(`
      using System.Runtime.CompilerServices;
      [InlineArray(2)] struct Buffer { ${fields} }
      class Test { int Run() { Buffer b = default; return b[0]; } }`),
      /requires one instance field/);
  }
});

test('script indexers take object keys and reserved property strings as data',()=>{
  const key = {};
  const script = new CSharpInterpreter({globals:{key}}).create(`
    class Table {
      object saved;
      public object this[object k] { get => k; set => saved = k; }
      public object Saved => saved;
    }
    class Test {
      public bool Run() {
        var table = new Table();
        table[key] = 4;
        return table.Saved == key && table[key] == key && (string)table["__proto__"] == "__proto__";
      }
    }`, 'Test');
  assert.equal(script.invoke('Run'),true);
  script.dispose();
});

test('type checks traverse interface diamonds and the secondary interfaces of a base class',()=>{
  assert.equal(run(`
    interface IRoot {}
    interface ILeft : IRoot {}
    interface IRight : IRoot {}
    interface ILeaf : ILeft, IRight {}
    class Parent {}
    class Base : Parent, ILeaf {}
    class Derived : Base {}
    class Test {
      bool Run() {
        object item = new Derived();
        return item is Parent && item is ILeft && item is IRight &&
          item is IRoot && (item as IRoot) != null;
      }
    }
  `),true);
});

test('transitive generic interfaces retain substituted arguments and namespace identity',()=>{
  assert.equal(run(`
    namespace Domain {
      interface ISource<T> {}
      interface IReader<T> : ISource<T[]> {}
      interface ITable<T> : IReader<T> {}
      class Base<T> : ITable<T> {}
      class Child : Base<int> {}
    }
    namespace Other {
      interface ISource<T> {}
      interface IReader<T> {}
    }
    class Test {
      bool Run() {
        object item = new Domain.Child();
        return item is Domain.ISource<System.Int32[]> && item is Domain.IReader<int> &&
          !(item is Domain.ISource<string[]>) && !(item is Domain.ISource<int>) &&
          !(item is Other.IReader<int>) && !(item is Other.ISource<int[]>);
      }
    }
  `),true);
});

test('closed interface argument aliases resolve in the declaring namespace',()=>{
  assert.equal(run(`
    namespace Data { class Row {} }
    namespace Other { class Row {} }
    namespace Model {
      using Entry = Data.Row;
      using Id = System.Int64;
      interface ISource<T> {}
      interface IView : ISource<Entry>, ISource<Entry[]>, ISource<Id> {}
      class Screen : IView {}
    }
    class Test {
      bool Run() {
        object screen = new Model.Screen();
        return screen is Model.ISource<Data.Row> && !(screen is Model.ISource<Other.Row>)
          && screen is Model.ISource<Data.Row[]> && !(screen is Model.ISource<Data.Row[,]>)
          && screen is Model.ISource<long> && !(screen is Model.ISource<ulong>);
      }
    }
  `),true);
});

test('nested interfaces use the enclosing generic specialization',()=>{
  assert.equal(run(`
    class Model<T> {
      public interface IRoot {}
      public interface IView : IRoot {}
      public class Child : IView {}
    }
    class Test {
      bool Run() {
        object item = new Model<string>.Child();
        return item is Model<string>.IRoot && !(item is Model<int>.IRoot);
      }
    }
  `),true);
});

test('assignability terminates cyclic and expanding interface graphs',()=>{
  const a = {name:'IA',bases:['IB']}, b = {name:'IB',bases:['IA']}, unrelated = {name:'IC'};
  const lookup = name=>({IA:a,IB:b})[name];
  assert.equal(scriptAssignable(a,b,lookup),true);
  assert.equal(scriptAssignable(a,unrelated,lookup),false);
  assert.throws(()=>scriptAssignable(a,unrelated,()=>({...a})),/depth limit/);
});

test('implicit conversions preserve small unsigned inputs across storage and returns',()=>{
  assert.equal(run(`
    class Code {
      public int Id;
      public static implicit operator Code(uint n) => new Code { Id = 1 };
      public static implicit operator Code(int n) => new Code { Id = 2 };
    }
    class Test {
      Code field = 1U;
      Code Make() => 3U;
      public int Run() {
        int Read(Code c, Code d) => c.Id + d.Id;
        Code local = 2U;
        Code assigned = 0;
        assigned = 4U;
        return field.Id + local.Id + assigned.Id + Make().Id + Read(d:5, c:1U);
      }
    }`),7);
});

test('synchronous bodies can use await as an identifier, including nested lambdas and interpolation', () => {
  assert.equal(run(`
    class Test {
      int await(int x) => x + 1;
      string Run() {
        int F(int await) { await++; return await; }
        Func<int,int> increment = await => await + 1;
        return $"{await(1)} {F(2)} {increment(3)}";
      }
    }`),'2 3 4');
});

test('type checks preserve arity, enclosing arguments and namespace identity', () => {
  assert.equal(run(`
    class Box {}
    class Box<T> { public class Child {} }
    namespace Model { class Box {} }
    class Test {
      bool Run() {
        object item = new Box<int>();
        object child = new Box<string>.Child();
        return item is Box<int> && !(item is Box) && !(item is Model.Box) &&
          child is Box<string>.Child && !(child is Box<int>.Child);
      }
    }`),true);
});

test('instance compound operators mutate the receiver and checked operators honor scope', () => {
  assert.equal(run(`
    class Amount {
      public int Value;
      public void operator +=(int delta) { Value += delta * 2; }
      public void operator ++() { Value += 3; }
      public static int operator +(Amount x,int y) => x.Value + y;
      public static int operator checked +(Amount x,int y) => x.Value + y + 100;
    }
    class Test {
      string Run() {
        var amount = new Amount();
        var alias = amount;
        amount += 5;
        amount++;
        ++amount;
        return $"{alias.Value} {checked(amount + 1)} {amount + 1}";
      }
    }`),'16 117 17');
});

test('qualified closed types use canonical primitive aliases and respect shadowing', () => {
  assert.equal(run(`
    namespace N { class Box<T> { public static int N; public TItem Get<TItem>()=>default(TItem);
      public T Read<T>()=>default(T); } }
    class Test {
      string Run(){
        N.Box<int>.N=1; N.Box<string>.N=2;
        var a=new N.Box<int>();
        return $"{N.Box<System.Int32>.N} {N.Box<string>.N} {a.Read<string>() == null}";
      }
    }`),'1 2 True');
});

test('generic inference accounts for script objects and numeric widening', () => {
  assert.equal(run(`
    class Thing {}
    class Wrapper<T> {}
    class Test {
      string Join<T>(T a,T b)=>typeof(T).Name;
      string Item<T>(T x)=>typeof(T).Name;
      string Inner<T>(Wrapper<Wrapper<T>> value)=>typeof(T).Name;
      string Run()=>$"{Join(2.5,2)} {Item(new Thing())} {Inner(new Wrapper<Wrapper<bool>>())}";
    }`),'Double Thing Boolean');
});

test('explicit host metadata can override the default object description', () => {
  const e = new CSharpInterpreter({globals:{item:{GetType:()=>({FullName:'Controls.Button'})}}});
  assert.equal(e.create('class Test { string Run()=>item.GetType().FullName; }').invoke('Run'),'Controls.Button');
});

test('closed generic classes isolate statics and retain runtime type arguments', () => {
  assert.equal(run(`
    class Box<T> {
      static int created;
      public T Value;
      public Box(){created++;}
      public static int Count=>created;
      public string Type()=>typeof(T).Name;
    }
    class Test {
      string Run(){
        var a=new Box<int>(); var b=new Box<string>(); var c=new Box<int>();
        object item=a;
        return $"{a.Type()} {b.Type()} {Box<int>.Count} {Box<string>.Count} {a.Value} {item is Box<string>}";
      }
    }`),'Int32 String 2 1 0 False');
});

test('generic methods substitute explicit and inferred types independently', () => {
  assert.equal(run(`
    class Test {
      T Empty<T>()=>default(T);
      string What<T>(T value)=>typeof(T).Name;
      string Run()=>$"{Empty<int>()} {What(3)} {What("hello")} {What<double>(1)}";
    }`),'0 Int32 String Double');
});

test('computed properties, overloads, inheritance and named optional arguments', () => {
  assert.equal(run(`
    class Counter(int seed) {
      public int Value { get; set; } = seed;
      public virtual int Next(int n = 1) => Value += n;
    }
    class Special(int seed) : Counter(seed) {
      public int Double => Value * 2;
      public override int Next(int n = 1) => base.Next(n) + Double;
    }
    class Test {
      int F(string s) => 0;
      int F(int n) => n;
      int Run() {
        var c = new Special(2);
        return F(c.Next(n: 3)) + c.Next();
      }
    }`),33);
});

test('extension properties, methods, indexers and nested static types', () => {
  assert.equal(run(`
    class Box { public int N; }
    static class Extensions {
      extension(Box b) {
        public int Value { get => b.N; set => b.N = value; }
        public int this[int i] => b.N + i;
        public int Double() => b.Value * 2;
      }
    }
    class Test {
      class Limits { public const int Base = 3; }
      int Run() {
        Box b = new();
        b.Value = Test.Limits.Base;
        return b[1] + b.Double();
      }
    }`),10);
});

test('extension indexers preserve the type of the key for reads and assignments',()=>{
  assert.equal(run(`
    class Box { public int N; }
    static class Extensions {
      extension(Box b) {
        public int this[int i] { get => 1; set => b.N = value; }
        public int this[long i] { get => 2; set => b.N = value + 10; }
      }
    }
    class Test {
      int Run() {
        Box b = new();
        b[i:1L] = 4;
        return b.N * 100 + b[1] * 10 + b[1L];
      }
    }`),1412);
});

test('qualified script names, using aliases and static storage', () => {
  const code = `
    using Next = A.B.Counter;
    namespace A.B { static class Counter { public static int N = 1; } }
    class Test { int Run() { Next.N++; return A.B.Counter.N; } }`;
  assert.equal(run(code),2);
  assert.equal(run(code),2);
});

test('callbacks can be removed with the same method group', () => {
  assert.equal(run(`
    class Test {
      event Action Changed;
      int n;
      void Inc() => n++;
      int Run() {
        Changed += Inc; Changed?.Invoke();
        Changed -= Inc; Changed?.Invoke();
        return n;
      }
    }`),1);
});

test('qualified type lookup distinguishes every segment and counts only top-level type arguments', () => {
  assert.equal(run(`
    namespace Models {
      class Set { public static int N = 1; public class Item<T> { public static int N=7; } }
      class Set<T> { public static int N = 2; public class Item { public static int N=8; } }
      class Set<T,U> { public static int N = 3; }
    }
    class Test {
      string Run() {
        Models.Set<int[,]>.N = 4;
        Models.Set<(int,string)>.N = 5;
        return $"{Models.Set.N} {Models.Set<int>.N} {Models.Set<int,int>.N} " +
          $"{Models.Set<int[,]>.N} {Models.Set<(int,string)>.N} " +
          $"{Models.Set.Item<int>.N} {Models.Set<int>.Item.N}";
      }
    }`),'1 2 3 4 5 7 8');
});

test('nested types inherit enclosing type arguments and keep separate static state', () => {
  assert.equal(run(`
    namespace Models {
      class Outer<T> {
        public class Inner<U> {
          public static int N;
          public Inner() { N++; }
          public string Types() => typeof(T).Name + "/" + typeof(U).Name;
          public class Leaf {
            public T OuterValue;
            public U InnerValue;
          }
          public Leaf NewLeaf() => new Leaf();
        }
        public Inner<bool> Create() => new Inner<bool>();
      }
    }
    class Test {
      string Run() {
        var a = new Models.Outer<int>.Inner<bool>();
        var b = new Models.Outer<string>.Inner<bool>();
        var c = new Models.Outer<System.Int32>().Create();
        var leaf = c.NewLeaf();
        return $"{a.Types()} {b.Types()} {leaf.OuterValue} {leaf.InnerValue} " +
          $"{Models.Outer<int>.Inner<bool>.N} {Models.Outer<string>.Inner<bool>.N}";
      }
    }`),'Int32/Boolean String/Boolean 0 False 2 1');
});

test('an open generic definition preserves parameter names and does not initialize static fields', () => {
  assert.equal(run(`
    class Box<T> { public static int N = Fail(); }
    class Test {
      string Run() {
        var open = typeof(Box<>);
        return open.GetGenericArguments()[0].Name;
      }
    }`),'T');
});

test('closed generic root classes and nested method inference retain both type arguments', () => {
  const script = new CSharpInterpreter().create(`
    namespace A {
      class Parent<T> { public class Child<U> {} }
      class Reader<T> {
        string Pair<X,Y>(Parent<X>.Child<Y> x) => typeof(X).Name + typeof(Y).Name;
        string Run() => Pair(new Parent<T>.Child<string>());
      }
    }`,'A.Reader<int>');
  try { assert.equal(script.invoke('Run'),'Int32String'); }
  finally { script.dispose(); }
});

test('closed aliases and parent statics preserve identity across nested declarations', () => {
  assert.equal(run(`
    using Alias = A.Container<int>.Node<string>;
    namespace A {
      class Container<T> {
        public static int Count;
        public class Node<U> {
          public static int Add() => ++Count;
        }
      }
    }
    class Test {
      string Run() {
        var node = new Alias();
        Alias.Add();
        A.Container<int>.Node<bool>.Add();
        return $"{A.Container<int>.Count} {A.Container<string>.Count} " +
          $"{node is A.Container<int>.Node<string>} {node is A.Container<bool>.Node<string>}";
      }
    }`),'2 0 True False');
});

test('wrong generic arities cannot select a different script type by short name', () => {
  assert.throws(() => run(`
    class Box<T> { public static int Value = 1; }
    class Test { int Run() => Box<int,string>.Value; }
  `), /Unavailable member/);
  assert.throws(() => run(`
    namespace A { class Outer<T> { public class Child {} } }
    class Test { object Run() => new A.Outer<int,string>.Child(); }
  `), /Unavailable class/);
});

test('generic inference picks a supplied numeric bound independently of argument order', () => {
  assert.equal(run(`
    class Test {
      string Common<T>(T a,T b)=>typeof(T).Name;
      string Many<T>(params T[] items)=>typeof(T).Name;
      string Run() => $"{Common(1UL,2U)} {Common(2U,1UL)} {Common(3M,2)} " +
        $"{Many(3U,1,2L)} {Many(2L,1,3U)} {Many(new double[]{1,2})}";
    }`),'UInt64 UInt64 Decimal Int64 Int64 Double');
  assert.equal(run(`
    class Test {
      string Common<T>(T a,T b)=>"generic";
      string Common(object a,object b)=>"objects";
      string Run()=>Common(1M,2.0);
    }`),'objects');
});

test('host bigint arguments infer signed and unsigned 64-bit types without Number conversion', () => {
  const script = new CSharpInterpreter().create('class Test { string Name<T>(T value) => typeof(T).Name; }');
  try {
    assert.equal(script.invoke('Name',-9223372036854775808n),'Int64');
    assert.equal(script.invoke('Name',9007199254740993n),'Int64');
    assert.equal(script.invoke('Name',9223372036854775808n),'UInt64');
    assert.equal(script.invoke('Name',18446744073709551615n),'UInt64');
  } finally { script.dispose(); }
});

test('inference projects nested collection interfaces, dictionaries and rectangular arrays', async t => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Test {
      string Pair<K,V>(IEnumerable<KeyValuePair<K,V>> map) => typeof(K).Name + typeof(V).Name;
      string Inner<T>(IEnumerable<IReadOnlyList<T>> rows) => typeof(T).Name;
      string Matrix<T>(T[,] data) => typeof(T).Name;
      string Run() {
        var map = new Dictionary<string, int>();
        var rows = new List<List<bool>>();
        return $"{Pair(map)} {Inner(rows)} {Inner(new int[][] { new int[] {1} })} {Matrix(new uint[2,3])}";
      }
    }`);
  t.after(() => script.dispose());
  assert.equal(script.invoke('Run'),'StringInt32 Boolean Int32 UInt32');
});

test('lambda inference uses explicit input types and deferred output bounds without executing callbacks', () => {
  assert.equal(run(`
    class Test {
      int calls;
      string Project<T,R>(Func<T,R> transform,T input)=>typeof(R).Name;
      string Inspect<T,R>(Func<T,R> transform)=>typeof(T).Name + typeof(R).Name;
      string Run() {
        var a = Project(x => x.ToString(), 1);
        var b = Project(x => x + 1, 2L);
        var c = Inspect((string s) => { calls++; return s.Length; });
        var d = Inspect(bool (int n) => n > 0);
        return $"{a} {b} {c} {d} {calls}";
      }
    }`),'String Int64 StringInt32 Int32Boolean 0');
});
