import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

test('public int calls recheck untyped inputs and preserve overload ranking',t=>{
  const instance = new CSharpInterpreter().create(`
    class Work {
      public int Read(int n) => n;
      public int Pair(int a, int b = 3) => a + b;
      public string Pick(int n) => "int";
      public string Pick(long n) => "long";
      public string Pick(double n) => "double";
    }
  `);
  t.after(()=>instance.dispose());
  for (const n of [-2147483648,0,2147483647]) assert.equal(instance.invoke('Read',n),n);
  for (const invalid of [undefined,null,1.5,NaN,Infinity,-2147483649,2147483648,1n,false,'1',{}])
    assert.throws(()=>instance.invoke('Read',invalid),/Unknown method/);
  assert.equal(instance.invoke('Pair',2,5),7);
  assert.throws(()=>instance.invoke('Pair',2,null),/Unknown method/);
  assert.equal(instance.invoke('Pair',2),5);
  assert.equal(instance.invoke('Pick',1),'int');
  assert.equal(instance.invoke('Pick',2147483648),'long');
  assert.equal(instance.invoke('Pick',1.25),'double');
});

test('int overloads recheck typed, named, omitted and converted arguments on every call',t=>{
  const instance = new CSharpInterpreter().create(`
    class Work {
      int Pick(int x, int y = 8) => x * 10 + y;
      int Pick(long x, int y = 9) => 100 + y;
      int Pick(double x, int y = 7) => 200 + y;
      public string Run(int n) {
        int first = Pick(n, 2);
        int second = Pick(y: 3, x: n);
        return $"{first}/{second}/{Pick(1L, 4)}/{Pick(1.0, 5)}/{Pick(n)}/{Pick(n, 6)}";
      }
    }
  `);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run',1),'12/13/104/205/18/16');
  assert.equal(instance.invoke('Run',2),'22/23/104/205/28/26');
});

test('int overload dispatch respects priority, explicit generic calls and ref arguments',t=>{
  const instance = new CSharpInterpreter().create(`
    using System.Runtime.CompilerServices;
    class Work {
      int Pick(int n) => 1;
      [OverloadResolutionPriority(1)] int Pick(long n) => 2;
      int Value(int n) => n;
      int Value<T>(T n) => 3;
      int Read(int n) => n;
      int Read(ref int n) => ++n;
      public int Run(int n) => Pick(n)*1000 + Value<int>(n)*100 + Read(n)*10 + Read(ref n);
    }
  `);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run',4),2345);
  assert.equal(instance.invoke('Run',5),2356);
});

test('repeated positional calls preserve virtual receivers, static defaults and named arguments',t=>{
  const instance = new CSharpInterpreter().create(`
    class Base {
      public virtual int Score(int left, int right = 7) => left - right;
    }
    class Child : Base {
      public override int Score(int a, int b = 9) => a * 10 + b;
    }
    class Work {
      int Pick(Base target, int value) => target.Score(value, 3);
      public int Run() {
        Base parent = new Base(), child = new Child();
        int total = 0;
        for (int i = 0; i < 10; ++i) {
          total += Pick(parent, i) + Pick(child, i);
          total += child.Score(i) + child.Score(right: i, left: 1);
        }
        return total;
      }
    }
  `,'Work');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),22 * 45 + 17 * 10);
});

test('single-signature dispatch checks conversions again after exact scalar calls',t=>{
  const instance = new CSharpInterpreter().create(`
    class Work {
      int Read(int n) => n;
      public int Run() {
        int total = Read(3);
        total += Read('A');
        total += Read(new Token());
        return total + Read(4);
      }
    }
    class Token { public static implicit operator int(Token t) => 11; }
  `,'Work');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),83);
});

test('Delegate.Method.Name reads script method groups without invoking them',t=>{
  const app = new CSharpInterpreter().create(`
    using System;
    delegate void Notify(int value);
    class Sample {
      static void Start(int value) => throw new Exception();
      void Finish(int value) => throw new Exception();
      void Finish(string value) => throw new Exception();
      string Describe(Notify handler) => handler.Method.Name;
      public string Run() {
        Notify handler = Start;
        var first = Describe(handler);
        handler += Finish;
        var last = handler.Method.Name;
        handler -= Finish;
        Action<string> typed = Finish;
        return first + ":" + last + ":" + handler.Method.Name + ":" + typed.Method.Name;
      }
    }
  `,'Sample');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'Start:Finish:Start:Finish');
});

test('delegate metadata is read-only and ignores host functions, closures and foreign method groups',t=>{
  let touched = false;
  function external() { touched=true; }
  for (const key of ['Method','name','Name']) {
    Object.defineProperty(external,key,{get(){ touched=true; throw new Error('host accessor'); }});
  }
  const source = `
    using System;
    class Sample {
      void Handler() {}
      public Action Export() => Handler;
      public string Describe(Action f) => f.Method.Name;
      public string Closure() { Action f = () => {}; return f.Method.Name; }
      public void Rename() { Action f = Handler; f.Method.Name = "changed"; }
      public string Local() { Action f = Handler; return f.Method.Name; }
    }
  `;
  const engine = new CSharpInterpreter();
  const app = engine.create(source,'Sample'), other = engine.create(source,'Sample');
  t.after(()=>{ app.dispose(); other.dispose(); });
  assert.throws(()=>app.invoke('Describe',external),/Unavailable member: Method/);
  assert.throws(()=>app.invoke('Describe',other.invoke('Export')),/Unavailable member: Method/);
  assert.throws(()=>app.invoke('Closure'),/Unavailable member: Method/);
  assert.throws(()=>app.invoke('Rename'),/Read-only member/);
  assert.equal(app.invoke('Local'),'Handler');
  assert.equal(touched,false);
});

test('using respects inherited, overridden and reimplemented IDisposable slots',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Sample {
      public string Run() {
        Log.Text = "";
        using (new Hidden()) {}
        using (Root a = new OverrideChild(), b = new Hidden()) {}
        using (new NewContract()) {}
        using (new ExplicitChild()) {}
        using (new NewImplicit()) {}
        using (new SubContract()) {}
        return Log.Text;
      }
    }
    static class Log { public static string Text = ""; }
    class Root : IDisposable { public virtual void Dispose() => Log.Text += "R"; }
    class Hidden : Root { public new void Dispose() => Log.Text += "H"; }
    class OverrideChild : Root { public override void Dispose() => Log.Text += "O"; }
    class NewContract : Root, IDisposable { public new void Dispose() => Log.Text += "N"; }
    class ExplicitRoot : IDisposable { void IDisposable.Dispose() => Log.Text += "E"; }
    class ExplicitChild : ExplicitRoot { public void Dispose() => Log.Text += "C"; }
    class NewImplicit : ExplicitRoot, IDisposable { public void Dispose() => Log.Text += "I"; }
    interface IResource : IDisposable {}
    class SubContract : ExplicitRoot, IResource { public void Dispose() => Log.Text += "S"; }
  `,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'RRONEIS');
});

test('using declarations release outer resources after an override throws',t=>{
  const instance = new CSharpInterpreter().create(`
    using System;
    class Sample {
      public string Run() {
        Log.Text = "";
        try {
          using Root first = new Hidden(), second = new Throwing(), third = new Hidden();
          Log.Text += "body;";
        }
        catch (Exception ex) { Log.Text += ex.Message; }
        return Log.Text;
      }
    }
    static class Log { public static string Text = ""; }
    class Root : IDisposable { public virtual void Dispose() => Log.Text += "base;"; }
    class Hidden : Root { public void Dispose(int x = 9) => Log.Text += "hidden;"; }
    class Throwing : Root {
      public override void Dispose() { Log.Text += "fail;"; throw new Exception("caught"); }
    }
  `,'Sample');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'body;base;fail;base;caught');
});

test('script indexers distinguish numeric and boxed keys on get and set',t=>{
  const instance = new CSharpInterpreter().create(`
    class Table {
      public string Log = "";
      public int this[int key] { get => 1; set => Log += "i"+value; }
      public int this[long key] { get => 2; set => Log += "l"+value; }
      public int this[uint key] { get => 3; set => Log += "u"+value; }
      public int this[object key] {
        get => key is uint && !(key is int) ? 4 : 0;
        set => Log += key.GetType().Name + value;
      }
    }
    class App {
      string Run() {
        var m = new Table();
        object boxed = 1U;
        m[1]++; m[1L]++; m[1U]++; m[boxed]++;
        return m.Log;
      }
    }
  `,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'i2l3u4UInt325');
});

test('indexer keys honor optional and named arguments across virtual dispatch',t=>{
  const instance = new CSharpInterpreter().create(`
    class Base {
      public virtual string this[int x, int y = 5] => "base";
    }
    class Derived : Base {
      public override string this[int row, int col = 9] => $"{row}:{col}";
    }
    class App {
      string Run() {
        Base b = new Derived();
        return b[1] + "," + b[y:2,x:3] + "," + ((Derived)b)[1];
      }
    }
  `,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'1:5,3:2,1:9');
});

test('compound indexers convert once while keeping independent accessor parameters',t=>{
  const instance = new CSharpInterpreter().create(`
    class Key {
      public static int Calls;
      public static implicit operator int(Key k) { Calls++; return 3; }
    }
    class Table {
      public int Result;
      public int this[int key] {
        get { key++; return key; }
        set { Result = key * 10 + value; }
      }
    }
    class App {
      int Run() {
        var m = new Table();
        m[new Key()] += 2;
        return Key.Calls * 100 + m.Result;
      }
    }
  `,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),136);
});

test('indexer params carry separate box metadata for each key',t=>{
  const instance = new CSharpInterpreter().create(`
    class Table {
      public string this[params object[] keys] => keys[0].GetType().Name + keys[1].GetType().Name;
    }
    class App {
      string Run() { object value = 2L; return (new Table())[2U,value]; }
    }
  `,'App');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'UInt32Int64');
});

test('base calls start above the lexical owner and preserve receiver identity',()=>{
  const instance = new CSharpInterpreter().create(`
    class A {
      public int x;
      public A(){ x=3; }
      public int Read()=>this.x;
      public virtual int Score()=>1;
      public virtual int Label=>1;
    }
    class B:A {
      public new int x=4;
      public override int Score()=>base.Score()+2;
      public override int Label=>base.Label+2;
    }
    class D:B {
      public override int Score()=>base.Score()+3;
      public override int Label=>base.Label+3;
    }
    class App { int Run(){var d=new D();return d.x*1000+d.Read()*100+d.Score()*10+d.Label;} }
  `,'App');
  assert.equal(instance.invoke('Run'),4366);
});

test('named arguments and optional defaults use the signature at the call site',()=>{
  const instance = new CSharpInterpreter().create(`
    class A {public virtual int M(int n=1)=>n;}
    class B:A {public override int M(int b=2)=>b+3;}
    class App {int Run(){A a=new B();return a.M()*10+a.M(n:3);}}
  `,'App');
  assert.equal(instance.invoke('Run'),46);
});

test('hidden interface implementations and inherited indexer overloads retain their original slots',()=>{
  const instance = new CSharpInterpreter().create(`
    interface I { int M(); }
    interface J { int F()=>3; }
    class A:I {public int M()=>1; public int this[int i]=>4;}
    class B:A,J {public new int M()=>2; public int this[string s]=>5;}
    class App {
      int Interface(){I a=new B();return a.M();}
      int Default(){J d=new B();return d.F();}
      int Index(){var b=new B();return b[1]*10+b["x"];}
    }
  `,'App');
  assert.equal(instance.invoke('Default'),3);
  assert.equal(instance.invoke('Index'),45);
  assert.equal(instance.invoke('Interface'),1);
});
