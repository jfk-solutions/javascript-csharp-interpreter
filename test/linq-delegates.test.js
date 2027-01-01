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

const directSource = `
  using System;
  using Unary = System.Func<int,int>;
  class Direct {
    readonly Func<int,int> unary = x => x * 2 + 1;
    readonly Func<int,int,bool> predicate = (x,y) => y != 0 && x / y > 2;
    readonly Func<int,int> overflow = x => checked(x + 1);
    int x = 70;
    int order;
    int Term(int n) { order = order*10 + n; return n; }
    string Pick(int n) => "int";
    string Pick(long n) => "long";
    string Pick(bool n) => "bool";
    public int Invoke(int n) => unary(n);
    public bool Test(int n,int d) => predicate(n,d);
    public int InvalidName() => unary(x:3);
    public string Named() {
      order = 0;
      bool result = predicate(arg2:Term(2),arg1:Term(8));
      return order + "/" + result + "/" + unary(arg:4);
    }
    public string Identity() {
      Unary alias = unary;
      object boxed = alias(6);
      return alias.Invoke(5) + "/" + Pick(alias(3)) + "/" + Pick(predicate(8,2)) + "/" + boxed.GetType().Name;
    }
    public int Checked(int n) {
      try { return overflow(n); }
      catch (OverflowException) { return -1; }
    }
    public int CheckedScope(int n) {
      checked {
        Func<int,int> increment = x => x + 1;
        try { return increment(n); }
        catch (OverflowException) { return -1; }
      }
    }
    Func<int,int> Offset(int amount) => value => value + amount;
    public int Capture(int start) {
      int factor = start;
      Func<int,int> f = x => factor * x;
      var first = Offset(3);
      var second = Offset(5);
      int result = 0;
      for (int i = 0; i < 50; i++) {
        result += first(i) - second(i) + f(2);
        factor++;
      }
      return result + x;
    }
    public int Loop(int count) {
      int sum = 0;
      for (int i=0;i<count;i++) {
        if (predicate(i,2)) sum += unary(i);
      }
      return sum;
    }
  }`;

test('warm direct delegates keep positional, named and Invoke calls distinct',async t=>{
  const app = await new CSharpInterpreter().createAsync(directSource);
  t.after(()=>app.dispose());
  for (let i=0;i<48;i++) {
    assert.equal(app.invoke('Invoke',i),2*i+1);
    assert.equal(app.invoke('Test',i,2),i>=6);
    assert.equal(app.invoke('Checked',i),i+1);
    assert.equal(app.invoke('CheckedScope',i),i+1);
  }
  assert.equal(app.invoke('Invoke',2147483647),-1);
  assert.equal(app.invoke('Test',8,0),false);
  assert.equal(app.invoke('Named'),'28/True/9');
  assert.throws(()=>app.invoke('InvalidName'),/wrong argument|parameter/i);
  assert.equal(app.invoke('Identity'),'11/int/bool/Int32');
  assert.equal(app.invoke('Checked',2147483647),-1);
  assert.equal(app.invoke('CheckedScope',2147483647),-1);
  assert.equal(app.invoke('Loop',60),3564);
});

test('direct closures see mutable locals and independently captured arguments from the same syntax',async t=>{
  const app = await new CSharpInterpreter().createAsync(directSource);
  t.after(()=>app.dispose());
  for (const start of [4,0,-12,60])
    assert.equal(app.invoke('Capture',start),2420+100*start);
});

test('warm direct predicates and arithmetic delegates preserve the interpreter step budget',async()=>{
  async function limit(diagnostics) {
    const app = await new CSharpInterpreter({diagnostics,maxSteps:1000}).createAsync(directSource);
    try {
      for (let i=0;i<32;i++) app.invoke('Loop',8);
      for (let count=1;count<100;count++) {
        try { app.invoke('Loop',count); }
        catch (error) {
          assert.match(error.message,/Step limit/);
          return count;
        }
      }
      assert.fail('Expected a bounded loop');
    } finally { app.dispose(); }
  }
  assert.equal(await limit(false),await limit(true));
});
