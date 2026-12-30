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
