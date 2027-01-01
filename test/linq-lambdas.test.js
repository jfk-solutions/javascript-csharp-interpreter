import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { typedLambda } from '../src/runtime/lambdas.js';

test('comparison projections report Boolean metadata before and after compilation', t=>{
  const script = new CSharpInterpreter().create('class A { public object F() => (int x) => x % 2 == 0; }','A');
  t.after(()=>script.dispose());
  const output = {};
  const testEven = typedLambda(script.invoke('F'),{declared:'int',box:{},output});
  for (let i=0;i<50;i++) {
    output.declared = output.type = undefined;
    assert.equal(testEven(i),i%2===0);
    assert.deepEqual(output,{declared:'bool',type:'bool'});
  }
});

const source = `
using System.Linq;
public class Queries {
  int x = 10;
  public int Forward(int n) => Range(n);
  public int Score(int[] values) => values.Where(x => x % 2 == 0).Select(x => x * x - 1).Sum();
  public int Range(int count) => Enumerable.Range(1,count).Where(x => x % 2 == 1).Select(x => x*x).Sum();
  public int Project(int[] values) => Enumerable.Sum(values,x => x*3+1);
  public bool Any(int[] values) => values.Any(x => 12/x > 2);
  public bool All(int[] values) => Enumerable.All(values,x => x != 0 && 12/x > 2);
  public int Divide(int[] values) => values.Select(x => 30/x).Sum();
  public int Scale(int[] values) => values.Sum(x => checked(x*2));
  public int Capture(int offset) {
    var q = Enumerable.Range(1,3).Select(x => x + offset);
    int before = q.Sum();
    offset += 10;
    return before*100 + q.Sum();
  }
  public int Nested(int n) => Enumerable.Range(1,n).Sum(x => Enumerable.Range(1,2).Sum(x => x) + x) + x;
}
`;

async function create(diagnostics,limits) {
  return new CSharpInterpreter({diagnostics,...limits}).createAsync(source);
}

async function pair(t,limits) {
  const normal = await create(false,limits);
  t.after(()=>normal.dispose());
  const traced = await create(true,limits);
  t.after(()=>traced.dispose());
  return {
    check(method,input,expected) {
      assert.equal(normal.invoke(method,input),expected,method);
      assert.equal(traced.invoke(method,input),expected,method+' with diagnostics');
    },
    fault(method,input,expected) {
      for (const app of [normal,traced])
        assert.throws(()=>app.invoke(method,input),error=>error.value?.Name===expected);
    },
    limit(method,input,expected) {
      for (const app of [normal,traced])
        assert.throws(()=>app.invoke(method,input),{name:'RangeError',message:expected});
    }
  };
}

test('warm array and Range pipelines preserve filtering, projection and integer aggregation',async t=>{
  const {check} = await pair(t);
  const sums = [0,1,1,10,10,35,35,84,84];
  for (let i=0;i<108;i++) {
    const n = i%9;
    check('Range',n,sums[n]);
    check('Score',[1,2*n,-4,7],4*n*n+14);
    check('Project',[-3,n,5],3*n+9);
  }
  check('Score',[],0);
  check('Score',[65536],-1);
  check('Project',[],0);
});

test('warm predicates short circuit both the enumeration and the expression',async t=>{
  const {check,fault} = await pair(t);
  for (let i=0;i<104;i++) {
    check('Any',[6,3,0],true);
    check('All',[3,4],true);
  }
  check('Any',[],false);
  check('All',[],true);
  check('All',[0,1],false);
  check('All',[1,6],false);
  check('Any',[5,-4],false);
  fault('Any',[6,0],'DivideByZeroException');
  check('Any',[1,0],true);
});

test('integer selectors still throw on zero or checked overflow after warmup',async t=>{
  const {check,fault} = await pair(t);
  for (let i=0;i<104;i++) {
    check('Divide',[4,-6],2);
    check('Scale',[i,-1],2*i-2);
  }
  fault('Divide',[1,0,2],'DivideByZeroException');
  fault('Scale',[0,1073741824],'OverflowException');
  check('Scale',[-1073741824],-2147483648);
  check('Divide',[-4],-7);
});

test('re-enumeration sees updated captures and nested parameters shadow the outer parameter and field',async t=>{
  const {check} = await pair(t);
  for (let i=0;i<104;i++) {
    const offset = i%13-6;
    const first = 6+3*offset;
    check('Capture',offset,100*first+first+30);
    const n = i%5;
    check('Nested',n,10+3*n+n*(n+1)/2);
  }
});

// Derive the exact boundary from the diagnostic evaluator. This avoids
// hard-coding the cost of each AST node or the number of iterator frames.
async function boundary(option,high,message) {
  let low = 1;
  while (low<high) {
    const mid = Math.floor((low+high)/2);
    const app = await create(true,{[option]:mid});
    try {
      assert.equal(app.invoke('Forward',8),84);
      high = mid;
    } catch (error) {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message,message);
      low = mid+1;
    } finally { app.dispose(); }
  }
  return low;
}

for (const [option,high,message] of [
  ['maxSteps',512,'Step limit exceeded'],
  ['maxDepth',64,'Call depth limit exceeded']
]) {
  test('warm Where and Select honor the exact '+option+' boundary',async t=>{
    const minimum = await boundary(option,high,message);
    for (const value of [minimum-1,minimum]) {
      const {check,limit} = await pair(t,{[option]:value});
      // Warm the same lambda nodes without the extra call frame in Forward.
      for (let i=0;i<104;i++) check('Range',3,10);
      if (value<minimum) limit('Forward',8,message);
      else check('Forward',8,84);
      check('Range',3,10);
    }
  });
}
