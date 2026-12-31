import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

async function report(body,...args) {
  const instance = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Linq;
    using System.Collections.Generic;
    class Report { ${body} }
  `);
  try { return instance.invoke('Run',...args); }
  finally { instance.dispose(); }
}

test('let and where run once per visited item and grouping is rebuilt on enumeration',async () => {
  const output = await report(`
    int calls;
    int Visit(int x) { calls++; return x * 2; }
    int[] Run(int[] a) {
      int floor = 0;
      var selected = from n in a let value = Visit(n) where value > floor select value;
      var groups = from value in selected group value by value % 4 into g select g.Sum();
      int before = calls;
      int first = selected.First();
      int afterFirst = calls;
      int sum = groups.First();
      int afterGroup = calls;
      floor = 6;
      int again = groups.Sum();
      return new[] { before, first, afterFirst, sum, afterGroup, again, calls };
    }`,[0,1,2,3,4]);
  assert.deepEqual(output,[0,2,2,8,7,8,12]);
});

test('empty inner joins release the outer iterator without evaluating unnecessary keys',async () => {
  const output = await report(`
    int reads, keys, closed;
    IEnumerable<int> Source() {
      try { reads++; yield return 2; reads++; yield return 3; }
      finally { closed++; }
    }
    string Key(int x) { keys++; return x.ToString(); }
    int[] Run(string[] b) {
      var joined = from x in Source() join y in b on Key(x) equals y select x;
      int before = reads;
      return new[] { before, joined.Count(), reads, keys, closed };
    }`,[null,null]);
  assert.deepEqual(output,[0,0,1,0,1]);
});

test('group joins keep unmatched outer items and typed DefaultIfEmpty values',async () => {
  const output = await report(`
    int[] Run(int[] a,int[] b) =>
      (from x in a join y in b on x equals y into matches
       from y in matches.DefaultIfEmpty() select y).ToArray();
  `,[2,4,1],[2,2,1]);
  assert.deepEqual(output,[2,2,0,1]);
});

test('null keys form a group but do not match in joins',async () => {
  const output = await report(`
    int[] Run(string[] keys) {
      var grouped = from key in keys group key by key into g select g.Count();
      var matches = from x in keys join y in keys on x equals y into ys select ys.Count();
      return grouped.Concat(matches).ToArray();
    }`,[null,'A',null]);
  assert.deepEqual(output,[2,1,0,1,0]);
});

test('joins validate a null inner source immediately but do not start an unused iterator',async () => {
  const output = await report(`
    int reads;
    IEnumerable<int> Inner() { reads++; yield return 2; }
    int[] Run(int[] a, int[] missing) {
      int errors = 0;
      try { var invalid = from x in a join y in missing on x equals y select y; }
      catch (ArgumentNullException) { errors++; }
      var query = from x in a join y in Inner() on x equals y select y;
      return new[] { errors, query.Count(), reads };
    }`,[],null);
  assert.deepEqual(output,[1,0,0]);
});
