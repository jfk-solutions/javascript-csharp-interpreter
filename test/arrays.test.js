import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { arrayDimensions, createRectangularArray } from '../src/arrays.js';

test('array and string indexing throw catchable bounds exceptions distinct from slices and lists',async t=>{
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Probe {
      int Bounds() {
        int failures = 0;
        int[] values = {1,2};
        int[,] matrix = new int[1,2];
        var list = new List<int> {1,2};
        var text = "ab";
        try { values[2] = 3; } catch (IndexOutOfRangeException) { failures++; }
        try { _ = values[^3]; } catch (IndexOutOfRangeException) { failures++; }
        try { _ = matrix[1,0]; } catch (IndexOutOfRangeException) { failures++; }
        try { _ = text[^0]; } catch (IndexOutOfRangeException) { failures++; }
        try { _ = text[3..]; } catch (ArgumentOutOfRangeException) { failures++; }
        try { _ = values[2..1]; } catch (ArgumentOutOfRangeException) { failures++; }
        try { _ = list[2]; } catch (ArgumentOutOfRangeException e) {
          if (e.ParamName == "index") failures++;
        }
        return failures;
      }
    }`,'Probe');
  t.after(()=>instance.dispose());
  assert.equal(instance.invoke('Bounds'),7);
});

test('Array.Empty preserves closed element types and typed defaults independently of length', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Example {
      bool Run() {
        var empty = Array.Empty<int>();
        return object.ReferenceEquals(empty,Array.Empty<System.Int32>())
          && !object.ReferenceEquals(empty,Array.Empty<string>())
          && empty.GetType().GetElementType() == typeof(int)
          && Array.Find(empty,n=>true) == 0 && !Array.Find(Array.Empty<bool>(),x=>true)
          && empty.LongLength is long && empty.GetLongLength(0) is long;
      }
    }`);
  assert.equal(script.invoke('Run'),true);
});

test('Array.CreateInstance supports local type descriptors, row-major matrices and zeroed distinct structs', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    struct Cell { public int Value; public Cell() { Value = 9; } }
    class Example {
      bool Run() {
        Array grid = Array.CreateInstance(typeof(ushort),2,3);
        grid.SetValue((ushort)42,1,1);
        if (grid is not ushort[,] || grid.GetValue(1,1) is not ushort n || n != 42) return false;
        var cells = (Cell[])Array.CreateInstanceFromArrayType(typeof(Cell[]),2);
        cells[0].Value++;
        if (cells[0].Value != 1 || cells[1].Value != 0) return false;
        var cube = Array.CreateInstanceFromArrayType(typeof(int[,,]),new[] {2,0,9});
        var matrix = Array.CreateInstance(typeof(string),new[] {3,4},new[] {0,0});
        return cube.Rank == 3 && cube.GetLength(2) == 9 && cube.Length == 0
          && matrix.GetValue(0,0) == null && matrix.Length == 12 && matrix.IsFixedSize
          && !matrix.IsReadOnly && !matrix.IsSynchronized && matrix.SyncRoot == matrix;
      }
    }`,'Example');
  assert.equal(script.invoke('Run'),true);
});

test('array enumerators flatten rectangular cells, reset and retain box metadata', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Example {
      string Run() {
        var values = new object[,] { { 1L, 1U }, { (short)1, "x" } };
        var e = values.GetEnumerator();
        string result = "";
        while (e.MoveNext()) result += e.Current.GetType().Name;
        try { var invalid = e.Current; } catch (InvalidOperationException) { result += "/"; }
        e.Reset();
        values[0,0] = 5;
        if (e.MoveNext()) result += e.Current.GetType().Name;
        return result;
      }
    }`);
  assert.equal(script.invoke('Run'),'Int64UInt32Int16String/Int32');
});

test('Array.AsReadOnly exposes live entries with boxed types and no writable indexer', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Example {
      string Run() {
        var a = new object[] { 1, 1L };
        var view = Array.AsReadOnly(a);
        a[0] = 1U;
        if (view.Count != 2 || view[0] is not uint || view.IndexOf(1L) != 1 || view.Contains(1)) return "type";
        var copied = new object[2];
        view.CopyTo(copied,0);
        if (copied is not [uint,long]) return "copy";
        string names = "";
        foreach (object value in view) names += value.GetType().Name;
        return names;
      }
      void Bad() { var view = Array.AsReadOnly(new int[] {1}); view[0] = 2; }
    }`);
  assert.equal(script.invoke('Run'),'UInt32Int64');
  assert.throws(()=>script.invoke('Bad'),/read-only|writable|assign/i);
});

test('dynamic array construction checks rank, accessor safety, nonzero origins and work limits', () => {
  let touched = false;
  const trap = {get FullName(){ touched=true; return 'int'; }};
  const args = Object.defineProperty([],0,{get(){ touched=true; return 3; }});
  const script = new CSharpInterpreter({globals:{Trap:trap,Lengths:args},maxSteps:100}).create(`
    using System;
    class Example {
      object Forged() => Array.CreateInstance(Trap,2);
      object Length() => Array.CreateInstance(typeof(int),Lengths);
      object Rank() => Array.CreateInstanceFromArrayType(typeof(int[,]),3);
      object Bounds() => Array.CreateInstance(typeof(int),new[] {3},new[] {1});
      object Wide() => Array.CreateInstance(typeof(int),1000,0);
    }`);
  for (const method of ['Forged','Length','Rank','Bounds'])
    assert.throws(()=>script.invoke(method),e=>['ArgumentException','ArgumentOutOfRangeException','NotSupportedException'].includes(e.value?.Name));
  assert.equal(touched,false);
  assert.throws(()=>script.invoke('Wide'),/Step limit/);
});

test('object array writes, reads and fills preserve the boxed type at each position', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Example {
      string Run() {
        object[] a = new object[4];
        object value = 2L;
        Array.Fill(a, value);
        Array.Fill<object>(a, 2U, 1, 2);
        a.SetValue((short)2, 1);
        a.SetValue('x', 3);
        string before = a.GetValue(0).GetType().Name + "/" + a.GetValue(1).GetType().Name
          + "/" + a.GetValue(2).GetType().Name + "/" + a.GetValue(3).GetType().Name;
        Array.Clear(a, 0, 3);
        a.SetValue("x", 3);
        if (a[0] != null || a[1] != null || a[2] != null) return "clear";
        return before + "/" + a.GetValue(3).GetType().Name;
      }
    }`);
  assert.equal(script.invoke('Run'), 'Int64/Int16/UInt32/Char/String');
});

test('object array permutations, resizing and filtering retain equal-valued boxes', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Example {
      bool Run() {
        var a = new object[] { 2, 2L, 2U, 2UL };
        Array.Sort(new[] { 4, 2, 3, 1 }, a);
        if (a is not [ulong, long, uint, int]) return false;
        Array.Reverse(a, 1, 3);
        Array.Resize(ref a, 5);
        var filtered = Array.FindAll(a, x => x != null);
        if (filtered is not [ulong, int, uint, long]) return false;
        if (Array.IndexOf(a, 2U) != 2 || Array.LastIndexOf(a, 2L) != 3) return false;
        if (Array.Find(a, x => x is long) is not long) return false;
        var same = Array.ConvertAll<object,object>(filtered, x => x);
        if (same is not [ulong, int, uint, long]) return false;
        var promoted = Array.ConvertAll<int,object>(new[] { 2 }, x => (long)x);
        if (promoted.GetValue(0) is not long) return false;
        Array.Resize(ref a, 3);
        return a is [ulong, int, uint] && Array.Find(a, x => true) is ulong
          && Array.FindLast(a, x => true) is uint;
      }
    }`);
  assert.equal(script.invoke('Run'), true);
});

test('Array.Copy boxes typed sources and snapshots overlapping rectangular slots', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Example {
      bool Run() {
        var src = new short[,] { { 1, 1 }, { 1, 1 } };
        var a = new object[2, 2];
        Array.Copy(src, a, 4);
        a.SetValue(1L, 0, 1);
        a.SetValue(1UL, 1, 0);
        Array.Copy(a, 0, a, 1, 3);
        var b = (object[,])a.Clone();
        Array.Clear(a);
        return b.GetValue(0, 0) is short && b.GetValue(0, 1) is short
          && b.GetValue(1, 0) is long && b.GetValue(1, 1) is ulong;
      }
    }`);
  assert.equal(script.invoke('Run'), true);
});

test('array searches respect directional windows, empty sequences and typed defaults', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Finder {
      int[] Search() {
        int[] a = { 3, 5, 6, 3, 8, 3 };
        return new int[] {
          Array.Find(a, x => x > 3), Array.FindLast(a, x => x > 3),
          Array.Find(a, x => x > 9), Array.FindLast(new int[0], x => true),
          Array.FindIndex(a, 2, 2, x => x == 3), Array.FindIndex(a, 4, x => x == 3),
          Array.FindLastIndex(a, 4, 2, x => x == 3), Array.FindLastIndex(a, 2, x => x == 3),
          Array.FindLastIndex(new int[0], x => true), Array.LastIndexOf(a, 3, 4, 3)
        };
      }
      int Sum() {
        int sum = 0;
        var matches = Array.FindAll(new int[] { 1, 4, 7, 2 }, x => x > 2);
        Array.ForEach(matches, x => sum += x);
        return Array.TrueForAll(matches, x => x > 2) ? sum : -1;
      }
    }`);
  assert.deepEqual(script.invoke('Search'), [5, 8, 0, 0, 3, 5, 3, 0, -1, 3]);
  assert.equal(script.invoke('Sum'), 11);
});

test('Array.Sort permutes paired ranges, accepts comparisons and uses numeric order', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Sorter {
      int[] Sort() {
        int[] a = { 10, 4, 1, 2 };
        Array.Sort(a);
        Array.Reverse(a, 1, 2);
        return a;
      }
      int[] Pairs() {
        int[] a = { 7, 10, 1, 2, 0 };
        int[] b = { 5, 6, 7, 8, 9 };
        Array.Sort(a, b, 1, 3);
        return b;
      }
      int[] Comparison() {
        int[] a = { 1, 10, 5, 3 };
        Array.Sort(a, (x, y) => y - x);
        return a;
      }
      int[] Search() {
        int[] a = { 1, 2, 4, 10 };
        return new int[] { Array.BinarySearch(a, 4), Array.BinarySearch(a, 3), Array.BinarySearch(a, 1, 2, 1) };
      }
    }`);
  assert.deepEqual(script.invoke('Sort'), [1, 4, 2, 10]);
  assert.deepEqual(script.invoke('Pairs'), [5, 7, 8, 6, 9]);
  assert.deepEqual(script.invoke('Comparison'), [10, 5, 3, 1]);
  assert.deepEqual(script.invoke('Search'), [2, -3, -2]);
});

test('Array.Fill, Clear and CopyTo keep distinct struct slots and matrix bounds', () => {
  const script = new CSharpInterpreter().create(`
    using System;
    class Writer {
      int[] Fill() {
        int[] a = new int[5];
        Array.Fill(a, 4);
        Array.Fill(a, 2, 1, 3);
        Array.Clear(a, 2, 1);
        a.CopyTo(a, 0);
        Array.Reverse(a);
        return a;
      }
      int[] Structs() {
        var a = new Cell[3];
        Array.Fill(a, new Cell { N = 5 });
        a[0].N++;
        var b = new Cell[3];
        a.CopyTo(b, 0);
        Array.Clear(a);
        a[0].N++;
        b[0].N++;
        return new int[] { a[0].N, a[1].N, b[0].N, b[1].N };
      }
      int[] Matrix(int[,] m) {
        Array.Clear(m, 1, 2);
        return new int[] { m.GetLowerBound(0), m.GetUpperBound(1), (int)m.GetLongLength(0) };
      }
    }
    struct Cell { public int N; }`, 'Writer');
  assert.deepEqual(script.invoke('Fill'), [4, 2, 0, 2, 4]);
  assert.deepEqual(script.invoke('Structs'), [1, 0, 7, 5]);
  const m = createRectangularArray('int', [2, 2], [1, 2, 3, 4]);
  assert.deepEqual(script.invoke('Matrix', m), [0, 1, 2]);
  assert.deepEqual(m, [[1, 0], [0, 4]]);
});

test('array sorting accepts script and string comparers without probing host members', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Collections.Generic;
    class Sorter {
      int[] Descending() {
        int[] values = { 1, 4, 2, 5 };
        Array.Sort(values, 0, 3, new DescendingOrder());
        return values;
      }
      int Position() {
        string[] names = { "b", "A", "D" };
        Array.Sort(names, StringComparer.OrdinalIgnoreCase);
        return Array.BinarySearch(names, "B", StringComparer.OrdinalIgnoreCase);
      }
      void Host(object comparer) => Array.Sort(new int[] { 1, 2 }, comparer);
    }
    class DescendingOrder : IComparer<int> {
      public int Compare(int a, int b) => b - a;
    }`, 'Sorter');
  assert.deepEqual(script.invoke('Descending'), [4, 2, 1, 5]);
  assert.equal(script.invoke('Position'), 1);
  const host = { get Compare() { throw new Error('host access'); } };
  assert.throws(() => script.invoke('Host', host), /Expected comparison/);
});

test('array operations reject invalid ranges and charge work against the execution limit', () => {
  const script = new CSharpInterpreter({ maxSteps: 60 }).create(`
    using System;
    class Limits {
      void Bad(int[] a) => Array.Fill(a, 2, 1, 3);
      void Sort(int[] a) => Array.Sort(a);
      void Scan(int[] a) => Array.FindLast(a, n => n > 3);
    }`);
  const a = [3, 2, 1];
  assert.throws(() => script.invoke('Bad', a), /out of range/);
  assert.deepEqual(a, [3, 2, 1]);
  for (const name of ['Sort', 'Scan'])
    assert.throws(() => script.invoke(name, Array(100).fill(1)), /limit/i);
});

test('host matrices keep dimensions, CLR type and writable cells', () => {
  const dims = [2, 3];
  const grid = createRectangularArray('System.Int32', dims, [1, 2, 3, 4, 5, 6]);
  dims[1] = 100;
  assert.deepEqual(grid, [[1, 2, 3], [4, 5, 6]]);
  assert.deepEqual(arrayDimensions(grid), [2, 3]);
  assert.throws(() => { arrayDimensions(grid)[0] = 0; }, TypeError);
  const script = new CSharpInterpreter({ globals: { Grid: grid } }).create(`
    using System;
    class Table {
      int Update() {
        Grid[1, 0] += 5;
        Grid.SetValue(10, 0, 2);
        return Grid[1, 0] + Grid.GetValue(0, 2);
      }
      bool Matches(object value) => value is int[,] && !(value is string[,])
        && !(value is int[]) && !(value is object[,]);
      string Name(Array value) => value.GetType().GetElementType().FullName;
      int Rank(object value) => value.GetType().GetArrayRank();
      int Total() {
        int sum = 0;
        foreach (int n in Grid) sum += n;
        return sum;
      }
    }`);
  assert.equal(script.invoke('Matches', grid), true);
  assert.equal(script.invoke('Name', grid), 'System.Int32');
  assert.equal(script.invoke('Rank', grid), 2);
  assert.equal(script.invoke('Total'), 21);
  assert.equal(script.invoke('Update'), 19);
  assert.deepEqual(grid, [[1, 2, 10], [9, 5, 6]]);
});

test('empty matrices retain all trailing dimensions across the host boundary', () => {
  const script = new CSharpInterpreter().create(`
    class Table {
      int Columns(object[,] data) => data.GetLength(1);
      int Length(object[,] data) => data.Length;
      object[,] Create() => new object[0, 7];
      object Duplicate(object data) => data.Clone();
    }`);
  const empty = createRectangularArray('object', [0, 6]);
  assert.equal(script.invoke('Columns', empty), 6);
  assert.equal(script.invoke('Length', empty), 0);
  assert.deepEqual(arrayDimensions(script.invoke('Duplicate', empty)), [0, 6]);
  assert.deepEqual(arrayDimensions(script.invoke('Create')), [0, 7]);
  assert.deepEqual(arrayDimensions(createRectangularArray('int', [2, 0, 9])), [2, 0, 9]);
});

test('array dimensions and typed defaults distinguish vectors from matrices', () => {
  assert.deepEqual(createRectangularArray('bool', [1, 2]), [[false, false]]);
  assert.deepEqual(createRectangularArray('int', [1, 2]), [[0, 0]]);
  assert.deepEqual(createRectangularArray('string', [2]), [null, null]);
  assert.deepEqual(arrayDimensions([[1], [2]]), [2]);
  assert.deepEqual(arrayDimensions(new Uint8Array(4)), [4]);
  assert.equal(arrayDimensions(null), undefined);
  assert.equal(arrayDimensions({length: 2}), undefined);
});

test('invalid sizes and mismatched row-major input fail before unbounded allocation', () => {
  for (const shape of [[], [0.5], [-1], [100001], [1000, 1000, 0], Array(33).fill(1)])
    assert.throws(() => createRectangularArray('int', shape), RangeError);
  assert.throws(() => createRectangularArray('', [1]), TypeError);
  assert.throws(() => createRectangularArray('int', [2, 2], [1]), /Too few/);
  let closed = false;
  function* numbers() {
    try { while (true) yield 1; }
    finally { closed = true; }
  }
  assert.throws(() => createRectangularArray('int', [1, 1], numbers()), /Too many/);
  assert.ok(closed);
});
