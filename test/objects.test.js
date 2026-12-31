import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function run(source) { return new CSharpInterpreter().create(source,'Test').invoke('Run'); }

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
