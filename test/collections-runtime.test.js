import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('queue and concurrent out variables retain declared types even when empty',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Collections.Concurrent;
    class Probe {
      static string Name<T>(T value) => typeof(T).Name;
      public string QueueTypes() {
        var q = new Queue<long>();
        q.Enqueue(1L);
        q.TryPeek(out var peek);
        q.TryDequeue(out var first);
        q.TryDequeue(out var missing);
        var jobs = new ConcurrentQueue<uint>();
        jobs.Enqueue(2U);
        jobs.TryDequeue(out var second);
        var waiting = new BlockingCollection<ulong>();
        waiting.Add(3UL);
        waiting.TryTake(out var task);
        waiting.TryTake(out var none);
        return Name(peek)+"/"+Name(first)+"/"+Name(missing)+"/"+Name(second)+"/"+Name(task)+"/"+Name(none);
      }
      public string MapTypes() {
        var map = new ConcurrentDictionary<int,long>();
        map.TryAdd(1,1L);
        map.TryRemove(1,out var got);
        map.TryRemove(1,out var missing);
        return Name(got)+"/"+Name(missing)+"/"+missing;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('QueueTypes'),'Int64/Int64/Int64/UInt32/UInt64/UInt64');
  assert.equal(instance.invoke('MapTypes'),'Int64/Int64/0');
});

test('concurrent queues, blocking collections and dictionaries retain each object box',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Concurrent;
    class Probe {
      static string Name<T>(T value) => typeof(T).Name;
      public string Run() {
        var jobs = new ConcurrentQueue<object>();
        jobs.Enqueue(2U);
        jobs.Enqueue(1L);
        jobs.TryDequeue(out var one);
        jobs.TryDequeue(out var two);
        var waiting = new BlockingCollection<object>();
        waiting.Add(3UL);
        waiting.TryTake(out var task);
        var map = new ConcurrentDictionary<int,object>();
        map.TryAdd(1,4L);
        map.TryRemove(1,out var item);
        map[1] = 4U;
        map.TryRemove(1,out var fromIndex);
        return Name(one)+"/"+one.GetType().Name+"/"+two.GetType().Name+"/"+task.GetType().Name+
          "/"+item.GetType().Name+"/"+fromIndex.GetType().Name;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),'Object/UInt32/Int64/UInt64/Int64/UInt32');
});

test('Stack Pop and Peek raise catchable InvalidOperationException on empty stacks',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Probe {
      public int Run() {
        var s = new Stack<string>();
        int n = 0;
        try { s.Pop(); } catch(InvalidOperationException) {n++;}
        try { s.Peek(); } catch(InvalidOperationException) {n++;}
        return n;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),2);
});

test('Dictionary TryAdd, Remove(out) and defaults honor the key comparer and value type', async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Report {
      string Name<T>(T value) => typeof(T).Name;
      bool Run() {
        var d = new Dictionary<string,long>(StringComparer.OrdinalIgnoreCase);
        if (!d.TryAdd("Key",4L) || d.TryAdd("KEY",5L)) return false;
        if (!d.ContainsValue(4L) || d.ContainsValue(5L)) return false;
        if (Name(d.GetValueOrDefault("KEY")) != "Int64") return false;
        if (!d.Remove("key",out long original) || original != 4L) return false;
        if (d.Remove("key",out original) || original != 0L) return false;
        if (d.GetValueOrDefault("missing",7L) != 7L) return false;
        return d.Count == 0 && CollectionExtensions.GetValueOrDefault(d,"missing") == 0L;
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),true);
});

test('HashSet relations ignore duplicates and preserve the original representative', async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Report {
      bool Run() {
        var s = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "A","B" };
        var same = new[] { "b","B","a" };
        if (!s.SetEquals(same) || s.IsProperSubsetOf(same) || s.IsProperSupersetOf(same)) return false;
        if (!s.IsSubsetOf(same) || !s.IsSupersetOf(same)) return false;
        if (!s.IsProperSubsetOf(new[] { "a","b","C" }) || !s.IsProperSupersetOf(new[] {"a","A"})) return false;
        if (!s.Overlaps(new[] {"z","a"}) || s.Overlaps(new[] {"x","y"})) return false;
        if (!s.TryGetValue("a",out var found) || found != "A") return false;
        if (s.TryGetValue("missing",out found) || found != null) return false;
        s.UnionWith(new[] { "b","C","c" });
        s.SymmetricExceptWith(new[] { "a","A","D","d" });
        if (!s.SetEquals(new[] { "b","c","d" })) return false;
        if (!s.TryGetValue("d",out found) || found != "D") return false;
        s.SymmetricExceptWith(s);
        return s.Count == 0 && s.IsSubsetOf(s) && !s.IsProperSupersetOf(s);
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),true);
});

test('HashSet operations use script comparers, stop early and copy only requested entries', async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class LastDigit : IEqualityComparer<int> {
      public int GetHashCode(int value) => 0;
      public bool Equals(int a,int b) => a%10 == b%10;
    }
    class Report {
      int reads;
      IEnumerable<int> Stream() { while (true) { reads++; yield return 21; } }
      bool Run() {
        var s = new HashSet<int>(new LastDigit()) { 1 };
        if (!s.IsSubsetOf(Stream()) || !s.Overlaps(Stream()) || reads != 2) return false;
        s.UnionWith(new[] {11,12,13});
        s.SymmetricExceptWith(new[] {2,22,4,14});
        if (!s.SetEquals(new[] {11,3,14})) return false;
        int[] output = new int[3];
        s.CopyTo(output,1,1);
        if (output[0] != 0 || !s.Contains(output[1]) || output[2] != 0) return false;
        if (s.RemoveWhere(n => n > 1) != 2) return false;
        return s.TryGetValue(31,out int actual) && actual == 1
          && !s.TryGetValue(32,out actual) && actual == 0;
      }
      bool Infinite() => new HashSet<int>{2}.SetEquals(StreamOfTwos());
      IEnumerable<int> StreamOfTwos() { while (true) yield return 2; }
    }`,'Report');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),true);
  assert.throws(()=>app.invoke('Infinite'),/Step limit/);
});

test('KeyValuePair factories and constructors feed immutable dictionaries directly', async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Report {
      string Name<T>(T value) => typeof(T).Name;
      string Run() {
        var first = KeyValuePair.Create("alpha",1L);
        var second = new KeyValuePair<string,long>("beta",2L);
        var map = ImmutableDictionary.CreateRange(new[] { first, second, KeyValuePair.Create<string,long>("gamma",3) });
        return $"{first.Key} {Name(first.Value)} {Name(map["gamma"])} {map.Count} {map["beta"]} {map.GetValueOrDefault("missing")}";
      }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'alpha Int64 Int64 3 2 0');
});

test('KeyValuePair defaults, explicit type arguments and typed out arguments', async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Report {
      string Run() {
        var empty = default(KeyValuePair<int,bool>);
        var zero = new KeyValuePair<int,bool>();
        var pairs = new KeyValuePair<int,bool>[1];
        var pair = KeyValuePair.Create<string,int>("label",42);
        pair.Deconstruct(out string name,out int number);
        return $"{empty.Equals(zero)} {pairs[0].ToString()} {name} {number} {pair.ToString()}";
      }
      void Write() { var pair = KeyValuePair.Create(1,2); pair.Key = 3; }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'True [0, False] label 42 [label, 42]');
  assert.throws(()=>app.invoke('Write'),/assignment|read.only/i);
});

test('KeyValuePair stores and returns struct copies and retains class identity', async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    struct Counter { public int Value; }
    class Key { public int Id; }
    class Report {
      int Run() {
        var counter = new Counter { Value = 4 };
        var key = new Key { Id = 1 };
        var pair = KeyValuePair.Create(key,counter);
        counter.Value++;
        var other = pair.Value;
        other.Value++;
        key.Id = 7;
        return pair.Key.Id * 10 + pair.Value.Value;
      }
    }`,'Report');
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),74);
});

test('immutable ranges retain typed defaults and deconstruct only registered pairs', async t=>{
  const fake = {get Key(){ assert.fail('Read foreign Key'); },get Value(){ assert.fail('Read foreign Value'); }};
  const app = await new CSharpInterpreter({globals:{fake}}).createAsync(`
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Report {
      string Name<T>(T value) => typeof(T).Name;
      string Run() {
        var empty = ImmutableDictionary.CreateRange(new KeyValuePair<string,int>[0]);
        var pair = KeyValuePair.Create("alpha",2L);
        var (key,value) = pair;
        var entries = ImmutableDictionary.CreateRange(new[] { pair });
        entries.TryGetValue("unknown",out long missing);
        string text = $"{pair} {Name(value)} {missing} {empty.GetValueOrDefault("other")}";
        foreach (var (k,v) in entries) text += $" {k} {Name(v)}";
        return text;
      }
      void Reject() { var (key,value) = fake; }
    }`);
  t.after(()=>app.dispose());
  assert.equal(app.invoke('Run'),'[alpha, 2] Int64 0 0 alpha Int64');
  assert.throws(()=>app.invoke('Reject'),/Expected tuple/);
});

test('async namespace loading composes with synchronous callbacks and out arguments', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    using System.Text;
    class Report {
      string Run() {
        var ids = new Dictionary<int, string>();
        ids.Add(3, "id");
        var samples = new List<int> { 2, 4, 6 };
        var labels = samples.Where(x => x > 2).Select((x, i) => x + i).ToList();
        var output = new StringBuilder();
        if (ids.TryGetValue(3, out var label))
          output.AppendFormat("{0}={1}", label, labels.Sum());
        return output.ToString();
      }
    }`);
  assert.equal(script.invoke('Run'), 'id=11');
});

test('synchronous Array operations work on rectangular arrays', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Grid {
      int Read() {
        int[,] cells = new int[2,3];
        cells[1,2] = 9;
        var copy = new int[2,3];
        Array.Copy(cells, copy, cells.Length);
        return copy.GetLength(1) + copy[1,2];
      }
    }`);
  assert.equal(script.invoke('Read'), 12);
});

test('typed collection expressions keep their collection operations', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Selection {
      int Count() {
        List<int> values = [1, 2, 2];
        values.Add(4);
        HashSet<int> unique = [..values, 4];
        unique.Add(5);
        return values.Count * 10 + unique.Count;
      }
    }`);
  assert.equal(script.invoke('Count'), 44);
});

test('array resizing replaces the reference and preserves typed default elements', () => {
  const instance = new CSharpInterpreter().create(`
    using System;
    class Arrays {
      int[] Run() {
        var data = new int[] { 4, 8 };
        var old = data;
        Array.Resize(ref data, 4);
        var copy = (int[])data.Clone();
        copy[0] = 2;
        var part = new ArraySegment<int>(copy, 1, 2);
        return new int[] { data[0], old.Length, data[3], part.Array[0],
          Array.IndexOf(data, 8), Array.ConvertAll(data, n => n * 2)[1],
          Array.Exists(copy, n => n == 4) ? 1 : 0 };
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [4, 2, 0, 2, 1, 16, 0]);
});

test('comparers, sorted maps and stacks maintain key and enumeration semantics', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    using System.Linq;
    class Tables {
      string Run() {
        var labels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        labels.Add("Tag", "low");
        labels["TAG"] = "high";
        var sorted = new SortedList<int, string>();
        sorted.Add(2, labels.GetValueOrDefault("tag"));
        sorted.Add(1, labels.Keys.First());
        var stack = new Stack<string>(sorted.Values);
        stack.Push("top");
        return stack.Pop() + ":" + stack.Pop() + ":" + stack.Peek() + ":" + stack.Count;
      }
      string Names() {
        var tags = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        tags.Add("One");
        tags.Add("two");
        tags.Add("TWO");
        tags.Add("three");
        tags.IntersectWith(new string[] { "ONE", "TWO" });
        tags.ExceptWith(new string[] { "one" });
        return tags.First();
      }
    }`);
  assert.equal(instance.invoke('Run'), 'top:high:Tag:1');
  assert.equal(instance.invoke('Names'), 'two');
});

test('list predicates, projections, sorting and live read-only views', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    class Lists {
      int[] Run() {
        var list = new List<int> { 4, 1, 8, 3 };
        var view = list.AsReadOnly();
        list.Sort();
        list.RemoveRange(1, 1);
        list.RemoveAll(x => x > 6);
        var all = list.FindAll(x => x > 0).ConvertAll(x => x * 2);
        var output = new int[4];
        all.CopyTo(output, 1);
        if (all.Exists(n => n == 8) && list.TrueForAll(n => n > 0)) output[0] = view.Count;
        output[3] = view[0];
        return output;
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [2, 2, 8, 1]);
});

test('lazy filters preserve iterator cleanup and never pull beyond Take', async () => {
  const script = await new CSharpInterpreter({maxSteps: 1000}).createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Probe {
      int visits;
      int closed;
      IEnumerable<int> Generate() {
        try {
          while (true) yield return ++visits;
        } finally { closed++; }
      }
      IEnumerable<int> Read() => Generate().Where(n => n % 2 == 0).Select(n => n * 10);
      int State() => visits * 10 + closed;
      int[] Run() => Read().Take(2).ToArray();
      int[] Short() => Enumerable.Range(1, 100000000).Take(2).ToArray();
    }`);
  assert.deepEqual(script.invoke('Short'), [1, 2]);
  const lazy = script.invoke('Read');
  assert.equal(script.invoke('State'), 0);
  const enumerator = lazy.GetEnumerator();
  assert.ok(enumerator.MoveNext());
  assert.equal(enumerator.Current, 20);
  enumerator.Dispose();
  assert.equal(script.invoke('State'), 21);
  assert.deepEqual(script.invoke('Run'), [40, 60]);
  assert.equal(script.invoke('State'), 62);
  script.dispose();
  assert.throws(() => lazy.GetEnumerator().MoveNext(), /disposed/);
});
