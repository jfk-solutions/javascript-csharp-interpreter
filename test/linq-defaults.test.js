import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function run(source) {
  const instance = await new CSharpInterpreter().createAsync(source, 'C');
  try { return instance.invoke('Run'); }
  finally { instance.dispose(); }
}

test('explicit scalar defaults keep their runtime type and existing results retain their own boxes', async () => {
  assert.equal(await run(`
    using System;
    using System.Linq;
    public class C {
      public static string Run() {
        object[] empty = {};
        object[] one = {5};
        object item = 9U;
        var seq = empty.DefaultIfEmpty(3.0);
        var a = empty.FirstOrDefault(2L);
        var b = Enumerable.LastOrDefault(empty, 'a');
        var c = one.SingleOrDefault(x => false, item);
        var d = seq.First();
        var e = one.FirstOrDefault(3L);
        var f = one.LastOrDefault(x => true, 4L);
        var g = one.SingleOrDefault(2L);
        var h = Enumerable.DefaultIfEmpty(one, 3.0).First();
        return $"{a.GetType().Name}/{b.GetType().Name}/{c.GetType().Name}/{d.GetType().Name}/{e.GetType().Name}/{f.GetType().Name}/{g.GetType().Name}/{h.GetType().Name}";
      }
    }
  `), 'Int64/Char/UInt32/Double/Int32/Int32/Int32/Int32');
});

test('DefaultIfEmpty boxes structs once and reads a live source on each enumeration', async () => {
  assert.equal(await run(`
    using System;
    using System.Collections.Generic;
    using System.Linq;
    public class C {
      struct Pair { public int N; }
      public static string Run() {
        var rows = new List<object>();
        var original = new Pair { N = 7 };
        var q = rows.DefaultIfEmpty(original);
        object box = new Pair { N = 3 };
        var staticFallback = Enumerable.FirstOrDefault(rows, box);
        var single = rows.SingleOrDefault(x => false, original);
        original.N = 9;
        var a = q.First();
        var b = q.First();
        rows.Add(42U);
        var present = q.First();
        return $"{((Pair)a).N}/{((Pair)single).N}/{object.ReferenceEquals(a, b)}/{object.ReferenceEquals(staticFallback, box)}/{present is uint}";
      }
    }
  `), '7/7/True/True/True');
});

test('OrDefault rejects null predicates but accepts a typed null fallback', async () => {
  assert.equal(await run(`
    using System;
    using System.Linq;
    public class C {
      public static string Run() {
        int[] src = {1}; int hits = 0;
        Func<int, bool> test = null;
        try { src.FirstOrDefault(test); } catch (ArgumentNullException) { hits++; }
        try { Enumerable.LastOrDefault(src, test, 2); } catch (ArgumentNullException) { hits++; }
        try { src.SingleOrDefault(test, 2); } catch (ArgumentNullException) { hits++; }
        string[] text = {};
        var one = text.FirstOrDefault((string)null);
        return $"{hits}/{one==null}";
      }
    }
  `), '3/True');
});

test('typed delegates are defaults unless the argument is a predicate over the source element', async () => {
  assert.equal(await run(`
    using System;
    using System.Linq;
    public class C {
      public static string Run() {
        Func<int, bool>[] empty = {};
        int calls = 0;
        Func<int, bool> fallback = n => { calls++; return n > 0; };
        Func<int, bool>[] one = { n => n == 7 };
        var a = empty.FirstOrDefault(fallback);
        var b = Enumerable.LastOrDefault(empty, fallback);
        var c = one.SingleOrDefault(fallback);
        var d = one.FirstOrDefault(f => f(7));
        var e = one.LastOrDefault(f => f(0), fallback);
        var f = empty.SingleOrDefault((Func<int,bool>)null);
        return $"{calls}/{a(1)}/{b(-1)}/{c(8)}/{d(7)}/{e(2)}/{f==null}/{calls}";
      }
    }
  `), '0/True/False/False/True/True/True/3');
});

test('object defaults distinguish a boxed predicate from a Func<object, bool> predicate', async () => {
  assert.equal(await run(`
    using System;
    using System.Linq;
    public class C {
      public static string Run() {
        object[] empty = {};
        object[] one = { "text" };
        Func<int,bool> other = n => n > 0;
        Func<object,bool> pred = x => x is string;
        object obj = pred;
        var a = empty.FirstOrDefault(other);
        var b = empty.LastOrDefault(obj);
        var c = empty.SingleOrDefault(pred);
        var d = one.FirstOrDefault(pred);
        return $"{object.ReferenceEquals(a,other)}/{object.ReferenceEquals(b,obj)}/{c == null}/{d}";
      }
    }
  `), 'True/True/True/text');
});

test('direct lambdas use delegate element signatures without evaluating candidate predicates', async () => {
  assert.equal(await run(`
    using System;
    using System.Linq;
    public class C {
      public static string Run() {
        Func<int,int>[] empty = {};
        Func<string>[] blank = {};
        Func<int,bool>[] rows = { x => x > 0 };
        var a = empty.SingleOrDefault(x => x * 2);
        var b = blank.FirstOrDefault(() => "none");
        var c = rows.LastOrDefault(x => x > 4);
        var d = rows.SingleOrDefault(x => x(2));
        return $"{a(7)}/{b()}/{c(1)}/{d(0)}";
      }
    }
  `), '14/none/True/False');
});

test('static method groups can supply a default or filter a delegate sequence', async () => {
  assert.equal(await run(`
    using System;
    using System.Linq;
    public class C {
      static int Twice(int x) => x*2;
      static bool Test(Func<int,int> x) => x(2)==4;
      public static string Run() {
        Func<int,int>[] empty = {};
        Func<int,int>[] one = { Twice };
        var a = empty.LastOrDefault(Twice);
        var b = one.FirstOrDefault(Test);
        var c = empty.SingleOrDefault((int n) => n + 4);
        return $"{a(3)}/{b(7)}/{c(5)}";
      }
    }
  `), '6/14/9');
});
