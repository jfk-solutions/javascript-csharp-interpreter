import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

const source = `
using System.Linq;
public class Totals {
  public int Sum(int[] values) => values.Sum();
  public double Mean(int[] values) => values.Average();
  public long Wide(long[] values) => values.Sum();
  public double WideMean(long[] values) => values.Average();
  public int Mapped(int[] values) => values.Sum(x => x*2+1);
  public double Projected(int[] values) => values.Average(x => x*2+1);
  public int Filter(int count) => Enumerable.Range(1,count).Where(x => x%2==0).Select(x => x*x).Sum();
  public double FilterMean(int count) => Enumerable.Range(1,count).Where(x => x%2==0).Select(x => x*x).Average();
  public int Indexed(int[] values) => values.Where((x,i) => i%2==0).Select((x,i) => x+i).Sum();
  public double IndexedMean(int[] values) => values.Select((x,i) => x+i).Average();
  public int? Optional(int?[] values) => values.Sum();
  public double? OptionalMean(int?[] values) => values.Average();
  public int Divide(int[] values) => values.Sum(x => 12/x);
  public double DivideMean(int[] values) => values.Average(x => 12/x);
  public int Ordered(int[] values) => values.Sum(x => x==0 ? 1/x : x);
  public int Mutate(int[] values) => values.Sum(x => x==1 ? ++values[2] : x);
  public double Reuse(int[] values,int extra) {
    var query = values.Select(x => x + extra);
    int before = query.Sum();
    values[1] += 5;
    extra++;
    return 100*before + query.Average();
  }
}
`;

const min = -2147483648, max = 2147483647;

async function both(run) {
  for (const diagnostics of [false,true]) {
    const app = await new CSharpInterpreter({diagnostics}).createAsync(source);
    try { run(app); }
    finally { app.dispose(); }
  }
}

function fault(app,name,values,type) {
  assert.throws(()=>app.invoke(name,values),error=>error.value?.Name===type);
}

test('long totals cross the safe number boundary in both directions without losing a unit',()=>both(app=>{
  for (const sign of [-1,1]) {
    const high = sign * Number.MAX_SAFE_INTEGER;
    const values = [high,2*sign,-high];
    assert.equal(app.invoke('Wide',values),2*sign);
    assert.equal(app.invoke('WideMean',values),2*sign/3);
    assert.equal(app.invoke('Wide',values.slice(0,2)),BigInt(high)+BigInt(2*sign));
  }
}));

test('direct array sums read own elements once and stop before a later getter on overflow',()=>both(app=>{
  let reads = 0;
  const values = [max,1,1];
  Object.defineProperty(values,1,{get() { reads++; return 1; }});
  Object.defineProperty(values,2,{get() { throw new Error('late read'); }});
  fault(app,'Sum',values,'OverflowException');
  assert.equal(reads,1);
  assert.throws(()=>app.invoke('Sum',[1,,3]),/Missing array element/);
}));

test('warm integer sums and means handle empty, singleton and projected sequences',()=>both(app=>{
  for (let i=0;i<104;i++) {
    const values = [i,-1,4,0];
    assert.equal(app.invoke('Sum',values),i+3);
    assert.equal(app.invoke('Mean',values),(i+3)/4);
    assert.equal(app.invoke('Mapped',values),2*i+10);
    assert.equal(app.invoke('Projected',values),(2*i+10)/4);
  }
  for (const name of ['Sum','Mapped']) assert.equal(app.invoke(name,[]),0);
  for (const name of ['Mean','Projected']) fault(app,name,[],'InvalidOperationException');
  assert.equal(app.invoke('Sum',[min]),min);
  assert.equal(app.invoke('Mean',[max]),max);
  assert.equal(app.invoke('Mapped',[max]),-1);
  assert.equal(app.invoke('Projected',[max]),-1);
}));

test('warm Range pipelines count only matches and indexed selectors restart after filtering',()=>both(app=>{
  for (let i=0;i<104;i++) {
    const n = i%7+1;
    const sum = 4*n*(n+1)*(2*n+1)/6;
    assert.equal(app.invoke('Filter',2*n+1),sum);
    assert.equal(app.invoke('FilterMean',2*n),sum/n);
    const values = [10,99,20,99,n];
    assert.equal(app.invoke('Indexed',values),33+n);
    assert.equal(app.invoke('IndexedMean',values),(238+n)/5);
  }
  assert.equal(app.invoke('Filter',1),0);
  fault(app,'FilterMean',1,'InvalidOperationException');
  assert.equal(app.invoke('FilterMean',2),4);
}));

test('checked Sum overflows before a later selector fault, while Average uses a wider accumulator',()=>both(app=>{
  for (let i=1;i<=104;i++) {
    assert.equal(app.invoke('Ordered',[i,-i]),0);
    assert.equal(app.invoke('Divide',[5,-3]),-2);
    assert.equal(app.invoke('DivideMean',[5,-3]),-1);
  }
  for (const values of [[max,1,-1],[min,-1,1]]) {
    fault(app,'Sum',values,'OverflowException');
    fault(app,'Ordered',values,'OverflowException');
  }
  fault(app,'Ordered',[max,1,0],'OverflowException');
  fault(app,'Ordered',[0,max,1],'DivideByZeroException');
  for (const name of ['Divide','DivideMean']) fault(app,name,[3,0],'DivideByZeroException');
  assert.equal(app.invoke('Ordered',[max,-1,1]),max);
  assert.equal(app.invoke('Mean',[max,max]),max);
  assert.equal(app.invoke('Mean',[min,min]),min);
  assert.equal(app.invoke('Mean',[max,min]),-0.5);
}));

test('nullable sums and means skip missing elements and distinguish null from zero',()=>both(app=>{
  for (let i=0;i<104;i++) {
    const values = [null,i,0,null,5];
    assert.equal(app.invoke('Optional',values),i+5);
    assert.equal(app.invoke('OptionalMean',values),(i+5)/3);
  }
  for (const values of [[],[null,null]]) {
    assert.equal(app.invoke('Optional',values),0);
    assert.equal(app.invoke('OptionalMean',values),null);
  }
  fault(app,'Optional',[null,max,1],'OverflowException');
  assert.equal(app.invoke('OptionalMean',[max,null,max]),max);
}));

test('aggregates observe mutations during iteration and re-read captures on subsequent enumeration',()=>both(app=>{
  for (let i=0;i<104;i++) {
    const values = [1,2,3];
    assert.equal(app.invoke('Mutate',values),10);
    assert.equal(values[2],4);
    const pair = [1,2];
    assert.equal(app.invoke('Reuse',pair,i),100*(3+2*i)+5+i);
    assert.equal(pair[1],7);
  }
}));

test('warm aggregates preserve the exact step of completion, overflow and selector failures',async()=>{
  // Minimum budgets measured in the diagnostic evaluator before optimization.
  const cases = [
    [5,'Sum',[],0],
    [8,'Sum',[1,2,3],6], [8,'Mean',[1,2,3],2],
    [36,'Mapped',[1,2,3],15], [36,'Projected',[1,2,3],5],
    [83,'Filter',4,20], [83,'FilterMean',4,10],
    [61,'Indexed',[1,2,3],5], [38,'IndexedMean',[1,2,3],3],
    [9,'Optional',[null,3,null,5],8], [9,'OptionalMean',[null,3,null,5],4],
    [7,'Sum',[max,1,-1],'OverflowException'],
    [22,'Divide',[3,0],'DivideByZeroException'], [22,'DivideMean',[3,0],'DivideByZeroException']
  ];
  for (const diagnostics of [false,true]) {
    for (const [minimum,name,arg,expected] of cases) {
      for (const maxSteps of [minimum-1,minimum]) {
        const app = await new CSharpInterpreter({diagnostics,maxSteps}).createAsync(source);
        try {
          // The empty Sum case has no selector to warm. Every other case
          // admits at least one source element even one step below the limit.
          const warm = typeof arg==='number' ? 2 : [1];
          if (arg.length!==0) for (let i=0;i<32;i++) app.invoke(name,warm);
          if (maxSteps<minimum)
            assert.throws(()=>app.invoke(name,arg),{name:'RangeError',message:'Step limit exceeded'},name);
          else if (typeof expected==='string') fault(app,name,arg,expected);
          else assert.equal(app.invoke(name,arg),expected,name);
        } finally { app.dispose(); }
      }
    }
  }
});
