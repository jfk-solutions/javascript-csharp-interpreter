import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

function script(body, options) {
  return new CSharpInterpreter(options).create('class Sample {' + body + '}');
}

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
  assert.deepEqual(read.modifiers,['async','static']);
  assert.equal(read.body.async,true);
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
