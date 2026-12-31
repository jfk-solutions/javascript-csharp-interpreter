import test from 'node:test';
import assert from 'node:assert/strict';
import { library, loadNamespaces } from '../src/clr/index.js';
import { CSharpInterpreter, createReference } from '../src/index.js';

const tick = () => {};
const imports = ['System.Collections.Generic', 'System.Linq', 'System.Text'];
const modules = await loadNamespaces({usings: imports.map(name => ({ name }))}, '');
const runtime = library({ tick, isType: (value, type) => typeof value === type }, modules);
const get = (value, key) => runtime.member(value, key).get();
const call = (value, key, ...args) => runtime.member(value, key, {call: true}).get()(...args);

test('list insertion, indexing, callbacks and materialization copy struct storage', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    struct Point { public int X; public void Move() { X++; } }
    class Run {
      int[] Compare() {
        var point = new Point { X = 1 };
        var values = new List<Point>();
        values.Add(point);
        point.X = 2;
        values.Insert(0, point);
        point.X = 3;
        values.AddRange(new Point[] { point });
        values[0] = point;
        point.X = 4;
        values[0].Move();
        values.ForEach(p => p.Move());
        var copy = values.ToArray();
        copy[1].Move();
        var projected = values.Where(p => p.X > 0).ToList();
        projected[0].Move();
        return new int[] { point.X, values[0].X, values[1].X, values[2].X,
          copy[1].X, values.IndexOf(new Point { X = 1 }) };
      }
    }`, 'Run');
  assert.deepEqual(instance.invoke('Compare'), [4, 3, 1, 3, 2, 1]);
});

test('generic and concurrent queues and stacks isolate structs on insertion and peek', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Collections.Concurrent;
    struct Count { public int N; public void Bump() { N++; } }
    class Run {
      int[] Compare() {
        var item = new Count { N = 5 };
        var queue = new Queue<Count>();
        var stack = new Stack<Count>();
        var jobs = new ConcurrentQueue<Count>();
        queue.Enqueue(item);
        stack.Push(item);
        jobs.Enqueue(item);
        item.N = 7;
        queue.Enqueue(item);
        stack.Push(item);
        item.N = 10;
        queue.Peek().Bump();
        stack.Peek().Bump();
        jobs.TryDequeue(out var first);
        return new int[] { queue.Dequeue().N, queue.Dequeue().N, stack.Pop().N, stack.Pop().N, first.N };
      }
    }`, 'Run');
  assert.deepEqual(instance.invoke('Compare'), [5, 7, 7, 5, 5]);
});

test('struct keys compare by stored fields and dictionary values are copied', async () => {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    struct Point { public int X; public void Move() { X++; } }
    struct Cell { public Point Position; }
    class Run {
      int[] Compare() {
        var point = new Point { X = 1 };
        var key = new Cell { Position = point };
        var set = new HashSet<Cell>();
        var table = new Dictionary<Cell, Point>();
        set.Add(key);
        table.Add(key, point);
        key.Position = new Point { X = 4 };
        point.X = 7;
        var first = new Cell { Position = new Point { X = 1 } };
        table[first].Move();
        table.TryGetValue(first, out var output);
        output.X++;
        table[key] = point;
        point.X++;
        return new int[] { table[first].X, output.X, table[key].X, table.Count,
          set.Contains(first) ? 1 : 0, set.Contains(key) ? 1 : 0, set.Remove(first) ? 1 : 0 };
      }
    }`, 'Run');
  assert.deepEqual(instance.invoke('Compare'), [1, 2, 7, 2, 1, 0, 1]);
});

test('collections retain identity of script classes and opaque host values', async () => {
  const host = { Name: 'host' };
  const instance = await new CSharpInterpreter({globals: { Host: host }}).createAsync(`
    using System.Collections.Generic;
    class Box { public int N; }
    class Run {
      object Identity() {
        var values = new List<Box>();
        var box = new Box();
        values.Add(box);
        values[0].N = 9;
        var map = new Dictionary<Box, object>();
        map[box] = Host;
        var queue = new Queue<object>();
        queue.Enqueue(map[values[0]]);
        return box.N == 9 ? queue.Peek() : null;
      }
    }`, 'Run');
  assert.equal(instance.invoke('Identity'), host);
});

test('List, Dictionary and HashSet support instance methods and out parameters', () => {
  const values = runtime.classes.List([2, 4]);
  call(values, 'AddRange', values);
  call(values, 'RemoveAt', 2);
  assert.deepEqual(values, [2, 4, 4]);
  assert.equal(get(values, 'Count'), 3);
  assert.equal(call(values, 'Count', n => n === 4), 2);
  const map = runtime.classes.Dictionary();
  call(map, 'Add', 'key', 4);
  assert.throws(() => call(map, 'Add', 'key', 1), /Duplicate/);
  const output = createReference('object');
  assert.equal(call(map, 'TryGetValue', 'key', output), true);
  assert.equal(output.get(), 4);
  assert.equal(call(map, 'TryGetValue', 'absent', output), false);
  assert.equal(output.get(), null);
  const set = runtime.classes.HashSet(values);
  assert.equal(call(set, 'Add', 2), false);
  assert.equal(call(set, 'Add', 9), true);
  assert.equal(get(set, 'Count'), 3);
});

test('Array preserves row-major order, checks bounds and copies overlapping slices', () => {
  const matrix = [[0, 1], [2, 3]];
  Object.defineProperty(matrix, Symbol.for('csharp.dimensions'), {value: [2, 2]});
  assert.equal(get(matrix, 'Rank'), 2);
  assert.equal(get(matrix, 'Length'), 4);
  assert.equal(call(matrix, 'GetLength', 1), 2);
  call(matrix, 'SetValue', 10, [0, 1]);
  assert.equal(call(matrix, 'GetValue', 0, 1), 10);
  runtime.globals.Array.Copy(matrix, 0, matrix, 1, 3);
  assert.deepEqual(matrix, [[0, 0], [10, 2]]);
  assert.throws(() => call(matrix, 'SetValue', 2, 'constructor'), RangeError);
  const bytes = new Uint8Array(2);
  runtime.globals.Buffer.BlockCopy([1, 2, 3], 1, bytes, 0, 2);
  assert.deepEqual([...bytes], [2, 3]);
  assert.throws(() => runtime.globals.Array.Copy([1], [], 1), RangeError);
});

test('LINQ projects and groups sequences, with explicit method lookup', () => {
  const input = runtime.globals.Enumerable.Range(1, 4);
  const indexed = call(input, 'Select', (item, i) => item + i);
  assert.deepEqual([...indexed], [1, 3, 5, 7]);
  const groups = call(indexed, 'GroupBy', i => i % 4);
  assert.deepEqual([...groups].map(g => g.Key), [1, 3]);
  assert.deepEqual([...call(groups, 'Select', g => call(g, 'Average'))], [3, 5]);
  assert.deepEqual([...call(input, 'Except', [1, 4])], [2, 3]);
  assert.deepEqual([...call(input, 'Join', [4, 3], x => x, x => x, (x, y) => x + y)], [6, 8]);
  const sorted = call(input, 'OrderBy', i => i % 2);
  assert.deepEqual([...call(sorted, 'ThenByDescending', i => i)], [4, 2, 3, 1]);
  assert.deepEqual([...runtime.member(['x', 2, null], 'OfType', {types: ['string']}).get()()], ['x']);
  assert.equal(runtime.member(input, 'constructor'), undefined);
  assert.equal(runtime.member(input, 'push'), undefined);
  assert.equal(runtime.member({[Symbol.iterator]() { throw Error(); }}, 'Select'), undefined);
});

test('UTF8 and ASCII decoding and bounded StringBuilder', () => {
  const { UTF8, ASCII } = runtime.globals.System.Text.Encoding;
  const bytes = UTF8.GetBytes('XGrüße');
  assert.equal(UTF8.GetString(bytes, 1, bytes.length - 1), 'Grüße');
  assert.equal(ASCII.GetString([65, 200]), 'A?');
  const buffer = runtime.classes.StringBuilder(16);
  buffer.AppendFormat('{0}{1:X2}{0}', '"', 12).Append(';');
  assert.equal(buffer.ToString(), '"0C";');
  buffer.Length = 2;
  assert.equal(buffer.ToString(), '"0');
  assert.throws(() => { buffer.Length = 1048577; }, RangeError);
});

test('sequence methods share execution limits with the interpreter', () => {
  let remaining = 20;
  const limited = library({tick() { if (--remaining < 0) throw Error('Step limit'); }}, modules);
  const many = limited.globals.Enumerable.Repeat(1, 100000000);
  assert.throws(() => Array.from(many), /Step limit/);
});

test('ordered sequences buffer on enumeration, evaluating each sort key once per row', () => {
  const input = [3, 1, 2];
  let visits = 0;
  const ordered = call(input, 'OrderBy', x => { visits++; return x % 2; });
  const sorted = call(ordered, 'ThenByDescending', x => { visits++; return x; });
  assert.equal(visits, 0);
  assert.deepEqual([...sorted], [2, 3, 1]);
  assert.equal(visits, 6);
  input.push(4);
  assert.deepEqual([...sorted], [4, 2, 3, 1]);
  assert.equal(visits, 14);
});

test('key indexes track removal and reject unregistered comparator objects', () => {
  const { Dictionary, HashSet } = runtime.classes;
  const comparer = runtime.globals.StringComparer.OrdinalIgnoreCase;
  const table = Dictionary(comparer);
  call(table, 'Add', 'tag', 1);
  assert.throws(() => call(table, 'Add', 'TAG', 2), /Duplicate/);
  assert.equal(call(table, 'Remove', 'Tag'), true);
  table.set('TAG', 3);
  assert.deepEqual(get(table, 'Keys'), ['TAG']);
  const unique = HashSet(['A', 'a', 'b'], comparer);
  assert.equal(get(unique, 'Count'), 2);
  call(unique, 'Clear');
  call(unique, 'Add', 'a');
  assert.deepEqual([...unique], ['a']);
  const unknown = { get Compare() { assert.fail('Unexpected host member access'); } };
  assert.throws(() => Dictionary(0, unknown), /Unsupported collection comparer/);
});
