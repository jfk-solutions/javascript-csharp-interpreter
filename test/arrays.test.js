import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { arrayDimensions, createRectangularArray } from '../src/arrays.js';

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
