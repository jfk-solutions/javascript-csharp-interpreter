import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function script(body, options) {
  return new CSharpInterpreter(options).create('class Sample {' + body + '}');
}

test('prebound Int32 operations agree with the general evaluator at signed boundaries',()=>{
  for (const op of ['+','-','*','/','%','&','|','^','<<','>>','>>>']) {
    const body = `int Run(int x, int n) {
      for (int i=0;i<2;++i) x ${op}= n ${op} (i+1);
      return x;
    }`;
    const fast = script(body), general = script(body,{diagnostics:true});
    const run = (app,x,n)=>{
      try { return app.invoke('Run',x,n); }
      catch (error) {
        assert.match(error.message,/zero|overflow/i);
        return error.message;
      }
    };
    try {
      for (const x of [-2147483648,0,2147483647]) for (const n of [-1,0,1,32,2147483647])
        assert.equal(run(fast,x,n),run(general,x,n),[op,x,n].join(' '));
    } finally { fast.dispose(); general.dispose(); }
  }
});

test('integer loops preserve step boundaries and checked arithmetic with and without diagnostics',()=>{
  const body = `int Run(int n) {
    int total=0;
    for (int i=0;i<n;++i) { total += 3*i+1; total ^= i; }
    for (int j=n;j>0;j--) total -= j;
    return total;
  }`;
  function run(diagnostics,maxSteps) {
    const app = script(body,{diagnostics,maxSteps});
    try { return app.invoke('Run',3); }
    catch (e) { if (/Step limit/.test(e.message)) return 'limit'; throw e; }
    finally { app.dispose(); }
  }
  let first = 0;
  for (let steps=20;steps<150;steps++) {
    const result = run(false,steps);
    assert.equal(result,run(true,steps),'budget '+steps);
    if (result!=='limit') { first=steps; break; }
  }
  assert.ok(first>20);
  for (const diagnostics of [false,true]) {
    const instance=script(`
      int Checked() {
        int x=int.MaxValue;
        try { checked { for (int i=0;i<2;i++) x+=1; } }
        catch (System.OverflowException) { return x; }
        return 0;
      }
      int Wrap(int start) {
        int x=start;
        for (int i=1;i<=2;++i) x*=3;
        return x;
      }`,{diagnostics});
    assert.equal(instance.invoke('Checked'),2147483647);
    for (const seed of [0,1,-1,2147483647]) assert.equal(instance.invoke('Wrap',seed),Math.imul(seed,9));
    instance.dispose();
  }
});

test('catch filters use the declaring namespace aliases through await, finally and rethrow',async()=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Threading.Tasks;
    using Recovery = System.FormatException;
    public class Sample {
      public async Task<string> Run() {
        string trace = "";
        try { await Worker.Inner.Fail(); }
        catch (Recovery) { trace += "wrong"; }
        catch (Exception e) when (e is InvalidOperationException where && where.Message=="x") {trace += "outer"; }
        finally { await Task.Yield(); trace += "!"; }
        return Worker.Inner.Trace + trace;
      }
    }
    namespace Worker {
      using Recovery = System.InvalidOperationException;
      public static class Inner {
        public static string Trace = "";
        public static async Task Fail() {
          try {
            try { await Task.Yield(); throw new InvalidOperationException("x"); }
            catch (Recovery when) when (when.Message == "x") {
              await Task.Yield(); Trace += "caught/"; throw;
            }
            finally { await Task.Yield(); Trace += "finally/"; }
          }
          catch (Exception e) when (e is Recovery { Message: "x" } where) {
            await Task.Yield(); Trace += where.Message + "/"; throw;
          }
        }
      }
    }
  `,'Sample');
  assert.equal(await instance.invoke('Run'),'caught/finally/x/outer!');
});

test('an exception type alias binds a declaration pattern in a synchronous filter',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    using Recovery = System.InvalidOperationException;
    class Sample {
      public string Run() {
        try { throw new InvalidOperationException("reason"); }
        catch (Exception e) when (e is Recovery where && where.Message.Length > 0) {
          return where.Message;
        }
        catch (Exception) { return "other"; }
      }
    }
  `);
  assert.equal(instance.invoke('Run'),'reason');
});

test('extension lookup selects the nearest applicable declarations before considering imported overloads',()=>{
  const source = `
    using GlobalExtensions;
    namespace GlobalExtensions {
        public static class Global {
            public static string Choose(this string s,int i) => "outer";
            public static string Fallback(this string s,int i) => "fallback";
            public static string Source(this string s) => "outer";
            extension(string text) { public int Rating => 5; }
        }
    }
    namespace Project.Imported {
        public static class ImportedMethods {
            public static string Choose(this string s,int i) => "imported";
            public static string Source(this string s) => "near";
            extension(string text) { public int Rating => 7; }
        }
    }
    namespace Project {
        public static class Parent {
            public static string Source(this string s) => "parent";
        }
        namespace Feature {
            using Project.Imported;
            public static class Local {
                public static string Choose(this string s,double d) => "local";
                public static string Fallback(this string s,string i) => "wrong";
            }
            public class App {
                public string Run() => "a".Choose(1)+":"+"a".Source()+":"+"a".Fallback(1)+":"+"a".Rating;
            }
        }
    }`;
  assert.equal(new CSharpInterpreter().create(source,'App').invoke('Run'),'local:near:fallback:7');
});

test('relative static imports govern deconstruction and conditional extension erasure at the call site',()=>{
  const source = `
    using System.Diagnostics;
    using Distant;
    namespace Distant {
        public static class Old {
            public static void DebugLog(this string s,int n) {}
            public static void Deconstruct(this string s,out int first,out int last) { first=last=1; }
        }
    }
    namespace Project.Tools {
        public static class Helpers {
            [Conditional("TRACE_LOCAL")]
            public static void DebugLog(this string s,int n) {}
            public static void Deconstruct(this string s,out int first,out int last) {first=3;last=5;}
        }
    }
    namespace Project.Feature {
        using static Tools.Helpers;
        public class App {
            public int Run(){
                int i=0;
                "abc".DebugLog(++i);
                var (first,last)="abc";
                return i*100+first*10+last;
            }
        }
    }`;
  assert.equal(new CSharpInterpreter().create(source,'App').invoke('Run'),35);
  assert.equal(new CSharpInterpreter({symbols:['TRACE_LOCAL']}).create(source,'App').invoke('Run'),135);
});

test('extension operators and static properties prefer the declaring namespace to imports',()=>{
  const source = `
    using Distant;
    public class Item { public int N; }
    namespace Distant {
        public static class Other {
            extension(Item) {
                public static int operator +(Item a, int b) => 1;
                public static int Code => 2;
            }
        }
    }
    namespace Project.Feature {
        public static class Here {
            extension(Item) {
                public static int operator +(Item a,int b) => 3;
                public static int Code => 4;
            }
        }
        public class App {
            public int Run() => (new Item()+1)*10 + Item.Code;
        }
    }`;
  assert.equal(new CSharpInterpreter().create(source,'App').invoke('Run'),34);
});

test('two extension namespaces imported at the same scope compete regardless of path length',()=>{
  const app = new CSharpInterpreter().create(`
    using A;
    using A.B.C;
    namespace A { public static class One { public static int Pick(this string s) => 1; } }
    namespace A.B.C { public static class Two { public static int Pick(this string s) => 2; } }
    class App { int Run() => "a".Pick(); }
  `,'App');
  assert.throws(()=>app.invoke('Run'),/Ambiguous method invocation: Pick/);
});

test('MemberInit visits constructor first and rewrites only changed assignment bindings',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    public class Point {
        public int X { get; set; }
        public int Y;
    }
    class Trace : ExpressionVisitor {
        public string Log = "";
        protected override Expression VisitMemberInit(MemberInitExpression node) {
            Log += "I";
            return base.VisitMemberInit(node);
        }
        protected override Expression VisitNew(NewExpression node) {
            Log += "N";
            return base.VisitNew(node);
        }
        protected override MemberBinding VisitMemberBinding(MemberBinding node) {
            Log += "B";
            return base.VisitMemberBinding(node);
        }
        protected override MemberAssignment VisitMemberAssignment(MemberAssignment node) {
            Log += node.Member.Name;
            return base.VisitMemberAssignment(node);
        }
        protected override Expression VisitConstant(ConstantExpression node) {
            Log += "C";
            return (int)node.Value == 2 ? Expression.Constant(9) : base.VisitConstant(node);
        }
    }
    class App {
        public string Run() {
            var p = Expression.Parameter(typeof(Point), "p");
            var x = Expression.Bind(Expression.Property(p,"X").Member,Expression.Constant(2));
            var y = Expression.Bind(Expression.Field(p,"Y").Member,Expression.Constant(3));
            var init = Expression.MemberInit(Expression.New(typeof(Point)),x,y);
            var trace = new Trace();
            var result = (MemberInitExpression)trace.Visit(init);
            if (!object.ReferenceEquals(result.NewExpression,init.NewExpression)) return "new";
            if (!object.ReferenceEquals(result.Bindings[1],y)) return "y";
            if (!object.ReferenceEquals(init,init.Update(init.NewExpression,new MemberBinding[]{x,y}))) return "init";
            var value = (ConstantExpression)((MemberAssignment)result.Bindings[0]).Expression;
            return trace.Log + ":" + (int)value.Value;
        }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'INBXCBYC:9');
});

test('a rewritten MemberInit constructor retains its overload and unchanged bindings',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    public class Cell {
      public int Seed;
      public int X;
      public Cell(int seed) { Seed = seed; }
      public Cell(long seed) { Seed = 100; }
    }
    class Rewrite : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) =>
        (int)node.Value == 4 ? Expression.Constant(8) : node;
    }
    class App {
      public int Run() {
        var ctor = typeof(Cell).GetConstructor(new[] { typeof(int) });
        var create = Expression.New(ctor,Expression.Constant(4));
        var member = Expression.Field(Expression.Parameter(typeof(Cell)),"X").Member;
        var set = Expression.Bind(member,Expression.Constant(2));
        var init = Expression.MemberInit(create,set);
        var changed = (MemberInitExpression)new Rewrite().Visit(init);
        if (!object.ReferenceEquals(changed.Bindings[0],set)) return -1;
        if (!object.ReferenceEquals(changed.NewExpression.Constructor,ctor)) return -2;
        var result = Expression.Lambda<Func<Cell>>(changed).Compile()();
        return result.Seed*10 + result.X;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),82);
});

test('MemberInit requires a NewExpression and refuses untrusted member bindings without reading them',async t=>{
  const forged = new Proxy({}, {get(){ assert.fail('Read an untrusted binding'); }});
  const instance = await new CSharpInterpreter({globals:{Forged:forged}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    public class Cell { public int Value; }
    class InvalidNew : ExpressionVisitor {
      protected override Expression VisitNew(NewExpression node) => Expression.Constant(null,typeof(Cell));
    }
    class App {
      public bool ReplaceNew() {
        var init = Expression.MemberInit(Expression.New(typeof(Cell)));
        try { new InvalidNew().Visit(init); }
        catch (InvalidOperationException) { return true; }
        return false;
      }
      public void BadBinding() {
        var init = Expression.MemberInit(Expression.New(typeof(Cell)));
        init.Update(init.NewExpression,new MemberBinding[]{Forged});
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('ReplaceNew'),true);
  assert.throws(()=>instance.invoke('BadBinding'),/Expected a member binding from this session/);
});

test('expression visitors distinguish rebound array indexers from calls to the original Get method',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Rewrite : ExpressionVisitor {
      protected override Expression VisitParameter(ParameterExpression node) =>
        Expression.Parameter(typeof(long[]),"q");
      protected override Expression VisitConstant(ConstantExpression node) => Expression.Constant(5);
    }
    class App {
      int Run() {
        var p = Expression.Parameter(typeof(int[]),"p");
        var one = Expression.Constant(1);
        var get = Expression.ArrayIndex(p,new Expression[]{one});
        var visitor = new Rewrite();
        int checks = 0;
        if (visitor.Visit(Expression.ArrayAccess(p,one)).Type == typeof(long)) checks++;
        if (visitor.Visit(Expression.ArrayIndex(p,one)).Type == typeof(long)) checks++;
        try { visitor.Visit(get); } catch (ArgumentException) { checks++; }
        var same = get.Update(p,new Expression[]{Expression.Constant(2)});
        if (object.ReferenceEquals(get.Method,same.Method)) checks++;
        var f = Expression.Lambda<Func<int[],int>>(same,p).Compile();
        if (f(new[]{1,2,3}) == 3) checks++;
        var objects = Expression.Parameter(typeof(object[]),"objects");
        var strings = Expression.Parameter(typeof(string[]),"strings");
        var read = Expression.ArrayIndex(objects,new Expression[]{one});
        var covariant = read.Update(strings,new Expression[]{one});
        if (covariant.Type == typeof(object) && object.ReferenceEquals(read.Method,covariant.Method)) checks++;
        return checks;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),6);
});

test('visitor rewrites retain TypeBinary operands and distinguish array lengths from initializers',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Widen : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) => Expression.Constant(2L);
    }
    class Nulls : ExpressionVisitor {
      protected override Expression VisitConstant(ConstantExpression node) => null;
    }
    class App {
      int Run() {
        var one = Expression.Constant(1);
        var widen = new Widen();
        int checks = 0;
        var test = (TypeBinaryExpression)widen.Visit(Expression.TypeIs(one,typeof(int)));
        if (test.TypeOperand == typeof(int) && test.Expression.Type == typeof(long)) checks++;
        var bounds = (NewArrayExpression)widen.Visit(Expression.NewArrayBounds(typeof(int),one));
        if (bounds.Expressions[0].Type == typeof(long)) checks++;
        try { widen.Visit(Expression.NewArrayInit(typeof(int),one)); }
        catch (InvalidOperationException) { checks++; }
        var nulls = new Nulls();
        try { nulls.Visit(test); } catch (ArgumentNullException) { checks++; }
        try { nulls.Visit(bounds); } catch (ArgumentNullException) { checks++; }
        return checks;
      }
    }`,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),5);
});

test('string-backed ReadOnlySpan<char> supports ranges, Slice, ToArray and chained AsSpan calls',()=>{
  const instance = script(`
    string Slice() { ReadOnlySpan<char> x="world"; return x.Slice(1,3).ToString(); }
    int Count() { ReadOnlySpan<char> x="world"; return x.ToArray().Length; }
    string Unicode() { ReadOnlySpan<char> x="a🌟b"; return x[1..^1].ToString(); }
    string Infer() => "world".AsSpan().Slice(1,3).ToString();
    string Static() => System.MemoryExtensions.AsSpan("world").Slice(1,3).ToString();
    bool Empty() { ReadOnlySpan<char> x="abc"; return x.Slice(3).IsEmpty; }
    bool Bounds() {
      ReadOnlySpan<char> x="abc";
      try { x.Slice(2,2); }
      catch(System.ArgumentOutOfRangeException) { return true; }
      return false;
    }
    string Legacy() { ReadOnlySpan<char> x="world"; return x.StartsWith("wor") ? "  ok  ".Trim() : ""; }
  `);
  assert.equal(instance.invoke('Slice'),'orl');
  assert.equal(instance.invoke('Count'),5);
  assert.equal(instance.invoke('Unicode'),'🌟');
  assert.equal(instance.invoke('Infer'),'orl');
  assert.equal(instance.invoke('Static'),'orl');
  assert.equal(instance.invoke('Empty'),true);
  assert.equal(instance.invoke('Bounds'),true);
  assert.equal(instance.invoke('Legacy'),'ok');
});

test('character span ToString reads the current slice contents and ToArray detaches the copy',()=>{
  const instance = script(`
    string Run() {
      Span<char> text = stackalloc char[]{'w','o','r','l','d'};
      ReadOnlySpan<char> view = text.Slice(1,3);
      char[] snapshot = view.ToArray();
      text[1] = 'O';
      return view.ToString()+":"+text.ToString()+":"+snapshot[0];
    }
  `);
  assert.equal(instance.invoke('Run'),'Orl:wOrld:o');
});

test('target-typed arguments follow reduced extensions, local functions and delegate signatures', t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Cell { public int Value=6; }
    class Bag<T> { }
    delegate int Report(Cell data, int number, int[] items);
    static class Tools {
      public static int Run(this Cell c, Cell value, int number, int[] items)
        => c.Value+value.Value+number+items[0];
      public static int Run(this string c, string value, string number, string[] items)
        => -1;
      public static T Put<T>(this Bag<T> bag, T item) => item;
      public static T Mixed<T,U>(this Bag<T> bag, T item, U extra) => item;
      public static T Read<T>(this Cell c, T item) => item;
      extension<T>(Bag<T> bag) {
        public T Accept(T item) => item;
      }
    }
    class Sample {
      int calls;
      Cell Next() { calls++; return new Cell(); }
      int Add(Cell data,int number,int[] items) => data.Value+number+items[1];
      public int Extension() => Next().Run(items:[4],number:default,value:new())+100*calls;
      public int Generic() {
        var bag = new Bag<Cell>();
        return bag.Put(new()).Value + new Cell().Read<Cell>(new()).Value + bag.Accept(new()).Value;
      }
      public int Local() {
        int Count(Cell data,int number,int[] items) => data.Value+number+items[0];
        T Pick<T>(T item) => item;
        return Count(new(),default,[2,3]) + Pick<Cell>(new()).Value;
      }
      public int Named() {
        Report d = (item,n,array) => item.Value+n+array[1];
        return d(items:[1,5], data:new(), number:default);
      }
      public int Builtin() {
        Func<Cell,int,int[],int> d=(data,n,a)=>data.Value+n+a[0];
        return d.Invoke(new(),default,[3]);
      }
      public int Natural() {
        var apply=(Cell data,int number,int[] values)=>data.Value+number+values[1];
        return apply(new(),default,[3,4]);
      }
      public int Group() {
        Report d=Add;
        return d(new(),default,[1,7]);
      }
      int Different(Cell c,int n,int[] xs) => c.Value+n+xs[0];
      public int GroupNamed() {
        Report d=Different;
        return d(number:default,data:new(),items:[2]);
      }
      public int MixedMethod() => new Bag<Cell>().Mixed(new(),42).Value;
    }`,'Sample');
  t.after(()=>instance.dispose());
  for (const [method,expected] of [
    ['Extension',116],['Generic',18],['Local',14],['Named',11],
    ['Builtin',9],['Natural',10],['Group',13],['GroupNamed',8],['MixedMethod',6]
  ]) assert.equal(instance.invoke(method),expected,method);
});

test('expression Update compares child identities and validates changes through the node factories',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      public int[] InvokeAndLambda() {
        var p=Expression.Parameter(typeof(int),"p");
        var one=Expression.Constant(1);
        var tree=Expression.Lambda<Func<int,int>>(p,"id",true,new[]{p});
        var same=tree.Update(p,new[]{p});
        var changed=tree.Update(Expression.Add(p,one),new[]{p});
        var call=Expression.Invoke(changed,one);
        var again=call.Update(changed,new[]{one});
        var args=new Expression[]{Expression.Constant(4)};
        var other=call.Update(changed,args);
        args[0]=one;
        return new[]{object.ReferenceEquals(tree,same)?1:0,object.ReferenceEquals(call,again)?1:0,
          changed.Name=="id" && changed.TailCall?1:0,tree.Compile()(4),
          Expression.Lambda<Func<int>>(other).Compile()()};
      }
      public int[] MemberAndArray() {
        var text=Expression.Constant("xy");
        var len=Expression.Property(text,"Length");
        var moved=len.Update(Expression.Constant("abcd"));
        var numbers=Expression.NewArrayInit(typeof(int),Expression.Constant(3),Expression.Constant(7));
        var index=Expression.ArrayAccess(numbers,Expression.Constant(0));
        var changed=index.Update(numbers,new[]{Expression.Constant(1)});
        return new[]{object.ReferenceEquals(moved.Member,len.Member)?1:0,
          Expression.Lambda<Func<int>>(moved).Compile()(),
          Expression.Lambda<Func<int>>(changed).Compile()()};
      }
      public int[] Block() {
        var p=Expression.Variable(typeof(int),"x");
        var assignment=Expression.Assign(p,Expression.Constant(1));
        var block=Expression.Block(new[]{p},assignment,p);
        var same=block.Update(new[]{p},new Expression[]{assignment,p});
        var updated=assignment.Update(p,null,Expression.Constant(9));
        var changed=block.Update(block.Variables,new Expression[]{updated,p});
        return new[]{object.ReferenceEquals(block,same)?1:0,Expression.Lambda<Func<int>>(changed).Compile()()};
      }
      public int[] Invalid() {
        var p=Expression.Parameter(typeof(int),"x");
        var pair=Expression.Add(p,p);
        var tree=Expression.Lambda<Func<int,int>>(pair,p);
        int checks=0;
        try { pair.Update(p,null,Expression.Constant(false)); } catch (InvalidOperationException) { checks++; }
        try { tree.Update(pair,new[]{p,p}); } catch (ArgumentException) { checks++; }
        try { tree.Update(Expression.Constant("fail"),tree.Parameters); } catch (ArgumentException) { checks++; }
        return new[]{checks};
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('InvokeAndLambda'),[1,1,1,4,5]);
  assert.deepEqual(instance.invoke('MemberAndArray'),[1,4,7]);
  assert.deepEqual(instance.invoke('Block'),[1,9]);
  assert.deepEqual(instance.invoke('Invalid'),[3]);
});

test('expression Update rejects foreign nodes and array accessors before reading them',async t=>{
  let reads=0;
  const value = {get Type(){ reads++; return null; }};
  const args = [];
  Object.defineProperty(args,0,{get(){ reads++; return null; }});
  const instance = await new CSharpInterpreter({globals:{Foreign:value,Args:args}}).createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int Run() {
        var member=Expression.Property(Expression.Constant("text"),"Length");
        var array=Expression.NewArrayInit(typeof(int),Expression.Constant(3));
        int checks=0;
        try { member.Update(Foreign); } catch (ArgumentException) { checks++; }
        try { array.Update(Args); } catch (ArgumentException) { checks++; }
        return checks;
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),2);
  assert.equal(reads,0);
});

test('lambda and invocation factories snapshot arguments and bind parameters by identity',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int[] Run() {
        var x = Expression.Parameter(typeof(int),"n");
        var other = Expression.Parameter(typeof(int),"n");
        var parameters = new[]{x};
        var tree = Expression.Lambda<Func<int,int>>(x,"identity",true,parameters);
        parameters[0] = other;
        var arguments = new Expression[]{Expression.Constant(13)};
        var call = Expression.Invoke(tree,arguments);
        arguments[0] = Expression.Constant(100);
        var inferred = Expression.Lambda(x,x);
        var empty = Expression.Lambda(Expression.Empty());
        var action = Expression.Lambda(Expression.Empty(),x);
        var explicitType = Expression.Lambda(typeof(Func<int,int>),x,x);
        return new[]{
          tree.Name=="identity" && tree.TailCall ? 1 : 0,
          object.ReferenceEquals(tree.Parameters[0],x) ? 1 : 0,
          inferred.Type==typeof(Func<int,int>) ? 1 : 0,
          empty.Type==typeof(Action) && action.Type==typeof(Action<int>) ? 1 : 0,
          explicitType.ReturnType==typeof(int) ? 1 : 0,
          Expression.Lambda<Func<int>>(call).Compile()()
        };
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Run'),[1,1,1,1,1,13]);
});

test('expression factories reject duplicate identities, bad arity and implicit numeric conversions',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    class Sample {
      int Run() {
        var p = Expression.Parameter(typeof(int),"x");
        var f = Expression.Lambda<Func<int,int>>(p,p);
        int checks=0;
        try { Expression.Lambda(p,p,p); } catch (ArgumentException) { checks++; }
        try { Expression.Lambda<Func<int>>(p,p); } catch (ArgumentException) { checks++; }
        try { Expression.Lambda<Func<long,int>>(p,p); } catch (ArgumentException) { checks++; }
        try { Expression.Lambda<Func<int,long>>(p,p); } catch (ArgumentException) { checks++; }
        try { Expression.Invoke(p); } catch (ArgumentException) { checks++; }
        try { Expression.Invoke(f); } catch (InvalidOperationException) { checks++; }
        try { Expression.Invoke(f,Expression.Constant("text")); } catch (ArgumentException) { checks++; }
        return checks;
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),7);
});

test('compiled expression trees use captured cells and never execute the body during construction',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    using Tree = System.Linq.Expressions.Expression<System.Func<int,int>>;
    class Sample {
      int calls;
      int Add(int n) { calls++; return n+1; }
      public int[] Capture() {
        int delta=4;
        Expression<Func<int,int>> expression = x => Add(x + delta);
        int before = calls;
        var first = expression.Compile();
        int compiled = calls;
        delta=8;
        var second = expression.Compile();
        int a = first(2);
        delta=12;
        int b = second.Invoke(3);
        return new[]{before,compiled,a,b,calls};
      }
      public int[] Qualified() {
        System.Linq.Expressions.Expression<System.Func<int,int,int>> sum=(x,y)=>x+y;
        Tree doubleIt = x=>x*2;
        return new[]{sum.Compile()(2,3),doubleIt.Compile().Invoke(7)};
      }
      public int[] Independent() {
        int delta=1;
        Func<int,int> ordinary=x=>x+delta;
        Expression<Func<int,int>> tree=x=>x*delta;
        var fn=tree.Compile();
        delta=4;
        return new[]{ordinary(2),fn(2)};
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Capture'),[0,0,11,16,2]);
  assert.deepEqual(instance.invoke('Qualified'),[5,14]);
  assert.deepEqual(instance.invoke('Independent'),[6,8]);
});

test('a script delegate named Expression shadows the imported expression tree type',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq.Expressions;
    delegate int Expression<T>(T value);
    class Sample {
      int Run() {
        Expression<int> twice = n => n * 2;
        global::System.Linq.Expressions.Expression<Func<int,int>> three = n => n * 3;
        return twice(6)+three.Compile()(10);
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),42);
});

test('declared delegate defaults and params apply to method groups, Invoke and typed lambdas',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    delegate int Digits(int x=7,int y=9);
    delegate int Combine(int start=4, params long[] values);
    delegate int Count(params List<int> values);
    delegate int Mutate(ref int value,int increment=5);
    class Sample {
      int Actual(int a=2,int b=5) => a*10+b;
      int Use(Combine f) => f()+f(6,1L,2L);
      int Size(List<int> items) => items.Count;
      int Add(ref int n,int step) => n+=step;
      public int[] Defaults() {
        Digits d=Actual;
        return new[]{d(),d.Invoke(),d(1),d.Invoke(y:4),Actual()};
      }
      public int[] Typed() {
        Combine a=(int x,long[] xs)=>x+xs.Length;
        Combine b=(int x,params long[] xs)=>x+xs.Length;
        return new[]{a(),a(4,5L),a.Invoke(1,2L,3L),b(),b.Invoke(values:[4L,5L]),
          b(values:9L),Use((x,xs)=>x+xs.Length)};
      }
      public int[] Lists() {
        Count a=Size;
        var list=new List<int>{1,2,3};
        return new[]{a(),a(5),a.Invoke(1,2),a(list),a(values:7)};
      }
      public int[] Multi() {
        int total=0;
        Digits first=(x,y)=>total+=x+y;
        first+=Actual;
        return new[]{first(),total,first.Invoke(y:2),total};
      }
      public int[] Ref() { Mutate f=Add; int x=1;return new[]{f(ref x),f.Invoke(ref x,3),x}; }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.deepEqual(instance.invoke('Defaults'),[79,79,19,74,25]);
  assert.deepEqual(instance.invoke('Typed'),[4,5,3,4,6,5,12]);
  assert.deepEqual(instance.invoke('Lists'),[0,1,2,3,1]);
  assert.deepEqual(instance.invoke('Multi'),[79,16,72,25]);
  assert.deepEqual(instance.invoke('Ref'),[6,9,9]);
});

test('named delegate calls preserve declaration scope, defaults, writable arguments and boxes',t=>{
  const instance = new CSharpInterpreter().create(`
    namespace Data {
      public class Item { public int Value=6; }
      public delegate int Use(Item data);
    }
    class Item { public int Value=99; }
    delegate int Count(int x,int y=4);
    delegate int Change(ref int x,int y);
    delegate int Box(object x,int y);
    class Sample {
      int Read(Data.Item x) => x.Value;
      int Add(ref int p,int q) { p+=q; return p; }
      int Check(object item,int n) => item is long ? n : -1;
      public int Group() { Data.Use d=Read; return d(data:new()); }
      public int Lambda() { Data.Use d=x=>x.Value; return d(data:new()); }
      public int Default() { int F(int p,int q)=>p+q; Count d=F; return d(x:2); }
      public int ByRef() { Change d=Add; int i=2; return d(y:4,x:ref i)*10+i; }
      public int Boxed() { Box d=Check; return d(y:7,x:4L); }
    }`,'Sample');
  t.after(()=>instance.dispose());
  for (const [method,expected] of [
    ['Group',6],['Lambda',6],['Default',6],['ByRef',66],['Boxed',7]
  ]) assert.equal(instance.invoke(method),expected,method);
});

test('ref locals and ref returns include the entire unparenthesized conditional', () => {
  const instance = script(`
    int[] cells = { 2, 4 };
    ref int Pick(bool first) { return ref first ? ref cells[0] : ref cells[1]; }
    int Run(bool first) {
      ref int Local() => ref first ? ref cells[0] : ref cells[1];
      ref int chosen = ref first ? ref cells[0] : ref cells[1];
      ref readonly int other = ref first ? ref cells[1] : ref cells[0];
      chosen++;
      Pick(first)++;
      Local()++;
      return chosen * 10 + other;
    }`);
  assert.equal(instance.invoke('Run',true),54);
  assert.equal(instance.invoke('Run',false),75);
});

test('chained ref assignments yield a location and evaluate each index only once', () => {
  const instance = script(`
    int Run() {
      int[] cells = { 2, 4, 6 };
      int index = 1;
      ref int first = ref cells[0];
      ref int second = ref first = ref cells[index++];
      first = ref cells[2];
      second++;
      return cells[0] * 1000 + cells[1] * 100 + cells[2] * 10 + index;
    }`);
  assert.equal(instance.invoke('Run'),2562);
});

test('deconstruction captures each ref assignment destination before later rebindings', () => {
  const instance = script(`
    int Run() {
      int a = 1, b = 2, c = 3;
      ref int alias = ref a;
      ((alias = ref b), int n, (alias = ref c)) = (4, 5, 6);
      alias++;
      return a * 1000 + b * 100 + c * 10 + n;
    }`);
  assert.equal(instance.invoke('Run'),1475);
});

test('using accepts overloaded multiplication and a query returning a disposable resource', () => {
  const released = [];
  const instance = new CSharpInterpreter({globals:{Log:n=>released.push(n)}}).create(`
    using System;
    class Sample {
      void Run() {
        var maker = new Maker();
        int n = 2;
        using (maker * n) Log(0);
        using (maker * n + 4) {}
        using (from x in maker select x + 1) {}
      }
    }
    class Maker {
      public static Lease operator *(Maker x, int n) => new Lease(n);
      public Lease Select(Func<int,int> selector) => new Lease(selector(6));
    }
    class Lease : IDisposable {
      int id;
      public Lease(int x) { id = x; }
      public static Lease operator +(Lease x, int n) => new Lease(x.id + n);
      public void Dispose() => Log(id);
    }`, 'Sample');
  instance.invoke('Run');
  assert.deepEqual(released,[0,2,6,7]);
});

test('qualified calls and indexed assignments stay distinct from qualified types and array ranks', () => {
  const unit = new CSharpInterpreter().parse(`
    class Sample {
      void Run() {
        System.Int32[,] values = new int[2,2];
        values[0,1] += 2;
        System.Console.WriteLine(values[0,1]);
        System.Collections.Generic.List<int>? items = null;
        items?.Add(1);
        System.Array.Empty<int>();
        var (x, y) = (1, 2);
        extern (int, int) Pair();
      }
    }`);
  const [array, write, call, list, add, generic, pair, local] = unit.classes[0].methods[0].body.items;
  assert.equal(array.type,'System.Int32[,]');
  assert.equal(write.expr.left.kind,'index');
  assert.equal(call.expr.callee.name,'WriteLine');
  assert.equal(list.type,'System.Collections.Generic.List<int>?');
  assert.equal(add.expr.callee.name,'Add');
  assert.equal(generic.expr.callee.name,'Empty');
  assert.deepEqual(pair.names.map(item => item.name),['x','y']);
  assert.deepEqual(local.modifiers,['extern']);
});

test('collection expression statements and adjacent attributed local functions are distinct', () => {
  const unit = new CSharpInterpreter().parse(`
    class Sample {
      void Run(int x, int[] items) {
        [x + 1, ..items].Apply();
        [1,2][0]++;
        [x switch { _ => 1 }].Apply();
        [A(new int[] {1,2})][B] static (int, int) Pair() => (1,2);
      }
    }`);
  const [spread, index, mapped, pair] = unit.classes[0].methods[0].body.items;
  assert.equal(spread.expr.callee.target.items[1].op,'..');
  assert.equal(index.expr.arg.target.kind,'array');
  assert.equal(mapped.expr.callee.target.items[0].kind,'switch');
  assert.equal(pair.kind,'function');
  assert.deepEqual(pair.attributes.map(a=>a.name),['A','B']);
});

test('using keeps pointer declarations distinct from multiplication and dereference expressions', () => {
  const unit = new CSharpInterpreter().parse(`
    class Sample {
      unsafe void Run() {
        using (int* ptr = source) {}
        using (enabled ? *ptr : other) {}
        using (from int x in items select x + 1) {}
      }
    }`);
  const [declaration, conditional, query] = unit.classes[0].methods[0].body.items;
  assert.equal(declaration.resource.type,'int*');
  assert.equal(conditional.resource.expr.yes.op,'*');
  assert.equal(query.resource.expr.callee.name,'Select');
  assert.equal(query.resource.expr.callee.target.callee.name,'Cast');
});

test('switch guards distinguish a constant named var from a designation named @when', () => {
  const instance = script(`
    int Guard(int x, bool enabled) {
      const int var = 2;
      switch (x) {
        case var when enabled: return 9;
        case var @when when @when < 0: return -1;
        default: return 0;
      }
    }`);
  assert.equal(instance.invoke('Guard',2,true),9);
  assert.equal(instance.invoke('Guard',2,false),0);
  assert.equal(instance.invoke('Guard',3,true),0);
  assert.equal(instance.invoke('Guard',-2,true),-1);
});

test('a ref-returning local function named nameof can target a mixed deconstruction', () => {
  const instance = script(`
    int Run() {
      int[] values = {1, 2};
      ref int nameof(int n) => ref values[n];
      int i = 0, j = 1;
      (int a, nameof(i)) = (2, 3);
      (nameof(j), int b) = (4, 5);
      return a * 1000 + values[0] * 100 + values[1] * 10 + b;
    }`);
  assert.equal(instance.invoke('Run'),2345);
});

test('nested deconstruction keeps grouped and null-suppressed ref calls writable', () => {
  const instance = new CSharpInterpreter().create(`
    using A = System;
    class Sample {
      int Run() {
        int[] cells = { 0, 0 };
        int i = 0, j = 1;
        ref int nameof(int n) => ref cells[n];
        ((nameof(i)!), (checked((nameof(j))!), A::Int32 n)) = (1, (2, 3));
        return cells[0] * 100 + cells[1] * 10 + n;
      }
    }`);
  assert.equal(instance.invoke('Run'),123);
});

test('checked and unchecked deconstruction targets evaluate indices before tuple values', () => {
  const instance = new CSharpInterpreter().create(`
    using A = System;
    class Sample {
      int Run() {
        int[] values = { 0 };
        int max = int.MaxValue;
        int writes = 0;
        int Next() => ++writes;
        try {
          (checked(values[(max + 1) & 1]), A::Int32 n) = (Next(), 2);
        } catch (A::OverflowException) { writes += 4; }
        checked {
          (unchecked(values[(max + 1) & 1]), (global::System.Int32, A::Int32) pair) = (Next(), (6, 7));
          return values[0] * 100 + pair.Item1 * 10 + pair.Item2;
        }
      }
    }`);
  assert.equal(instance.invoke('Run'),567);
});

test('using disposes the converted resource and honors explicit IDisposable implementations', () => {
  const log = [];
  const instance = new CSharpInterpreter({globals:{Log:value=>log.push(value)}}).create(`
    using System;
    class Sample {
      void Run() {
        using Resource first = 3, second = 4;
        using (Resource third = 5) Log(third.Id);
      }
    }
    class Resource : IDisposable {
      public int Id;
      public static implicit operator Resource(int id) => new Resource { Id = id };
      public void Dispose() => Log(-1);
      void IDisposable.Dispose() => Log(Id);
    }`, 'Sample');
  instance.invoke('Run');
  assert.deepEqual(log,[5,5,4,3]);
});

test('using an existing struct disposes a temporary copy', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Sample {
      int Run() {
        var source = new Value { Count = 2 };
        using (source) {}
        return source.Count;
      }
    }
    struct Value : IDisposable {
      public int Count;
      public void Dispose() { Count++; }
    }`, 'Sample');
  assert.equal(instance.invoke('Run'),2);
});

test('exception filters run before using and finally unwind across calls', () => {
  const log = [];
  const instance = script(`
    bool Filter(string name) { Log(name); return true; }
    void Throw() {
      using var resource = new Resource();
      try { throw new Exception("failure"); }
      finally { Log("inner"); }
    }
    void Run() {
      try {
        try { Throw(); }
        catch (Exception e) when (Filter("reject") && false) { Log("bad"); }
        finally { Log("middle"); }
      }
      catch (Exception e) when (Filter("accept") && e.Message is string text) { Log(text); }
      finally { Log("outer"); }
    }`,{globals:{Log:value=>log.push(value)},classes:{Resource:()=>({Dispose(){log.push('dispose');}})}});
  instance.invoke('Run');
  assert.deepEqual(log,['reject','accept','inner','dispose','middle','failure','outer']);
});

test('a later acquisition failure unwinds earlier resources and the outermost disposal wins', () => {
  const log = [];
  const instance = new CSharpInterpreter({globals:{Log:value=>log.push(value)}}).create(`
    using System;
    class Sample {
      Resource Fail() => throw new Exception("acquire");
      void Run() {
        try {
          using (Resource a = new Resource("a"), b = new Resource("b"), c = Fail()) {}
        } catch (Exception e) { Log(e.Message); }
      }
    }
    class Resource : IDisposable {
      string name;
      public Resource(string name) { this.name = name; }
      public void Dispose() { Log(name); throw new Exception("dispose " + name); }
    }`, 'Sample');
  instance.invoke('Run');
  assert.deepEqual(log,['b','a','dispose a']);
});

test('script cleanup cannot turn an evaluator failure into a catchable script exception', () => {
  const instance = script(`
    int Run() {
      try {
        try { Missing(); } finally { throw new Exception("masked"); }
      } catch { return 1; }
      return 0;
    }`);
  assert.throws(()=>instance.invoke('Run'),/Missing/);
});

test('using declaration bindings are read-only and host disposal failures still release outer resources', () => {
  const released = [];
  const instance = script(`
    void Rebind() { using var original = Open("original"); original = null; }
    void Fail() {
      try {
        using var outer = Open("outer");
        using var inner = Open("inner");
      } catch { }
    }`,{globals:{Open:name=>({
    Dispose() {
      released.push(name);
      if (name === 'inner') throw new Error('host disposal failed');
    }
  })}});
  assert.throws(()=>instance.invoke('Rebind'),/Invalid assignment/);
  assert.throws(()=>instance.invoke('Fail'),/host disposal failed/);
  assert.deepEqual(released,['original','inner','outer']);
});

test('using conditionals evaluate and dispose only the selected resource', () => {
  const events = [];
  const resource = name => ({ Dispose() { events.push(name); } });
  const instance = script(`
    void Run(bool pickLeft) {
      using (pickLeft ? left : right) Log("body");
      using (options.Enabled ? Open("selected") : Open("other")) {}
      using (pickLeft ? selected = left : right) {}
    }
    IDisposable selected;`, {globals: {
    left: resource('left'), right: resource('right'), options: { Enabled: true },
    Log: event => events.push(event),
    Open: name => { events.push("open"); return resource(name); }
  }});
  instance.invoke('Run',true);
  instance.invoke('Run',false);
  assert.deepEqual(events, [
    'body','left','open','selected','left',
    'body','right','open','selected','right'
  ]);
});

test('await using distinguishes a nullable declaration from a conditional expression', () => {
  const unit = new CSharpInterpreter().parse(`
    class Sample {
      async Task Run(bool active) {
        await using (active ? await OpenAsync() : fallback) {}
        await using (active ? providers[0] : fallback) {}
        await using (active ? Resource<int>.Create() : fallback) {}
        await using (Resource? selected = active ? left : right) {}
      }
    }`);
  const [call, index, generic, declaration] = unit.classes[0].methods[0].body.items;
  assert.equal(call.awaited,true);
  assert.equal(call.resource.expr.yes.op,'await');
  assert.equal(index.resource.expr.yes.kind,'index');
  assert.equal(generic.resource.expr.yes.callee.target.typeArgs[0],'int');
  assert.equal(declaration.resource.type,'Resource?');
  assert.equal(declaration.resource.name,'selected');
  assert.equal(declaration.resource.init.kind,'conditional');
});

test('contextual return types of generic local functions remain distinct from modifiers', () => {
  const unit = new CSharpInterpreter().parse(`
    class Sample {
      void Run() {
        static async Build<T>() => default;
        [Marker] static scoped Read<[Marker] T>() => default;
        safe Select<T,U>() where T : class => default;
        async Task<T> Load<T>() => await Get<T>();
      }
    }`);
  const [build, read, select, load] = unit.classes[0].methods[0].body.items;
  assert.deepEqual([build.result,read.result,select.result],['async','scoped','safe']);
  assert.deepEqual(build.modifiers,['static']);
  assert.deepEqual(read.generic,['T']);
  assert.deepEqual(select.generic,['T','U']);
  assert.equal(load.result,'Task<T>');
  assert.equal(load.body.async,true);
});

test('foreach and local copies retain the boxed types of equal scalar values', () => {
  const instance = script(`
    string Names() {
      object[] items = { 1, 1U, 1L, 'r', "r", null, 2f, 2d };
      string result = "";
      foreach (var item in items) {
        var copy = item;
        if (copy != null) result += copy.GetType().Name + "/";
      }
      return result;
    }
    string Kinds() {
      object[] items = [1, 1U, 1L, 'r', "r", null, 2f, 2d];
      string result = "";
      foreach (object item in items)
        result += item switch {
          int => "i", long => "l", uint => "u", char => "c", string => "s",
          float => "f", double => "d", null => "n", _ => "?"
        };
      return result;
    }`);
  assert.equal(instance.invoke('Names'), 'Int32/UInt32/Int64/Char/String/Single/Double/');
  assert.equal(instance.invoke('Kinds'), 'iulcsnfd');
});

test('foreach reads boxed types at the current slot and boxes typed array elements', () => {
  const instance = script(`
    string Update() {
      object[] items = { 3, 3 };
      string result = "";
      foreach (var item in items) {
        result += item.GetType().Name;
        items[1] = 3UL;
      }
      return result;
    }
    string Typed() {
      long[] numbers = { 1, 2 };
      string result = "";
      foreach (object item in numbers) result += item.GetType().Name;
      foreach (object item in "x") result += item.GetType().Name;
      return result;
    }`);
  assert.equal(instance.invoke('Update'), 'Int32UInt64');
  assert.equal(instance.invoke('Typed'), 'Int64Int64Char');
});

test('foreach uses per-row metadata when traversing a boxed rectangular array', () => {
  const instance = script(`
    string Run() {
      var matrix = new object[,] { { 1, 1U }, { 1L, 1UL } };
      string result = "";
      foreach (var item in matrix) result += item.GetType().Name;
      return result;
    }`);
  assert.equal(instance.invoke('Run'), 'Int32UInt32Int64UInt64');
});

test('foreach uses boxed List<object> enumerator metadata through read-only views', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Sample {
      string Run() {
        var items = new List<object>();
        items.Add(4);
        items.Add(4L);
        string result = "";
        foreach (var item in items) result += item.GetType().Name;
        foreach (object item in items.AsReadOnly()) result += item.GetType().Name;
        return result;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'Int32Int64Int32Int64');
});

test('nested and mixed deconstruction evaluates each source once', () => {
  const instance = script(`
    int calls;
    (int, (int, int)) Next() => (++calls, (2, 3));
    int Run() {
      var (first, (a, b)) = Next();
      (first, var (c, d)) = Next();
      (int last, (int e, _)) = Next();
      return first + a + b + c + d + e + last + calls;
    }
  `);
  assert.equal(instance.invoke('Run'),20);
});

test('imported extension Deconstruct binds declarations, assignments and cached positional patterns', () => {
  const instance = new CSharpInterpreter().create(`
    using Splitters;
    public class Pair { public int Reads; }
    namespace Hidden {
      public static class Other {
        public static void Deconstruct(this Pair p, out int x, out int y) { x = y = -1; }
      }
    }
    namespace Splitters {
      public static class E {
        public static void Deconstruct(this Pair p, out int x, out int y) {
          p.Reads++; x = 3; y = 4;
        }
      }
    }
    class App {
      int Run() {
        var pair = new Pair();
        var (a,b) = pair;
        (b,a) = pair;
        if (pair is (x: 0, y: 1) or (x: 3, y: 4)) return pair.Reads * 100 + a * 10 + b;
        return -1;
      }
      bool BadLabel() => new Pair() is (first: 3, y: 4);
    }`,'App');
  assert.equal(instance.invoke('Run'),343);
  assert.throws(()=>instance.invoke('BadLabel'),/Invalid positional label first/);
});

test('generic extension blocks infer Deconstruct outputs and defer to instance methods of matching arity', () => {
  const instance = new CSharpInterpreter().create(`
    public class Pair<T> {
      public T Value;
      public void Deconstruct(out int a, out int b, out int c) { a = 1; b = 2; c = 3; }
    }
    public static class E {
      extension<T>(Pair<T> p) {
        public void Deconstruct(out T x, out int y) { x = p.Value; y = 7; }
        public void Deconstruct(out int a, out int b, out int c) { a = b = c = -1; }
      }
    }
    class App {
      string Run() {
        var pair = new Pair<long> { Value = 3L };
        var (a,b,c) = pair;
        var (x,y) = pair;
        return x.GetType().Name + ":" + (a+b+c+y) + ":" + (pair is (long, 7));
      }
    }`,'App');
  assert.equal(instance.invoke('Run'),'Int64:13:True');
});

test('mixed deconstruction distinguishes a ref-returning var call from a nested designation', () => {
  const instance = script(`
    int[] cells = new int[2];
    ref int var(int index) => ref cells[index];
    int Run() {
      (var(0), int a) = (2, 3);
      (int b, var(1)) = (4, 5);
      for ((var(0), int i) = (a, 0); i < 2; i++) cells[1]++;
      (var (x, y), int z) = ((a, b), 6);
      return cells[0] * 100 + cells[1] * 10 + x + y + z;
    }
  `);
  assert.equal(instance.invoke('Run'),383);
});

test('scoped deconstruction bindings retain their modifiers in statements and loops', () => {
  const unit = new CSharpInterpreter().parse(`
    using System;
    class Sample {
      public void Deconstruct(out Span<int> values, out int size) { values = default; size = 1; }
      int Run() {
        (scoped Span<int> first, int n) = this;
        foreach ((scoped var item, int count) in new[] { this }) n += count;
        for ((scoped System.Span<int> view, int i) = this; i < 3; i++) n++;
        return n;
      }
    }
  `);
  const [local,each,loop] = unit.classes[0].methods[1].body.items;
  assert.deepEqual(local.names[0],{scoped:true,type:'Span<int>',name:'first'});
  assert.deepEqual(each.names[0],{scoped:true,type:'var',name:'item'});
  assert.deepEqual(loop.init.names[0],{scoped:true,type:'System.Span<int>',name:'view'});
});

test('scoped remains a type name in the last position of a deconstruction', () => {
  const unit = new CSharpInterpreter().parse(`
    class @scoped {}
    class Sample { void Run() { (int n, scoped item) = (1, new @scoped()); } }
  `);
  assert.deepEqual(unit.classes[1].methods[0].body.items[0].names[1],{type:'scoped',name:'item'});
});

test('tuple foreach variables, typed nested designations and inferred bindings', () => {
  const instance = script(`
    int Run() {
      (int, int)[] pairs = { (1, 2), (3, 4) };
      int total = 0;
      foreach ((int x, int y) pair in pairs) total += pair.Item1;
      foreach ((int, int) pair in pairs) total += pair.Item2;
      (int, (int, int))[] points = { (1, (2, 3)), (4, (5, 6)) };
      foreach (var (a, (b, c)) in points) total += a + b + c;
      foreach ((int x, (int y, int z)) in points) total += x + y + z;
      return total;
    }
  `);
  assert.equal(instance.invoke('Run'),52);
});

test('local function modifiers, generic attributes and scoped value declarations', () => {
  const unit = new CSharpInterpreter().parse(`
    using System;
    using System.Threading.Tasks;
    [AttributeUsage(AttributeTargets.GenericParameter)]
    class ExampleAttribute : Attribute {}
    class Sample {
      static int Run(Span<int> values) {
        scoped Span<int> view = values;
        scoped ref int top = ref view[0];
        static T Copy<[Example] T>(T source) where T : struct => source;
        async static Task<int> Read() { await Task.Yield(); return 4; }
        return Copy(top) + Read().Result;
      }
    }
  `);
  const [view,top,copy,read] = unit.classes.find(c=>c.name === 'Sample').methods[0].body.items;
  assert.equal(view.scoped,true);
  assert.equal(top.modifier,'ref');
  assert.equal(top.scoped,true);
  assert.deepEqual(copy.generic,['T']);
  assert.equal(copy.genericParameters[0].attributes[0].name,'Example');
  assert.deepEqual(read.modifiers,['async','static']);
  assert.equal(read.body.async,true);
});

test('local functions retain generic parameter positions and caller attributes', () => {
  const tree = new CSharpInterpreter().parse(`
    class Sample {
      void Run() {
        static string Read<T, [Marker(2)] U, V>(T first, U second, V third,
          [param: CallerArgumentExpression(nameof(second))] string text = "") => text;
      }
    }`);
  const local = tree.classes[0].methods[0].body.items[0];
  assert.deepEqual(local.generic,['T','U','V']);
  assert.deepEqual(local.genericParameters.map(p => [p.name,p.attributes.length,p.variance]),
    [['T',0,null],['U',1,null],['V',0,null]]);
  const marker = local.genericParameters[1].attributes[0];
  assert.equal(marker.name,'Marker');
  assert.equal(marker.args[0].value,2);
  const [attribute] = local.parameters[3].attributes;
  assert.equal(attribute.target,'param');
  assert.equal(attribute.name,'CallerArgumentExpression');
  assert.equal(attribute.args[0].value,'second');
});

test('generic local calls use the enclosing member and the immediate source expression', () => {
  const source = `
    using System.Runtime.CompilerServices;
    public class Sample {
      public string Run() {
        static string Describe<T>(T value,
          [CallerMemberName] string member = "",
          [CallerArgumentExpression(nameof(value))] string text = "",
          [CallerLineNumber] int line = -1)
            => member + "/" + text + "/" + line;
        static string Forward<T>(T item) => Describe(item);
        string Local(int n) => Describe(value: n /* increment */ + 1);
        return Forward(42) + "|" + Local(2) + "|" + Describe(1, "manual", "explicit", 7);
      }
    }
  `.trim();
  for (const diagnostics of [false,true]) {
    const instance = new CSharpInterpreter({diagnostics}).create(source);
    assert.equal(instance.invoke('Run'),'Run/item/9|Run/n /* increment */ + 1/10|manual/explicit/7');
  }
});

test('a ref-returning local named nameof receives the caller of its deconstruction target', () => {
  const instance = new CSharpInterpreter().create(`
    using System.Runtime.CompilerServices;
    public class Sample {
      public string Run() {
        int[] cells = { 0 };
        string seen = "";
        ref int nameof(int index, [CallerMemberName] string site = "", [CallerArgumentExpression("index")] string text = "") {
          seen = site + "/" + text;
          return ref cells[index];
        }
        int i = 0;
        (nameof(i), int n) = (2, 3);
        return seen + "/" + (cells[0] + n);
      }
    }
  `);
  assert.equal(instance.invoke('Run'),'Run/i/5');
});

test('extern and ref-returning local functions and scoped ref readonly foreach', () => {
  const unit = new CSharpInterpreter().parse(`
    using System;
    using System.Runtime.InteropServices;
    class Sample {
      static int Read(Span<int> values) {
        [DllImport("sample")] extern static int GetCount();
        unsafe static int ReadPointer(int* p) => *p;
        static ref readonly int Head(Span<int> data) => ref data[0];
        scoped var tail = values.Slice(1);
        int total = Head(values);
        foreach (scoped ref readonly int item in tail) total += item;
        return total;
      }
    }
  `);
  const [external,pointer,head,tail,,loop] = unit.classes[0].methods[0].body.items;
  assert.equal(external.body,null);
  assert.deepEqual(pointer.modifiers,['unsafe','static']);
  assert.equal(head.modifier,'ref readonly');
  assert.equal(tail.scoped,true);
  assert.equal(loop.scoped,true);
  assert.equal(loop.modifier,'ref readonly');
});

test('loop scopes, continue/update and break propagate to their nearest construct', () => {
  const instance = script(`
    int Run() {
      int n = 0, m = 1;
      for (int i = 0, j = 4; i < j; i++, j--) {
        if (i == 0) continue;
        n += j;
      }
      int i = 8;
      do { n++; } while (n < 5);
      int[] input = { 1, 2, 3, 4 };
      foreach (int value in input) {
        switch (value) {
          case 1:
          case 2: n += value; break;
          case 3: continue;
          default: n += 4; break;
        }
        m++;
      }
      return n * 100 + i * 10 + m;
    }
  `);
  assert.equal(instance.invoke('Run'),1284);
});

test('local functions capture values and can be called before declaration', () => {
  const instance = script(`
    int Run() {
      int scale = 3;
      return Total(4);
      int Total(int value) => value == 0 ? 0 : scale + Total(value - 1);
    }
  `);
  assert.equal(instance.invoke('Run'),12);
});

test('foreach supports deconstruction, switch guards and scoped bindings', () => {
  const instance = script(`
    int Run() {
      int n = 0;
      foreach (var (a,b) in Pairs) {
        switch (a) {
          case int i when i > 0: n += i * b; break;
          default: n--; break;
        }
      }
      return n;
    }
  `, {globals:{Pairs:new Map([[2,3],[-1,4],[5,4]])}});
  assert.equal(instance.invoke('Run'),25);
});

test('typed and inferred tuple declarations support discards', () => {
  const instance = script(`
    int Run() {
      (int a, int b) = (2, 4);
      var (_, c) = (a, a + b);
      return c;
    }
  `);
  assert.equal(instance.invoke('Run'),6);
});

test('script catches, rethrows and finally preserve control flow and dispose in reverse order', () => {
  const log = [];
  const instance = script(`
    int Run() {
      using var outer = new Resource("outer");
      try {
        using (var inner = new Resource("inner")) {
          try { throw new Exception("failure"); }
          catch { throw; }
        }
      } catch (Exception e) when (e.Message == "failure") {
        Log(e.Message);
        return 7;
      } finally { Log("finally"); }
    }
  `, {
    globals:{Log:s=>log.push(s)},
    classes:{Resource:name=>({Dispose:()=>log.push(name)})}
  });
  assert.equal(instance.invoke('Run'),7);
  assert.deepEqual(log,['inner','failure','finally','outer']);
});

test('yield return and yield break restart at the original arguments for each enumeration', () => {
  const instance = script(`
    IEnumerable<int> Run(int i) {
      for (; i < 10; i++) {
        if (i == 3) yield break;
        yield return i;
      }
    }
  `);
  const sequence = instance.invoke('Run',0);
  assert.deepEqual([...sequence],[0,1,2]);
  assert.deepEqual([...sequence],[0,1,2]);
});

test('iterator execution is lazy and unwinds using and finally on early exit', () => {
  const log = [];
  const instance = script(`
    int Transform(int n) => n * 2;
    IEnumerable<int> Values() {
      using var resource = new Resource();
      try {
        Log("started");
        yield return Transform(3);
        Log("tail");
        yield return 7;
      } finally { Log("finally"); }
    }
    int First() {
      foreach (int i in Values()) return i;
      return 0;
    }
  `, {
    globals:{Log:s=>log.push(s)},
    classes:{Resource:()=>({Dispose:()=>log.push('disposed')})}
  });
  const sequence = instance.invoke('Values');
  assert.deepEqual(log,[]);
  assert.equal(instance.invoke('First'),6);
  assert.deepEqual(log,['started','finally','disposed']);
  log.length = 0;
  const iterator = sequence[Symbol.iterator]();
  assert.equal(iterator.next().value,6);
  assert.deepEqual(log,['started']);
  iterator.return();
  assert.deepEqual(log,['started','finally','disposed']);
  log.length = 0;
  assert.deepEqual([...sequence],[6,7]);
  assert.deepEqual(log,['started','tail','finally','disposed']);
});

test('iterators share budgets, support explicit enumeration and honor disposal', () => {
  const instance = script(`
    IEnumerable<int> Forever() { while (true) yield return 42; }
    int First() {
      using var cursor = Forever().GetEnumerator();
      return cursor.MoveNext() ? cursor.Current : 0;
    }
    void Exhaust() { foreach (var i in Forever()) { } }
  `,{maxSteps:100});
  assert.equal(instance.invoke('First'),42);
  assert.throws(()=>instance.invoke('Exhaust'),/Step limit/);
  const sequence = instance.invoke('Forever');
  assert.throws(()=>Array.from(sequence),/Step limit/);
  const iterator = sequence[Symbol.iterator]();
  assert.equal(iterator.next().value,42);
  instance.dispose();
  assert.throws(()=>iterator.next(),/disposed/);
});

test('LINQ stops and closes an infinite nested iterator after Take', async () => {
  const log = [];
  const instance = await new CSharpInterpreter({maxSteps:500, globals:{Log:s=>log.push(s)}})
    .createAsync(`
      using System.Linq;
      class Sample {
        IEnumerable<int> Source() {
          try { for (int n = 0;; n++) yield return n; }
          finally { Log("closed"); }
        }
        int[] Run() {
          IEnumerable<int> Double() {
            foreach (var n in Source()) yield return n * 2;
          }
          return Double().Take(3).ToArray();
        }
      }
    `);
  assert.deepEqual(instance.invoke('Run'),[0,2,4]);
  assert.deepEqual(log,['closed']);
});

test('catch cannot bypass budgets, read hidden host capabilities or suppress engine errors', () => {
  const instance = script(`
    void Forever() { try { for (;;) ; } catch { } }
    void Again() { repeat: goto repeat; }
    void Hidden() { try { window.alert(); } catch { } }
  `,{maxSteps:100});
  assert.throws(()=>instance.invoke('Forever'),/Step limit/);
  assert.throws(()=>instance.invoke('Again'),/Step limit/);
  assert.throws(()=>instance.invoke('Hidden'),/Unavailable/);
});

test('switch guards and goto sections can call local functions declared under default', () => {
  const instance = script(`
    int Choose(int input, int bias) {
      switch (input) {
        case 1 when Matches(input): return Twice(bias);
        case 2: goto case 3;
        case 3: return Twice(input) + bias;
        default:
          bool Matches(int n) => n == 1;
          int Twice(int n) => n * 2 + bias;
          return -1;
      }
    }
    int Run() => Choose(1, 4) * 100 + Choose(2, 5);
  `);
  assert.equal(instance.invoke('Run'),1214);
});

test('a section local function captures its own locals and sees peer functions across labels', () => {
  const instance = script(`
    int Run() {
      int key = 1;
      switch (key) {
        case 1:
          int factor = 4;
          int Local(int n) => factor * Twice(n);
          return Local(3);
        default:
          int Twice(int n) => n * 2;
          return 0;
      }
    }
  `);
  assert.equal(instance.invoke('Run'),24);
});

test('switch declarations survive named jumps and are assignable from a different entry section', () => {
  const instance = script(`
    int calls;
    int Next() => ++calls;
    int Run(int key) {
      calls = 0;
      switch (key) {
        case 1:
          int x = Next(), y = Next();
          goto Finish;
        case 2:
          x = 4;
          y = 5;
          First: Finish: return Read() * 10 + calls;
        default:
          int Read() => 10 * x + y;
          return -1;
      }
    }
  `);
  assert.equal(instance.invoke('Run',1),122);
  assert.equal(instance.invoke('Run',2),450);
});

test('a skipped switch initializer supplies the local type without running its side effects', () => {
  const instance = script(`
    int calls;
    int Next() => ++calls;
    int Run(int key) {
      calls = 0;
      switch (key) {
        case 1: var n = Next(); goto case 2;
        case 2: n = 8; return 10 * n + calls;
        default: return -1;
      }
    }
  `);
  assert.equal(instance.invoke('Run',1),81);
  assert.equal(instance.invoke('Run',2),80);
});

test('typed deconstruction slots are shared with other switch sections', () => {
  const instance = script(`
    int Run(int key) {
      switch (key) {
        case 1: (int x, int y) = (4, 5); goto finish;
        case 2:
          x = 1;
          y = 2;
          finish: return x * 10 + y;
        default: return 0;
      }
    }
  `);
  assert.equal(instance.invoke('Run',1),45);
  assert.equal(instance.invoke('Run',2),12);
});

test('ordinary goto across switch sections bypasses guards, runs finally and can exit the switch', () => {
  const instance = script(`
    string Run(int key) {
      string path = "";
      bool Accept() { path += "!"; return true; }
      switch (key) {
        case 1:
          try { path += "A"; goto Later; }
          finally { path += "F"; }
        case 3:
          Earlier: path += "E";
          goto done;
        case 2 when Accept():
          path += "B";
          Later: path += "L";
          goto Earlier;
        default: path += "D"; break;
      }
      done: return path;
    }
  `);
  assert.equal(instance.invoke('Run',1),'AFLE');
  assert.equal(instance.invoke('Run',2),'!BLE');
});

test('goto exits inner scopes and goto case/default select the requested section', () => {
  const instance = script(`
    int Run() {
      int n = 0;
      repeat:
      n++;
      int current = n;
      if (current < 3) goto repeat;
      switch (n) {
        case 3: n += 2; goto case 1;
        case 1: n += 4; goto default;
        default: n += 1; goto done;
      }
      done: return n;
    }
  `);
  assert.equal(instance.invoke('Run'),10);
});

test('goto case selects an unguarded constant using the jump value’s boxed type', () => {
  const instance = new CSharpInterpreter().create(`
    public class Sample {
      public int Run() {
        int calls = 0;
        object key = "start";
        bool Probe() { calls++; return true; }
        switch (key) {
          case "start": goto case 2L;
          case long x when Probe(): return -1;
          case 2: return -2;
          case 2L: goto case 3;
          case 3 when Probe(): return -3;
          case 3: goto default;
          default: return calls;
        }
      }
    }
  `);
  assert.equal(instance.invoke('Run'),0);
});

test('goto case converts numeric constants to the switch type', () => {
  const instance = script(`
    int Money(decimal n) {
      switch (n) {
        case 1: goto case 2;
        case 2m: return 123;
        default: return -1;
      }
    }
    int Code(int n) {
      switch (n) {
        case 1: goto case 'a';
        case 97: return 234;
        default: return -1;
      }
    }
    int Run() => Money(1m) + Code(1);
  `);
  assert.equal(instance.invoke('Run'),357);
});

test('chained labels share a checkpoint when a backward jump re-enters declarations', () => {
  const instance = script(`
    int Run() {
      int count = 0;
      goto Second;
      First: Second: count++;
      int snapshot = count;
      if (snapshot == 1) goto First;
      if (snapshot == 2) goto Second;
      return snapshot;
    }
  `);
  assert.equal(instance.invoke('Run'),3);
});

test('async goto restores locals across awaits and skips guards at the target', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    public class Sample {
      public async Task<int> Run() {
        int count = 0;
        int probes = 0;
        async Task<bool> Probe() { await Task.Yield(); probes++; return true; }
        goto Second;
        First: Second: count++;
        int snapshot = count;
        await Task.Yield();
        if (snapshot == 1) goto First;
        if (snapshot == 2) goto Second;
        switch (count) {
          case 3 when await Probe(): goto case 4;
          case 4 when await Probe(): return -1;
          case 4: return probes * 10 + snapshot;
          default: return -2;
        }
      }
    }
  `);
  assert.equal(await instance.invoke('Run'),13);
});

test('foreach uses IDisposable mappings and ignores unrelated Dispose methods on ordinary classes',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    public class Sample {
      public string Run(){
        var one = new Once();
        foreach(var item in one) break;
        var two = new Plain();
        foreach(var item in two) break;
        var three = new Hidden();
        foreach(var item in three) break;
        return one.Log + "/" + two.Log + "/" + three.Log;
      }
    }
    public class Once : IDisposable {
      public string Log = "";
      public Once GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      public void Dispose() => Log += "public";
      void IDisposable.Dispose() => Log += "explicit";
    }
    public sealed class Plain {
      public string Log = "";
      public Plain GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      public void Dispose() => Log += "plain";
    }
    public class Base : IDisposable {
      public string Log = "";
      public void Dispose() => Log += "base";
    }
    public class Hidden : Base {
      public Hidden GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      public new void Dispose() => Log += "hidden";
    }
  `,'Sample');
  assert.equal(instance.invoke('Run'),'explicit//base');
});

test('foreach still recognizes the disposal pattern of a ref struct',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    public class Sample {
      public string Log = "";
      public string Run(){
        var cursor = new Counter(this);
        foreach(var item in cursor) break;
        return Log;
      }
    }
    public ref struct Counter {
      Sample owner;
      public Counter(Sample owner) { this.owner = owner; }
      public Counter GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      internal void Dispose(int count = 1) => owner.Log += "pattern";
    }
  `,'Sample');
  assert.equal(instance.invoke('Run'),'pattern');
});

test('foreach filters see the body failure before a disposing enumerator replaces it',()=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    public class Sample {
      string log = "";
      bool Observe(Exception e){log += e.Message + "/"; return true;}
      public string Run(){
        try { foreach(int i in new Cursor()) { throw new Exception("body"); } }
        catch(Exception e) when (Observe(e)) {return log+e.Message;}
        return "none";
      }
    }
    public class Cursor : IDisposable {
      public Cursor GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      public void Dispose() => throw new Exception("dispose");
    }
  `,'Sample');
  assert.equal(instance.invoke('Run'),'body/dispose/dispose');
});

test('a failing enumerator cleanup cannot turn a host error into a catchable script exception',()=>{
  const failure = new Error('host callback failed');
  const instance = new CSharpInterpreter({globals:{Fail(){ throw failure; }}}).create(`
    using System;
    class Sample {
      public void Run() {
        try { foreach(int i in new Cursor()) Fail(); }
        catch (Exception) { }
      }
    }
    class Cursor : IDisposable {
      public Cursor GetEnumerator() => this;
      public bool MoveNext()=> true;
      public int Current => 2;
      public void Dispose() => throw new Exception("dispose");
    }
  `,'Sample');
  assert.throws(()=>instance.invoke('Run'),error=>error===failure);
});

test('foreach walks rectangular arrays in row-major order and disposes custom enumerators', () => {
  let index = 0, closed = false;
  const instance = script(`
    int Run() {
      int n = 0;
      var grid = new int[,] { { 1, 2 }, { 3, 4 } };
      foreach (int i in grid) n = n * 10 + i;
      foreach (var value in Feed) {
        n += value;
        if (value == 2) break;
      }
      return n;
    }
  `, {globals:{Feed:{
    GetEnumerator:()=>({
      MoveNext:()=>++index < 10,
      get Current() { return index; },
      Dispose:()=>{ closed = true; }
    })
  }}});
  assert.equal(instance.invoke('Run'),1237);
  assert.equal(closed,true);
});

test('labeled continue and break leave nested switches and loops', () => {
  const instance = script(`
    int Run() {
      int n = 0;
      outer: for (int i = 0; i < 10; i++) {
        while (true) {
          switch (++n) {
            case 1: continue outer;
            default: break outer;
          }
        }
      }
      return n;
    }
  `);
  assert.equal(instance.invoke('Run'),2);
});

test('lock evaluates its target once and a null object raises ArgumentNullException before entry', () => {
  const instance = script(`
    int calls;
    object Gate(bool missing) { calls++; return missing ? null : new object(); }
    string Run(bool missing) {
      calls = 0;
      try {
        lock (Gate(missing)) { calls += 10; }
        return "entered/" + calls;
      }
      catch (System.ArgumentNullException error) { return error.ParamName + "/" + calls; }
    }
  `);
  assert.equal(instance.invoke('Run',true),'obj/1');
  assert.equal(instance.invoke('Run',false),'entered/11');
});

test('unsafe blocks allow managed control flow, references and ordinary operators', () => {
  const instance = script(`
    int Run(int seed) {
      unsafe {
        int[] values = { seed, 3 };
        ref int first = ref values[0];
        first = first * 2;
        int sum = sizeof(int);
        foreach (var value in values) sum += value;
        unsafe { if ((sum & 1) != 0) return sum; }
      }
      return 0;
    }
    string Literal() { unsafe { return "int* -> &value"; } }
    void Loop() { unsafe { while (true) {} } }
  `,{maxSteps:300});
  assert.equal(instance.invoke('Run',2),11);
  assert.equal(instance.invoke('Run',7),21);
  assert.equal(instance.invoke('Literal'),'int* -> &value');
  assert.throws(()=>instance.invoke('Loop'),/step limit/i);
});

test('unsafe memory syntax is rejected before any statement in the block runs', () => {
  const globals = {Touch:()=>assert.fail('unexpected side effect')};
  for (const body of [
    'int* p = null;',
    'Address p = null;',
    'delegate*<int, int> fn = null;',
    'int[] a = new int[1]; fixed (int* p = a) { *p = 10; }',
    'Span<int> values = stackalloc int[1];',
    'return *Get();',
    'return Get()->Value;',
    'return Read(&n);',
    'return Read((int*)Get());'
  ]) {
    const instance = new CSharpInterpreter({globals}).create(`
      using unsafe Address = byte*;
      class Sample { int Run(int n) { unsafe { Touch(); ${body} } return 0; } }
    `);
    assert.throws(()=>instance.invoke('Run',1),/unsafe/i,body);
  }
});

test('unsafe and fixed syntax never grant pointer access', () => {
  const instance = script(`
    void Run(int[] a) { unsafe { fixed (int* p = a) { *p = 10; } } }
  `);
  assert.throws(()=>instance.invoke('Run',[1]),/unsafe/i);
});

test('checked and unchecked blocks scope integer overflow detection', () => {
  const instance = script(`
    int Run(int n) { checked { return n + 1; } }
    int Wrap(int n) { checked { unchecked { int value = n; value++; return value; } } }
  `);
  assert.equal(instance.invoke('Run',2),3);
  assert.throws(()=>instance.invoke('Run',2147483647),/overflow/i);
  assert.equal(instance.invoke('Wrap',2147483647),-2147483648);
});

test('inline array foreach reads live slots, copies struct values and aliases ref elements',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Runtime.CompilerServices;
    using System.Threading.Tasks;
    [InlineArray(4)] struct Four {
      private int head;
      public void Seed() { foreach (ref var item in this) item++; }
    }
    [InlineArray(3)] struct Boxes { private object head; }
    [InlineArray(2)] struct Cells { private Cell head; }
    struct Cell { public int Value; }
    class Sample {
      public int Run() {
        Four data=default;
        int i=0;
        foreach (ref var cell in data) cell=++i;
        int n=0;
        foreach (ref readonly int cell in data) {
          if (cell==1) data[0]=6;
          if (cell==2) { data[2]=9; continue; }
          n=n*10+cell;
        }
        foreach (int cell in data) { if (cell==9) break; n+=cell; }
        return n;
      }
      public string Typed() {
        Boxes data=default;
        data[0]=1L; data[1]=1U; data[2]='x';
        string result="";
        foreach (var item in data) result+=item.GetType().Name;
        return result;
      }
      public int Structs() {
        Cells data=default;
        foreach (ref Cell item in data) item.Value+=3;
        int result=0;
        foreach (var item in data) { data[0].Value=7; result+=item.Value; }
        return result*10+data[0].Value;
      }
      Four field;
      int calls;
      ref Four Storage() { calls++; return ref field; }
      public int ViaRef() {
        ref Four Get() => ref field;
        foreach (ref var item in Get()) item++;
        foreach (ref var item in Storage()) item++;
        foreach (ref var item in field[1..3]) item+=2;
        return calls*100+field[2]*10+field[0];
      }
      public int ViaSpan() {
        Four data=default;
        data.Seed();
        Span<int> view=data;
        foreach(ref int item in view.Slice(1,2)) item+=5;
        ReadOnlySpan<int> read=data;
        int n=0;
        foreach(ref readonly var item in read) n=n*10+item;
        return n;
      }
      public async Task<int> Async() {
        Four data=default;
        data[1]=9;
        int n=0;
        foreach(var item in data) n+=await Task.FromResult(item);
        return n;
      }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),702);
  assert.equal(instance.invoke('Typed'),'Int64UInt32Char');
  assert.equal(instance.invoke('Structs'),67);
  assert.equal(instance.invoke('ViaRef'),142);
  assert.equal(instance.invoke('ViaSpan'),1661);
  assert.equal(await instance.invoke('Async'),9);
});

test('inline array and span foreach reject invalid writes and charge each iteration',t=>{
  const instance = new CSharpInterpreter({maxSteps:150}).create(`
    using System;
    using System.Runtime.CompilerServices;
    [InlineArray(2000)] struct Buffer { private int head; }
    class Sample {
      Buffer field;
      readonly Buffer frozen;
      void Readonly() { foreach(ref readonly var item in field) item++; }
      void Mismatch() { foreach(ref long item in field) item++; }
      void Frozen() { foreach(ref var item in frozen) item++; }
      void ReadonlySpan() {
        ReadOnlySpan<int> values=stackalloc int[] {1,2};
        foreach(ref var item in values) item++;
      }
      int First() { foreach(ref var item in field) return ++item; return -1; }
      void Whole() { foreach(var item in field) {} }
    }`,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('First'),1);
  assert.throws(()=>instance.invoke('Readonly'),/Invalid assignment/);
  assert.throws(()=>instance.invoke('Mismatch'),/Incompatible reference type/);
  assert.throws(()=>instance.invoke('Frozen'),/writable inline array/);
  assert.throws(()=>instance.invoke('ReadonlySpan'),/writable reference/);
  assert.throws(()=>instance.invoke('Whole'),/Step limit/);
});

test('ref locals and ref foreach update the original storage and enforce readonly', () => {
  const instance = script(`
    int Run(int[] a) {
      ref int item = ref a[0];
      item++;
      foreach (ref var cell in a) cell *= 2;
      scoped ref readonly int alias = ref item;
      return alias;
    }
    void Fail(int[] a) {
      ref readonly int item = ref a[0];
      item++;
    }
  `);
  const data = [1,3];
  assert.equal(instance.invoke('Run',data),4);
  assert.deepEqual(data,[4,6]);
  assert.throws(()=>instance.invoke('Fail',data),/assignment/i);
  assert.deepEqual(data,[4,6]);
});

test('generic local functions accept attributes and type constraints', () => {
  const instance = script(`
    int Run() {
      [Marker]
      static T Echo<T>(T value) where T : struct => value;
      return Echo<int>(42);
    }
  `);
  assert.equal(instance.invoke('Run'),42);
});

test('operator true is evaluated once per if, while, do and for condition',()=>{
  const instance = script(`
    static int checks;
    bool enabled;
    public static bool operator true(Sample s) { checks++; return s.enabled; }
    public static bool operator false(Sample s) { throw new Exception(); }
    string Run() {
      int n = 0;
      if (this) return "unexpected";
      enabled = true;
      while (this) { n++; enabled = false; if (n > 1) return "loop"; }
      do { n++; if (n > 2) return "loop"; } while (this);
      for (enabled = true; this; enabled = false) { n++; if (n > 3) return "loop"; }
      return $"{n} {checks}";
    }
  `);
  assert.equal(instance.invoke('Run'),'3 6');
});

test('switch guards and exception filters invoke implicit bool conversions in their own scopes',()=>{
  const instance = script(`
    static int checks;
    int number;
    public static implicit operator bool(Sample s) { checks++; return s.number == 2; }
    Sample Check(int number) => new Sample { number = number };
    string Run() {
      int n = 0;
      switch (2) {
        case int x when Check(x - 1): return "unexpected";
        case int y when Check(y): n = y; break;
      }
      try { throw new Exception("ab"); }
      catch (Exception ex) when (Check(ex.Message.Length - 1)) { return "unexpected"; }
      catch (Exception ex) when (Check(ex.Message.Length)) { n += ex.Message.Length; }
      return $"{n} {checks}";
    }
  `);
  assert.equal(instance.invoke('Run'),'4 4');
});

test('async enumerators own their parameters and share only the receiver', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Threading.Tasks;
    class App {
      int reads;
      async IAsyncEnumerable<int> Stream(int n) {
        reads++;
        yield return await Task.FromResult(++n);
        yield return ++n;
      }
      int Reads() => reads;
    }`);
  const sequence = instance.invoke('Stream',10);
  const a = sequence.GetAsyncEnumerator(), b = sequence.GetAsyncEnumerator();
  assert.equal(instance.invoke('Reads'),0);
  assert.deepEqual(await Promise.all([a.MoveNextAsync(),b.MoveNextAsync()]),[true,true]);
  assert.deepEqual([a.Current,b.Current],[11,11]);
  await a.DisposeAsync();
  assert.equal(await b.MoveNextAsync(),true);
  assert.equal(b.Current,12);
  assert.equal(instance.invoke('Reads'),2);
});

test('async iterator methods returning an enumerator honor the host budget across calls', async () => {
  const instance = script(`
    async IAsyncEnumerator<int> Stream() { while (true) yield return 7; }
    int Reset() => 0;
  `,{maxSteps:80});
  const it = instance.invoke('Stream');
  assert.equal(await it.MoveNextAsync(),true);
  assert.equal(it.Current,7);
  await assert.rejects(async () => {
    for (let n=0;n<100;n++) {
      instance.invoke('Reset');
      await it.MoveNextAsync();
    }
  },/Step limit/);
});

test('yield return uses the element target type, copies structs and preserves lexical dispatch', () => {
  const instance = new CSharpInterpreter().create(`
    struct Point { public int X; }
    class Base {
      protected int Read() => 3;
      IEnumerable<Point> Points(Point point) {
        yield return new() { X = Read() };
        yield return point;
        point.X++;
        yield return point;
      }
      public int Run() {
        var source = Points(new Point { X = 5 });
        var total = 0;
        for (int i=0;i<2;i++) {
          var e = source.GetEnumerator();
          e.MoveNext();
          total += e.Current.X;
          e.MoveNext();
          e.MoveNext();
          total += e.Current.X;
        }
        return total;
      }
    }
    class Child : Base { new int Read() => 12; }
  `,'Child');
  assert.equal(instance.invoke('Run'),18);
});

test('list mutation invalidates the next foreach step, including after await', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Threading.Tasks;
    class App {
      int Sync(bool stop) {
        var items = new List<int> { 1 };
        try {
          foreach (var i in items.AsReadOnly()) {
            items.Clear();
            if (stop) break;
          }
        } catch (InvalidOperationException) { return 1; }
        return 2;
      }
      async Task<int> Async() {
        var items = new List<int> { 1 };
        try {
          foreach (var i in items) items[0] = await Task.FromResult(i);
        } catch (InvalidOperationException) { return 3; }
        return 4;
      }
    }`);
  assert.equal(instance.invoke('Sync',false),1);
  assert.equal(instance.invoke('Sync',true),2);
  assert.equal(await instance.invoke('Async'),3);
});
