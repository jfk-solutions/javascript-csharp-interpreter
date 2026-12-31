import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const create = source => new CSharpInterpreter().createAsync(source);

test('ImmutableArray and LINQ preserve element types regardless of using order', async () => {
  for (const names of [['Linq','Collections.Immutable'],['Collections.Immutable','Linq']]) {
    const example = await create(`
      using System.${names[0]};
      using System.${names[1]};
      class Example {
        long[] Empty() => ImmutableArray<long>.Empty.ToArray();
        long[] Source() => ImmutableArray.Create<long>(1).Select(n => n).ToArray();
        long[] Target() => new[]{1L,2L}.Where(n => n > 1).ToImmutableArray().ToArray();
        string Box() => ImmutableArray.Create<object>(1L,1U).ToArray()[1].GetType().Name;
      }`);
    for (const method of ['Empty','Source','Target'])
      assert.equal(example.invoke(method)[Symbol.for('csharp.arrayType')],'long[]');
    assert.equal(example.invoke('Box'),'UInt32');
  }
});

test('ImmutableArray builders isolate snapshots and enforce MoveToImmutable capacity', async () => {
  const instance = await create(`
    using System;
    using System.Collections.Immutable;
    class Example {
      string Run() {
        var b = ImmutableArray.CreateBuilder<int>(3);
        b.Add(1);
        b.Add(2);
        var snapshot = b.ToImmutable();
        try { b.MoveToImmutable(); return "unexpected"; }
        catch (InvalidOperationException) {}
        b[0] = 9;
        b.Add(3);
        int sum = 0;
        foreach (var x in b) sum += x;
        var moved = b.MoveToImmutable();
        var c = snapshot.ToBuilder();
        c.Count = 3;
        c[1] = 8;
        var drained = c.DrainToImmutable();
        return snapshot[0] + "/" + moved[0] + "/" + b.Count + "/" + b.Capacity +
          "/" + sum + "/" + drained[1] + "/" + drained[2] + "/" + c.Count;
      }
      string Boxes() {
        var b = ImmutableArray.CreateBuilder<object>();
        b.Add(1L);
        b.Add(2U);
        var result = b.ToImmutable().ToBuilder().ToImmutable();
        return result[0].GetType().Name + "/" + result[1].GetType().Name;
      }
    }`);
  assert.equal(instance.invoke('Run'), '1/9/0/0/14/8/0/0');
  assert.equal(instance.invoke('Boxes'), 'Int64/UInt32');
});

test('ImmutableArray factories and typed collection expressions isolate edits from source and copies', async () => {
  const instance = await create(`
    using System;
    using System.Collections.Immutable;
    class Example {
      string Run() {
        int[] source = [3,1,2];
        var a = ImmutableArray.CreateRange(source);
        source[0] = 100;
        var b = a.SetItem(0,7).Insert(1,8).InsertRange(0,new[]{9,10}).Add(3).AddRange(new[]{4,5});
        var c = b.RemoveAt(0).RemoveRange(0,2).Replace(8,0).Remove(5);
        int[] copy = c.ToArray();
        copy[0] = 100;
        return a[0] + "/" + b.Length + "/" + string.Join(",",c.ToArray()) + "/" +
          c.IndexOf(2) + "/" + c.Add(2).LastIndexOf(2) + "/" + c.Contains(9) + "/" + c.Slice(2,2)[1];
      }
      bool Defaults() {
        ImmutableArray<int> normal = [1,2,3];
        ImmutableArray<int> empty = [];
        ImmutableArray<int> missing = default;
        return missing.IsDefault && missing.IsDefaultOrEmpty && !empty.IsDefault && empty.IsEmpty &&
          normal.Clear().IsEmpty && !normal.IsEmpty && normal.Length == 3 && normal[0] == 1;
      }
      long[] Range() => ImmutableArray.Create(new long[]{3,4,5},1,2).ToArray();
      int[] Project() => ImmutableArray.CreateRange(new[]{2,3,2}, n => n * 2).RemoveRange(new[]{4}).ToArray();
      string Boxes() {
        var a = ImmutableArray.Create<object>(1,1L,1U).Remove(1L);
        return a[0].GetType().Name + "/" + a[1].GetType().Name + "/" + a.IndexOf(1L);
      }
      bool Bounds() {
        var a = ImmutableArray.Create(1,2);
        try { a.RemoveRange(1,2); } catch (ArgumentOutOfRangeException) {
          try { return a[2] == 0; } catch (IndexOutOfRangeException) { return true; }
        }
        return false;
      }
      void Write() { var a = ImmutableArray.Create(1,2); a[0] = 5; }
    }`);
  assert.equal(instance.invoke('Run'), '3/9/0,1,2,3,4/2/5/False/3');
  assert.equal(instance.invoke('Defaults'), true);
  assert.deepEqual(instance.invoke('Range'), [4,5]);
  assert.deepEqual(instance.invoke('Project'), [6,4]);
  assert.equal(instance.invoke('Boxes'), 'Int32/UInt32/-1');
  assert.equal(instance.invoke('Bounds'), true);
  assert.throws(() => instance.invoke('Write'), /read.only|assign|writ/i);
});

test('ImmutableArray snapshots struct elements and bounds enumeration costs', async () => {
  const instance = await new CSharpInterpreter({maxSteps:300}).createAsync(`
    using System.Collections.Immutable;
    struct Cell { public int Value; }
    class Example {
      int Copy() {
        var cell = new Cell {Value=7};
        var a = new Cell[]{cell}.ToImmutableArray();
        cell.Value++;
        var b = a[0];
        b.Value++;
        var c = a.ToArray();
        c[0].Value++;
        int result = 0;
        foreach (var item in a) result += item.Value;
        return result;
      }
      int Scan(int[] items) => ImmutableArray.CreateRange(items).Length;
    }`, 'Example');
  assert.equal(instance.invoke('Copy'), 7);
  assert.throws(() => instance.invoke('Scan',Array(400).fill(1)), /Step limit/);
});

test('empty collection assignments construct a fresh concurrent queue with typed out parameters',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Concurrent;
    class Job { public int Id; }
    class Work {
      private ConcurrentQueue<Job> jobs;
      public int Run() {
        jobs = [];
        if (jobs.TryDequeue(out Job missing) || missing != null) return -1;
        jobs.Enqueue(new Job {Id=17});
        if (!jobs.TryDequeue(out Job first)) return -2;
        jobs.Enqueue(first);
        var old = jobs;
        jobs = [];
        return old.Count == 1 && jobs.Count == 0 ? first.Id : -3;
      }
    }`,'Work');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),17);
});

test('empty collection targets include aliases, dictionary initializers and queue returns',async t=>{
  const instance = await create(`
    using System.Collections.Generic;
    using Jobs = System.Collections.Concurrent.ConcurrentQueue<int>;
    class Work {
      Dictionary<string,int> values = [];
      Jobs NewQueue() => [];
      int Run() {
        var jobs = NewQueue();
        jobs.Enqueue(12);
        jobs.TryDequeue(out int first);
        values.Add("answer",first);
        Queue<int> fifo = [];
        fifo.Enqueue(values["answer"]);
        return fifo.Dequeue();
      }
    }`);
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Run'),12);
});

test('in-memory queues and unbounded collection remove one item at a time', async () => {
  const instance = await create(`
    using System.Collections.Concurrent;
    class Work {
      int[] Run() {
        var q = new ConcurrentQueue<int>();
        q.Enqueue(5);
        q.Enqueue(9);
        q.TryDequeue(out var first);
        var jobs = new BlockingCollection<int>();
        jobs.Add(4);
        jobs.TryTake(out var task);
        return new int[] { first, q.Count, task, jobs.TryTake(out var empty) ? 1 : 0 };
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [5, 1, 4, 0]);
});

test('concurrent dictionary preserves existing values and reports removed values', async () => {
  const instance = await create(`
    using System.Collections.Concurrent;
    class Work {
      int[] Run() {
        var items = new ConcurrentDictionary<string,int>();
        items.TryAdd("a", 9);
        bool duplicate = items.TryAdd("a", 4);
        items["b"] = items["a"] * 2;
        items.TryRemove("a", out var previous);
        return new int[] {duplicate ? 1 : 0, items["b"], previous, items.Count};
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [0, 18, 9, 1]);
});

test('immutable dictionary factories copy source and reject indexer writes', async () => {
  const instance = await create(`
    using System.Collections.Generic;
    using System.Collections.Immutable;
    class Table {
      int[] Run() {
        var entries = new Dictionary<string, int>();
        entries.Add("one", 1);
        var copy = ImmutableDictionary.CreateRange<string,int>(entries);
        entries["one"] = 2;
        var second = entries.ToImmutableDictionary();
        entries.Clear();
        return new int[] { copy["one"], second.GetValueOrDefault("one"),
          ImmutableDictionary.GetValueOrDefault(copy, "other"), second.Count,
          CollectionExtensions.GetValueOrDefault(entries, "one", 3) };
      }
      void Mutate() {
        var table = new Dictionary<string,int>().ToImmutableDictionary();
        table["a"] = 44;
      }
    }`);
  assert.deepEqual(instance.invoke('Run'), [1, 2, 0, 1, 3]);
  assert.throws(() => instance.invoke('Mutate'), /assignment|read-only/i);
});

test('name-value collections combine repeated keys and preserve insertion order', async () => {
  const instance = await create(`
    using System.Collections.Specialized;
    class Parameters {
      string Run() {
        var values = new NameValueCollection();
        values.Add("Name", "One");
        values.Add("NAME", "Two");
        values["Next"] = "Three";
        return values.AllKeys[0] + ":" + values["name"] + ":" + values[1] + ":" + values.Count;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'Name:One,Two:Three:2');
});

test('ArrayList accepts mixed item types and returns inserted index', async () => {
  const instance = await create(`
    using System.Collections;
    class Items {
      string Run() {
        var items = new ArrayList();
        items.Add(42);
        int index = items.Add("ok");
        return items[index] + ":" + items.Count;
      }
    }`);
  assert.equal(instance.invoke('Run'), 'ok:2');
});
