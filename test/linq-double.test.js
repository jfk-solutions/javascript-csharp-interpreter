import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { typedLambda } from '../src/runtime/lambdas.js';

test('one projection rebound by deferred operators uses its current input type for division', t=>{
  const app = new CSharpInterpreter().create(`
    class Selectors {
      object Store(System.Func<int,int> selector) => selector;
      public object Half() => Store(x => x / 2);
    }`);
  t.after(()=>app.dispose());
  const selector = app.invoke('Half');
  // Exercise the query adapter directly with the very same closure.
  const output = {};
  const invoke = declared=>typedLambda(selector,{declared,box:{},output});
  const ints = invoke('int'), doubles = invoke('double');
  for (const [run,type,expected] of [[ints,'int',1],[doubles,'double',1.5],[ints,'int',1],[doubles,'double',1.5]]) {
    for (let i=0;i<48;i++) {
      output.declared = output.type = undefined;
      assert.equal(run(3),expected);
      assert.deepEqual(output,{declared:type,type});
    }
  }
});

const source = `
using System;
using System.Linq;
class Samples {
  public double[] Project(double[] rows) =>
    rows.Select(x => x * 1.25 - 0.5).ToArray();
  public double[] Divide(double[] rows) =>
    rows.Select(x => 1.0 / x).ToArray();
  public double[] Keep(double[] rows) =>
    rows.Where(x => x >= -2.0 && x < 3.0).ToArray();
  public double[] NaNs(double[] rows) =>
    rows.Where(x => x != x).ToArray();
  public bool[] Unordered(double[] rows) =>
    rows.Select(x => !(x <= 2.0) && !(x > 2.0)).ToArray();
  public double[] Indexed(double[] rows) =>
    rows.Where((value,index) => value > index - 30.0)
        .Select((double value,int index) => value * 0.5 + index).ToArray();
  public double[] Captured(double[] rows,double scale) {
    double threshold=-6.5;
    double bias=2.0;
    var query=rows.Where(x=>x>=threshold).Select(x=>x*scale+bias);
    var before=query.ToArray();
    scale=-0.5;
    threshold=0.25;
    bias=-3.0;
    return before.Concat(query).ToArray();
  }
  public double[] Direct(double[] rows) {
    Func<double,double> half = value => value/2.0;
    var result = new double[rows.Length];
    for (int i=0;i<rows.Length;i++) result[i]=half(rows[i]);
    return result;
  }
  public double[] CheckedDouble(double[] rows) =>
    rows.Select(x=>checked(x*2.0)).ToArray();
  public int[] CheckedInteger(double[] rows) =>
    rows.Select(x=>checked((int)x)).ToArray();
  public int[] Boxed(double[] rows) {
    Func<double,object> box=x=>x;
    var values=rows.Select(box).ToArray();
    return new[]{values.OfType<double>().Count(),values.OfType<int>().Count()};
  }
  public double[] Mixed(double[] rows) {
    int calls=0;
    var mapped=rows.Select(x => x >= 0.0 ? x / 2 : (double)++calls);
    return mapped.ToArray();
  }
}`;

// Each delegate sees enough elements to warm up before the boundary inputs.
const prefix=Array.from({length:96},(_,i)=>i%2 ? i+0.25 : i-16);
const samples=[...prefix,0,-0,NaN,Infinity,-Infinity,-2,3,2,Number.MIN_VALUE,Number.MAX_VALUE];

async function compare(t) {
  const normal=await new CSharpInterpreter().createAsync(source);
  t.after(()=>normal.dispose());
  const diagnostic=await new CSharpInterpreter({diagnostics:true}).createAsync(source);
  t.after(()=>diagnostic.dispose());
  return {
    result(method,expected,...args) {
      const baseline=diagnostic.invoke(method,...args);
      assert.deepEqual(baseline,expected,method+' diagnostics');
      assert.deepEqual(normal.invoke(method,...args),baseline,method+' warmed');
    },
    overflow(rows) {
      for (const app of [diagnostic,normal])
        assert.throws(()=>app.invoke('CheckedInteger',rows),error=>error.value?.Name==='OverflowException');
    }
  };
}

test('warm double selectors and direct delegates retain fractions, signed zero and non-finite results',async t=>{
  const {result}=await compare(t);
  result('Project',samples.map(x=>x*1.25-0.5),samples);
  result('Divide',samples.map(x=>1/x),samples);
  result('Direct',samples.map(x=>x/2),samples);
});

test('warm double predicates preserve unordered comparisons and restart the index after Where',async t=>{
  const {result}=await compare(t);
  result('Keep',samples.filter(x=>x>=-2 && x<3),samples);
  result('NaNs',[NaN],samples);
  result('Unordered',samples.map(Number.isNaN),samples);
  const indexed=samples.filter((x,i)=>x>i-30).map((x,i)=>x*0.5+i);
  result('Indexed',indexed,samples);
});

test('re-enumerated double pipelines observe reassignment and fresh capture cells',async t=>{
  const {result}=await compare(t);
  for (const scale of [0.75,-1.25]) {
    const before=samples.filter(x=>x>=-6.5).map(x=>x*scale+2);
    const after=samples.filter(x=>x>=0.25).map(x=>x*-0.5-3);
    result('Captured',before.concat(after),samples,scale);
  }
});

test('checked floating arithmetic can yield infinity while a checked integral conversion throws',async t=>{
  const {result,overflow}=await compare(t);
  result('CheckedDouble',samples.map(x=>x*2),samples);
  result('CheckedInteger',prefix.map(Math.trunc),prefix);
  for (const value of [2147483648,-2147483649,NaN,Infinity]) overflow([...prefix,value]);
});

test('double boxing and side-effecting branches keep fallback semantics after warmup',async t=>{
  const {result}=await compare(t);
  result('Boxed',[samples.length,0],samples);
  let calls=0;
  result('Mixed',samples.map(x=>x>=0 ? x/2 : ++calls),samples);
});
