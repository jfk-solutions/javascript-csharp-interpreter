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
