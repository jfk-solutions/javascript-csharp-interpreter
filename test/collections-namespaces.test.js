import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const create = source => new CSharpInterpreter().createAsync(source);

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
