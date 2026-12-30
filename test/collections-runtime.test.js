import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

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
