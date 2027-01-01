import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
  using System;
  using System.Linq;
  class Queries {
    public int Capture(int[] data, int divisor) {
      int pivot = divisor;
      return data.Select(x => 120 / (pivot - x)).Sum();
    }
    public int Indexed(int[] data) => data.Select((x, i) => 120 / (x - i)).Sum();
    public int Filter(int[] data, int skip) =>
        data.Where((x, i) => i == skip || 90 / (x - i) > 0).Sum();
    public int Ternary(int[] data, int outer) {
      {
        int inner = outer + 3;
        return data.Select(x => x < 0 ? 120 / (outer + x) : 120 / (inner - x)).Sum();
      }
    }
    public int Direct(int n, int outer) {
      {
        int inner = outer + 3;
        Func<int,int> pick = x => x < 0 ? 120 / (outer + x) : 120 / (inner - x);
        return pick(n);
      }
    }
    // Leave enough budget to warm Direct without the extra forwarding frame.
    public int Forward(int n, int outer) => Direct(n,outer);
  }`;

const cases = [
  {method:'Capture',warm:[[1,2],3],warmValue:180,ok:[[1,2,3,4,5],7],value:174,fault:[[1,2,3,4,5],4]},
  {method:'Indexed',warm:[[2,2]],warmValue:180,ok:[[6,6,6,6,6]],value:174,fault:[[6,6,6,3,6]]},
  {method:'Filter',warm:[[0,2],0],warmValue:2,ok:[[2,4,2,1,7],2],value:15,fault:[[2,4,2,1,7],3]},
  {method:'Ternary',warm:[[2],9],warmValue:12,ok:[[-2,3,-1],5],value:94,fault:[[3,-1,-5],5]},
  {method:'Forward',branch:'outer',warmMethod:'Direct',warm:[2,9],warmValue:12,ok:[-2,5],value:40,fault:[-5,5]},
  {method:'Forward',branch:'inner',warmMethod:'Direct',warm:[-1,4],warmValue:40,ok:[3,4],value:30,fault:[7,4]}
];

function create(maxSteps,diagnostics) {
  return new CSharpInterpreter({maxSteps,diagnostics}).createAsync(source);
}

function outcome(app,method,args) {
  try { return app.invoke(method,...args); }
  catch (error) {
    if (error instanceof RangeError && error.message==='Step limit exceeded') return 'steps';
    if (error.value?.Name==='DivideByZeroException') return 'divide';
    throw error;
  }
}

// Find the exact interpreted threshold for a result or the first observable
// arithmetic exception. A later fault must not mask an earlier step limit.
async function boundary(method,args,expected) {
  let low=1, high=512;
  while (low<high) {
    const mid=Math.floor((low+high)/2);
    const app=await create(mid,true);
    try {
      const actual=outcome(app,method,args);
      if (actual==='steps') low=mid+1;
      else {
        assert.equal(actual,expected);
        high=mid;
      }
    } finally { app.dispose(); }
  }
  return low;
}

for (const {method,branch,warmMethod=method,warm,warmValue,ok,value,fault} of cases) {
  const label = branch ? 'Direct Func capturing '+branch : method;
  test(label+' callbacks preserve the exact result and division fault budgets after warmup',async () => {
    for (const [args,expected] of [[ok,value],[fault,'divide']]) {
      const minimum=await boundary(method,args,expected);
      for (const budget of [minimum-1,minimum]) {
        const app=await create(budget,false);
        try {
          for (let i=0;i<32;i++) assert.equal(app.invoke(warmMethod,...warm),warmValue);
          assert.equal(outcome(app,method,args),budget===minimum ? expected : 'steps');
          assert.equal(app.invoke(warmMethod,...warm),warmValue);
        } finally { app.dispose(); }
      }
    }
  });
}
