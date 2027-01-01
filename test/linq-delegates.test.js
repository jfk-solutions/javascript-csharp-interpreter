import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  using System.Linq;
  class C {
    readonly Func<int,bool> filter = n => n != 0 && 60 / n > 1;
    readonly Func<int,int> map = n => n * 2 + 1;
    readonly Func<int,long> widen = n => n + 1;
    readonly Func<int,int> overflow = n => checked(n + 1);
    public int Query(int count) =>
        Enumerable.Range(0,count).Where(filter).Select(map).Sum();
    public int Direct(int n) => map(n);
    public string Wide() => Enumerable.Range(0,40).Select(widen).Last().GetType().Name;
    public int Checked(int start) {
      try { return Enumerable.Repeat(start,40).Select(overflow).Last(); }
      catch (OverflowException) { return -1; }
    }
    public int Capture() {
      int factor = 2;
      Func<int,int> captured = x => factor * x;
      var seq = Enumerable.Range(0,40).Select(captured);
      var sum = seq.Sum();
      factor = 3;
      return seq.Sum() - sum;
    }
  }`;

test('typed LINQ delegates retain short-circuiting, result types and captured cells after warmup', async t => {
  const app = await new CSharpInterpreter().createAsync(source);
  t.after(() => app.dispose());
  for (const n of [0,1,80,40,0,7]) {
    const last = Math.min(30,Math.max(0,n-1));
    assert.equal(app.invoke('Query',n),last*(last+2));
  }
  assert.equal(app.invoke('Direct',2147483647),-1);
  assert.equal(app.invoke('Wide'),'Int64');
  assert.equal(app.invoke('Capture'),780);
  for (let i=0;i<30;i++) assert.equal(app.invoke('Checked',1),2);
  assert.equal(app.invoke('Checked',2147483647),-1);
});

test('compiled predicate and selector charge the same steps as diagnostics mode', async () => {
  async function limit(diagnostics) {
    const app = await new CSharpInterpreter({diagnostics,maxSteps:1000}).createAsync(source);
    try {
      for (let i=0;i<30;i++) app.invoke('Query',2);
      for (let n=1;n<200;n++) {
        try { app.invoke('Query',n); }
        catch (error) {
          assert.match(error.message,/Step limit/);
          return n;
        }
      }
      assert.fail('Expected a bounded query');
    } finally { app.dispose(); }
  }
  assert.equal(await limit(false),await limit(true));
});
