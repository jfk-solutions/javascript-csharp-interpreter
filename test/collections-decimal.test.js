import test from 'node:test';
import assert from 'node:assert/strict';
import { collections } from '../src/clr/collections.js';
import { decimal, decimalText } from '../src/decimal.js';
import { CSharpInterpreter } from '../src/index.js';

const generic = collections({tick() {}});
const call = (obj, key, ...args) => generic.member(obj, key, {call: true}).get()(...args);

test('decimal dictionary keys ignore scale and retain the original representative', () => {
  const dictionary = generic.classes.Dictionary();
  const first = decimal('1.000');
  call(dictionary, 'Add', first, 'a');
  dictionary.set(decimal('1.0'), 'b');
  assert.equal(dictionary.size, 1);
  assert.equal(dictionary.get(decimal('1')), 'b');
  assert.equal([...dictionary.keys()][0], first);
  assert.throws(() => call(dictionary, 'Add', decimal('1.00'), 'c'), /Duplicate/);
  assert.ok(call(dictionary, 'Remove', decimal('1')));
  const replacement = decimal('1.00');
  dictionary.set(replacement, 'c');
  assert.equal([...dictionary.keys()][0], replacement);
  dictionary.set('1', 'text');
  dictionary.set(1, 'integer');
  assert.equal(dictionary.size, 3);
  assert.equal(dictionary.get(decimal('1')), 'c');
});

test('decimal sets, sorted maps and lists compare without floating point conversion', () => {
  const smaller = decimal('9007199254740992.01');
  const larger = decimal('9007199254740992.02');
  const equal = decimal('9007199254740992.0100');
  const set = generic.classes.HashSet([larger, smaller, equal, decimal('-0.00'), decimal('0')]);
  assert.equal(set.size, 3);
  assert.ok(call(set, 'Contains', decimal('0.0000')));
  call(set, 'IntersectWith', [equal]);
  assert.deepEqual([...set].map(decimalText), ['9007199254740992.01']);
  const sorted = generic.classes.SortedList();
  sorted.set(larger, 2);
  sorted.set(smaller, 1);
  assert.deepEqual([...sorted.values()], [1, 2]);
  const list = generic.classes.List([larger, smaller]);
  call(list, 'Sort');
  assert.equal(call(list, 'IndexOf', equal), 0);
  assert.ok(call(list, 'Contains', equal));
  assert.ok(call(list, 'Remove', equal));
  assert.equal(list.length, 1);
  assert.equal(list[0], larger);
});

test('composite key paths preserve decimal type and normalize only the scale', async () => {
  const script = await new CSharpInterpreter().createAsync(`
    using System.Collections.Generic;
    using System.Linq;
    class Report {
      int Count(decimal a, decimal b) {
        var points = new Dictionary<(decimal, string), int>();
        points.Add((a, "x"), 3);
        object[] mixed = { a, b, "1" };
        var groups = mixed.GroupBy(v => new { Value = v });
        return points[(b, "x")] * 10 + groups.Count();
      }
    }`);
  assert.equal(script.invoke('Count', decimal('1.00'), decimal('1')), 32);
});
