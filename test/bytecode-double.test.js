import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter } from '../src/index.js';

test('double auto-properties and numeric helpers share a plan across distinct receivers',t=>{
  const session=new CSharpInterpreter().createSession(`
    class Scale {
      public double Total { get; set; }
      double Term(int i,double x) => i*x + 0.125;
      public double Add(int count,double x) {
        for (int i=0;i<count;i++) Total += Term(i,x);
        return Total;
      }
    }`);
  t.after(()=>session.dispose());
  const a=session.create('Scale'),b=session.create('Scale');
  for(let i=1;i<=60;i++) {
    assert.equal(a.invoke('Add',4,1.5),9.5*i);
    assert.equal(b.invoke('Add',4,-0.5),-2.5*i);
  }
});

const source = `
public class RealMath {
    public double Series(double seed, double step, int count) {
        double sum = seed;
        for (int i = 0; i < count; i++) sum += step * (i + 1);
        return sum;
    }
    public double Scale(double a, double b, int n) {
        int i = 0;
        double result = a;
        while (i < n) { result = result * b + 0.125; ++i; }
        return result;
    }
    public double Repeat(double value, int n) {
        double sum = 0.0;
        for (int i = 0; i < n; ++i) sum += value;
        return sum;
    }
    public double Lesser(double a, double b) => a < b ? a : b;
    public double Compare(double a, double b) => a < b ? -1.5 : a >= b ? 1.5 : 0.25;
    public double Positive(double a) => a >= 0.0 ? a : -a;
    public double Divide(double a, double b) => a/b;
    public double Modulo(double a, double b) => a%b;
    public bool Outside(double a, double b) => a > b || a <= -b;
    public bool EqualsSelf(double a) => a == a;
    public double Mixed(int a, int b, double c) => a/b + c;
    public double Truncate(double a, double b) => (int)a + b;
    public double CastChecked(double a) => checked((int)a);
}
`;

function pair(t,options={}) {
  const normal = new CSharpInterpreter(options).create(source);
  const traced = new CSharpInterpreter({...options,diagnostics:true}).create(source);
  t.after(()=>{ normal.dispose(); traced.dispose(); });
  return {
    check(method,args,expected) {
      // Strict assertions distinguish signed zeros and accept NaN as NaN.
      assert.equal(normal.invoke(method,...args),expected,method);
      assert.equal(traced.invoke(method,...args),expected,method+' with diagnostics');
    },
    fault(method,args,name) {
      for (const app of [normal,traced])
        assert.throws(()=>app.invoke(method,...args),error=>error.value?.Name===name);
    }
  };
}

test('warm for and while loops keep integer counters separate from double accumulators',t=>{
  const {check} = pair(t);
  for (let i=0;i<80;i++) {
    const n = i%9, a = i/8-0.125, b = i%2 ? -0.5 : 0.25;
    check('Series',[a,b,n],a+b*n*(n+1)/2);
    check('Repeat',[b,n],n ? b*n : 0);
    let scaled = a;
    for (let j=0;j<n;j++) scaled = scaled*b+0.125;
    check('Scale',[a,b,n],scaled);
  }
  check('Repeat',[0.1,10],0.9999999999999999);
  check('Series',[-0,1.5,0],-0);
  check('Scale',[Infinity,0,1],NaN);
  check('Repeat',[NaN,0],0);
});

test('warm conditional branches handle unordered doubles and preserve the selected zero sign',t=>{
  const {check} = pair(t);
  for (let i=0;i<40;i++) {
    const a = i%2 ? -3.25 : 4.5;
    check('Compare',[a,1.25],a<0 ? -1.5 : 1.5);
    check('Lesser',[a,1.25],a<0 ? a : 1.25);
    check('Positive',[a],Math.abs(a));
    check('Outside',[a,2.25],true);
    check('EqualsSelf',[a],true);
  }
  for (const args of [[NaN,1.5],[1.5,NaN],[NaN,NaN]]) {
    check('Compare',args,0.25);
    check('Lesser',args,args[1]);
    check('Outside',args,false);
  }
  check('Compare',[Infinity,Infinity],1.5);
  check('Compare',[-Infinity,Infinity],-1.5);
  check('EqualsSelf',[NaN],false);
  check('Positive',[-0],-0);
  check('Lesser',[0,-0],-0);
  check('Lesser',[-0,0],0);
});

test('warm double division and remainder follow IEEE results without integer exceptions',t=>{
  const {check} = pair(t);
  for (let i=0;i<40;i++) {
    check('Divide',[3.75,1.5],2.5);
    check('Modulo',[-3.75,1.5],-0.75);
  }
  for (const [a,b,quotient,remainder] of [
    [1,0,Infinity,NaN], [1,-0,-Infinity,NaN], [0,0,NaN,NaN],
    [-0,2,-0,-0], [-4,2,-2,-0], [-4.5,Infinity,-0,-4.5],
    [Infinity,-2,-Infinity,NaN], [Infinity,Infinity,NaN,NaN],
    [NaN,3,NaN,NaN], [2,NaN,NaN,NaN]
  ]) {
    check('Divide',[a,b],quotient);
    check('Modulo',[a,b],remainder);
  }
});

test('integer subexpressions and explicit casts keep their own conversions and faults',t=>{
  const {check,fault} = pair(t);
  for (let i=0;i<40;i++) {
    check('Mixed',[-5,2,0.25],-1.75);
    check('Truncate',[-3.75,0.125],-2.875);
    check('CastChecked',[3.75],3);
  }
  fault('Mixed',[9,0,0.5],'DivideByZeroException');
  fault('Mixed',[-2147483648,-1,0.5],'OverflowException');
  fault('CastChecked',[2147483648],'OverflowException');
  check('CastChecked',[-4.5],-4);
});

test('warm double paths use the same exact minimum step budgets as the diagnostic evaluator',()=>{
  const cases = [
    [56,'Series',[0.5,0.25,4],3], [51,'Scale',[1.25,0.5,3],0.375],
    [33,'Repeat',[0.25,3],0.75], [12,'Repeat',[0.25,0],0],
    [9,'Lesser',[NaN,7.25],7.25], [11,'Compare',[1.5,2.5],-1.5],
    [14,'Compare',[2.5,1.5],1.5], [14,'Compare',[NaN,3.5],0.25],
    [5,'Divide',[1.5,0],Infinity], [5,'Modulo',[-2.5,0.5],-0]
  ];
  for (const [minimum,method,args,answer] of cases) {
    for (const diagnostics of [false,true]) {
      for (const maxSteps of [minimum-1,minimum]) {
        const app = new CSharpInterpreter({diagnostics,maxSteps}).create(source);
        try {
          for (let i=0;i<32;i++) {
            if (maxSteps===minimum) assert.equal(app.invoke(method,...args),answer,method);
            else assert.throws(()=>app.invoke(method,...args),{name:'RangeError',message:'Step limit exceeded'},method);
          }
        } finally { app.dispose(); }
      }
    }
  }
});
