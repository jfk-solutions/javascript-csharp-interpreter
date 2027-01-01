import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  class Branches {
    public bool Ready(int n, int d) => n == 0 || (d != 0 && n/d > 1);
    public bool Flag(int n, int d) => n < 0
        ? d != 0 && n/d > 0
        : n == 0 ? true : !(d == 0 || d/n < 0);
    public bool Test(int n, int d) {
      if (n == 0) return false;
      return d == 0 ? n > 0 : n/d == 2;
    }

    public int Score(int n, int d) =>
        2 + (n < 0 ? (d == 0 ? -n : n/d) : (n == 0 ? d : n*d)) * 3;
    public int Local(int n, int d) {
      int next = n + 1;
      return n < 0 ? next : d;
    }
    int Delta(int a, int b) => a - b;
    public int Compare(int n, int d) => Delta(n == 0 ? 7 : 100/n, d == 0 ? 3 : n/d);
    public bool Check(int n, int d) => n == 0 ? false : Delta(n, d == 0 ? 1 : 16/d) > 0;
    public int Divide(int n, int d) => n == 0 ? 42 : n/d;

    public Func<int,int> Capture(int seed) {
      int total = seed;
      return x => x == 0 ? total : (total += x);
    }
  }`;

const min = -2147483648;

function pair(t) {
  const normal = new CSharpInterpreter().create(source);
  const traced = new CSharpInterpreter({diagnostics:true}).create(source);
  t.after(()=>{ normal.dispose(); traced.dispose(); });
  return [normal,traced];
}

test('warm bool returns preserve short circuits, nested conditions and JS boolean identity',t=>{
  const cases = [
    // n, d, Ready, Flag, Test
    [0,0,true,true,false],
    [3,0,false,false,true],
    [-3,0,false,false,false],
    [5,2,true,true,true],
    [9,2,true,true,false],
    [2,-4,false,false,false],
    [-5,-2,true,true,true],
    [-1,3,false,false,false]
  ];
  for (const app of pair(t)) {
    for (let i=0;i<128;i++) {
      const [n,d,ready,flag,result] = cases[i%cases.length];
      assert.equal(app.invoke('Ready',n,d),ready);
      assert.equal(app.invoke('Flag',n,d),flag);
      assert.equal(app.invoke('Test',n,d),result);
    }
    assert.throws(()=>app.invoke('Ready',min,-1),error=>error.value?.Name==='OverflowException');
    assert.equal(app.invoke('Ready',0,0),true);
  }
});

test('warm conditional values flow into arithmetic and helper arguments without evaluating skipped arms',t=>{
  for (const app of pair(t)) {
    for (let i=0;i<128;i++) {
      const n = i%11-5, d = i%7-3;
      const quotient = d===0 ? 3 : Math.trunc(n/d);
      const factor = n<0 ? (d===0 ? -n : quotient) : n===0 ? d : n*d;
      assert.equal(app.invoke('Score',n,d),2+factor*3);
      assert.equal(app.invoke('Local',n,d),n<0 ? n+1 : d);
      assert.equal(app.invoke('Compare',n,d),(n===0 ? 7 : Math.trunc(100/n))-quotient);
      assert.equal(app.invoke('Check',n,d),n!==0 && n>(d===0 ? 1 : Math.trunc(16/d)));
      assert.equal(app.invoke('Divide',i,2),i===0 ? 42 : Math.floor(i/2));
    }
    assert.equal(app.invoke('Score',min,0),-2147483646);
    assert.throws(()=>app.invoke('Divide',9,0),error=>error.value?.Name==='DivideByZeroException');
    assert.throws(()=>app.invoke('Compare',min,-1),error=>error.value?.Name==='OverflowException');
    assert.equal(app.invoke('Divide',0,0),42);
  }
});

test('conditional lambdas that mutate captures keep distinct live cells after warmup',t=>{
  for (const app of pair(t)) {
    const first = app.invoke('Capture',3), second = app.invoke('Capture',100);
    for (let i=1;i<=128;i++) {
      assert.equal(first(2),3+2*i);
      assert.equal(second(-1),100-i);
      assert.equal(first(0),3+2*i);
    }
    assert.equal(app.invoke('Capture',-9)(0),-9);
    assert.equal(second(0),-28);
  }
});

function result(app,method,n,d) {
  try { return app.invoke(method,n,d); }
  catch (error) {
    if (error instanceof RangeError && error.message==='Step limit exceeded') return 'limit';
    if (error.value?.Name==='DivideByZeroException') return 'divide';
    throw error;
  }
}

test('warm conditional paths reach results or faults at the same exact step as diagnostics',()=>{
  const cases = [
    ['Ready',0,0,true],['Ready',4,0,false],['Ready',5,2,true],
    ['Flag',0,0,true],['Flag',3,-4,false],['Flag',-3,0,false],
    ['Test',3,0,true],['Test',5,2,true],
    ['Local',-1,4,0],['Local',1,4,4],
    ['Score',-6,2,-7],['Score',7,5,107],['Score',0,11,35],
    ['Compare',0,0,4],['Compare',10,2,5],['Check',8,2,false],
    ['Divide',0,0,42],['Divide',4,0,'divide']
  ];
  const methods = new Set(cases.map(([name])=>name));
  for (let maxSteps=4;maxSteps<=44;maxSteps++) {
    const normal = new CSharpInterpreter({maxSteps}).create(source);
    const traced = new CSharpInterpreter({maxSteps,diagnostics:true}).create(source);
    try {
      for (const method of methods)
        for (let i=0;i<32;i++) result(normal,method,0,0);
      for (const [method,n,d,expected] of cases) {
        const baseline = result(traced,method,n,d);
        assert.equal(result(normal,method,n,d),baseline,method+'('+n+','+d+') at '+maxSteps);
        if (maxSteps===4) assert.equal(baseline,'limit');
        if (maxSteps===44) assert.equal(baseline,expected);
      }
    } finally { normal.dispose(); traced.dispose(); }
  }
});
