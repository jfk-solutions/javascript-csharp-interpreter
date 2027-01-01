import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';
import { sourceBytecode } from '../src/runtime/source-bytecode.js';

const source = `
  public class Arithmetic {
    public int Gcd(int a, int b) {
      while (b != 0) {
        int remainder = a % b;
        a = b;
        b = remainder;
      }
      return a;
    }

    public int Choose(int a, int b) {
      if (a < b) return a + 1;
      else return b - 1;
    }

    public int Polynomial(int x, int y) => x*x + 3*x*y - 17*y + 5;
    public int Quotient(int x, int y) => x / y;
    public int Remainder(int x, int y) => x % y;
    public int CheckedSum(int x, int y) => checked(x + y);
  }`;

function pair(t,options={}) {
  const normal = new CSharpInterpreter(options).create(source);
  const traced = new CSharpInterpreter({...options,diagnostics:true}).create(source);
  t.after(()=>{ normal.dispose(); traced.dispose(); });
  return {
    check(method,a,b,expected) {
      const actual = normal.invoke(method,a,b);
      assert.equal(actual,expected);
      assert.equal(traced.invoke(method,a,b),actual);
    },
    fault(method,a,b,name) {
      const matches = error=>error.value?.Name===name;
      assert.throws(()=>normal.invoke(method,a,b),matches);
      assert.throws(()=>traced.invoke(method,a,b),error=>matches(error) && error.location?.methodName===method);
    },
    normal,traced
  };
}

const min = -2147483648, max = 2147483647;

test('only eligible methods tier up and the compiled plan keeps no caller state',()=>{
  const methods = new CSharpInterpreter().parse(`class Work {
    int Sum(int n) { int s=0; for(int i=1;i<=n;++i) s+=i; return s; }
    int Branch(int n) { if(n<0) n=-n; else n+=1; return n; }
    int Unknown(int n) => n + Other;
    int Read(ref int n) => n;
    int Decimal(int n) => n + 1m;
    int Checked(int n) => checked(n+1);
    int Call(int n) => Sum(n);
  }`).classes[0].methods;
  let cost=0;
  const lookup = sourceBytecode(n=>cost+=n);
  for (const method of methods) {
    for (let i=0;i<23;i++) assert.equal(lookup(method),undefined);
    const plan = lookup(method);
    if (method.name==='Sum') {
      assert.equal(plan([4]),10);
      assert.equal(plan([0]),0);
      assert.equal(plan,lookup(method));
    } else if (method.name==='Branch') {
      const args=Object.freeze([-3]);
      assert.equal(plan(args),3);
      assert.equal(plan([5]),6);
      assert.equal(plan(args),3);
    } else assert.equal(plan,undefined,method.name);
  }
  assert.ok(cost>0);
});

test('tier changes preserve source step boundaries, skipped branches and exceptions',()=>{
  const body=`class Work {
    int Run(int n) {
      int total=0;
      for (int i=0;i<n;++i) {
        if (i==1) total+=4; else total+=i;
      }
      if (n<0) return 7/(n+1);
      while (n>0) n--;
      return total;
    }
  }`;
  for (const maxSteps of [10,11,12,13,14,15,16,17,18,19,20,30,50,70,90,110]) {
    const app = new CSharpInterpreter({maxSteps}).create(body);
    const traced = new CSharpInterpreter({maxSteps,diagnostics:true}).create(body);
    function run(instance,n) {
      try { return instance.invoke('Run',n); }
      catch (error) {
        if (error.value?.Name==='DivideByZeroException') return 'divide';
        assert.match(error.message,/Step limit/);
        return 'limit';
      }
    }
    for (let i=0;i<25;i++) run(app,0);
    for (const n of [-1,0,1,2,3,7]) assert.equal(run(app,n),run(traced,n),maxSteps+' / '+n);
    app.dispose();
    traced.dispose();
  }
});

test('negative zero uses ordinary parameter and assignment conversions after warmup',()=>{
  const app = new CSharpInterpreter().create('class Work { int Run(int x,int y) { x=y; return x; } }');
  for (let i=0;i<30;i++) assert.equal(app.invoke('Run',0,i),i);
  assert.equal(app.invoke('Run',1,-0),0);
  app.dispose();
});

test('repeated Int32 loops and branches agree with diagnostics across changing inputs',t=>{
  const {check} = pair(t);
  const cases = [[48,18,6],[0,9,9],[7,7,7],[0,0,0],[89,55,1],[9,0,9],[12,36,12]];
  for (let i=0;i<140;i++) {
    const [a,b,gcd] = cases[i%cases.length];
    check('Gcd',a,b,gcd);
    check('Choose',a,b,a<b ? a+1 : b-1);
  }
  check('Choose',max,min,max);
  check('Choose',min,max,min+1);
  check('Gcd',max,max-1,1);
});

test('expression-bodied Int32 arithmetic wraps exactly, even beyond JS safe integer precision',t=>{
  const {check,normal,traced} = pair(t);
  const inputs = [0,1,-1,46341,min,max,123456789,-7654321];
  for (let i=0;i<192;i++) {
    const x = inputs[i%8], y = inputs[(i>>3)%8];
    const a = BigInt(x), b = BigInt(y);
    check('Polynomial',x,y,Number(BigInt.asIntN(32,a*a + 3n*a*b - 17n*b + 5n)));
  }
  for (const app of [normal,traced]) {
    for (const invalid of [1.5,'1',max+1])
      assert.throws(()=>app.invoke('Polynomial',invalid,3),/method|argument/i);
  }
  check('Polynomial',3,2,-2);
});

test('warm Int32 methods preserve division faults, checked overflow and subsequent valid calls',t=>{
  const {check,fault} = pair(t);
  for (let i=0;i<128;i++) {
    const x = i-64, y = i%2 ? 3 : -5;
    check('Quotient',x,y,Number(BigInt(x)/BigInt(y)));
    check('Remainder',x,y,Number(BigInt(x)%BigInt(y)));
    check('CheckedSum',x,y,x+y);
  }
  for (const method of ['Quotient','Remainder']) {
    fault(method,23,0,'DivideByZeroException');
    fault(method,min,-1,'OverflowException');
  }
  fault('CheckedSum',max,1,'OverflowException');
  fault('CheckedSum',min,-1,'OverflowException');
  check('CheckedSum',max,-1,max-1);
  check('Quotient',-17,5,-3);
  check('Remainder',-17,5,-2);
});

test('warm loops still exhaust their per-invocation budget and recover on the next call',t=>{
  const {check,normal,traced} = pair(t,{maxSteps:64});
  for (let i=0;i<128;i++) check('Gcd',9,6,3);
  for (const app of [normal,traced]) {
    assert.throws(()=>app.invoke('Gcd',89,55),{name:'RangeError',message:'Step limit exceeded'});
  }
  check('Gcd',6,3,3);
});
