import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { parse } from '../src/parser.js';

async function run(query, ...args) {
  const instance = await new CSharpInterpreter().createAsync(`
    using System.Linq;
    class Report {
      object Run(int[] a, int[] b) => (${query}).ToArray();
    }`);
  try { return instance.invoke('Run',args[0] ?? [],args[1] ?? []); }
  finally { instance.dispose(); }
}

test('typed range, let, filter, stable multiple orderings and continuation', async () => {
  const rows = await run(`
    from int x in a
    let parity = x % 2
    where x > 0
    orderby parity ascending, x descending
    select x into y
    select y * 10`, [3,0,1,2,4]);
  assert.deepEqual(rows,[40,20,30,10]);
});

test('correlated from, let and group by retain outer variables', async () => {
  const rows = await run(`
    from x in a
    from y in b.Where(z => z > x)
    let n = x + y
    group n by x into g
    select g.Key + g.Sum()`, [1,2], [2,3]);
  assert.deepEqual(rows,[8,7]);
});

test('join and group join preserve outer order and duplicate keys', async () => {
  const args = [[3,2,1], [1,3,3]];
  assert.deepEqual(await run('from x in a join y in b on x equals y select x+y', ...args), [6,6,2]);
  assert.deepEqual(await run('from x in a join y in b on x equals y into ys select ys.Count()', ...args), [2,0,1]);
  assert.deepEqual(await run(`
    from x in a
    join y in b on x equals y into matches
    from y in matches.DefaultIfEmpty(-1)
    select y`, ...args), [3,3,-1,1]);
});

test('type patterns end at the next clause and typed ranges cast each item', async () => {
  assert.deepEqual(await run('from x in a where x is int select x', [1,'2',3]), [1,3]);
  await assert.rejects(run('from int x in a select x', [1,'2',3]), /cast/i);
});

test('from remains contextual and incomplete queries are rejected', () => {
  parse('class C { int Add(int from) => from + 1; }');
  for (const query of ['from x in xs', 'from x in xs where x', 'from x in xs let x = 1 select x']) {
    assert.throws(() => parse('class C { object Run() => ' + query + '; }'), SyntaxError);
  }
});
