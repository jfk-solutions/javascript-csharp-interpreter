import test from 'node:test';
import assert from 'node:assert/strict';
import { CSharpInterpreter, parse } from '../src/index.js';
import { sourceBytecode } from '../src/runtime/source-bytecode.js';

test('conditional plans preserve earlier stack values, branch costs and Boolean results',()=>{
  const methods = parse(`class Work {
    int Join(int n,int d) => n * 2 + (d == 0 ? 5 : n/d) * 3;
    int Nested(int n,int d) => true ? (d==0 ? n : d) : 1/d;
    bool Test(int n,int d) => n==0 ? d!=0 : d==0 || n/d>0;
    int Mixed(int n,int d) => n==0 ? 1 : (int)(1.0/d);
  }`).classes[0].methods;
  let cost=0;
  const lookup = sourceBytecode(n=>cost+=n);
  const [join,nested,test,unsupported] = methods.map(method=>{
    for (let i=1;i<24;i++) lookup(method);
    return lookup(method);
  });
  assert.equal(join([7,0]),29);
  const first = cost;
  cost = 0;
  assert.equal(join([7,2]),23);
  // Both arms are inspected for type information on the opposite path.
  // A probe of n/d visits two parameter slots in addition to the three nodes.
  assert.equal(first,cost+2);
  assert.equal(nested([7,0]),7);
  assert.equal(nested([7,4]),4);
  assert.equal(test([0,0]),false);
  assert.equal(test([1,0]),true);
  assert.equal(unsupported,undefined);
});

test('verified conditional joins retain every live operand and decline excess stack depth',()=>{
  const lookup = sourceBytecode(()=>{});
  for (const depth of [0,1,2,7,24,55,64]) {
    const method = parse('class A { int Run(int n) => n == 0 ? 9 : 32 / n; }').classes[0].methods[0];
    // Construct the outer arithmetic directly to exercise the verifier's
    // stack limit independently of the parser's nesting limit.
    for (let i=0;i<depth;i++)
      method.body.expr = {kind:'binary',op:'-',left:{kind:'literal',value:i+1},right:method.body.expr};
    for (let i=1;i<24;i++) lookup(method);
    const plan = lookup(method);
    if (depth===64) {
      assert.equal(plan,undefined);
      continue;
    }
    for (const n of [0,2,-3,0]) {
      let expected = n===0 ? 9 : Math.trunc(32/n);
      for (let i=0;i<depth;i++) expected = i+1-expected;
      assert.equal(plan([n]),expected);
    }
  }
});

test('lambda plans cache pure expressions and charge only visited predicate branches',()=>{
  let cost = 0;
  const lookup = sourceBytecode(n=>cost+=n);
  function plan(expression) {
    const node = parse('class A { object Run() => x => '+expression+'; }').classes[0].methods[0].body.expr;
    for (let i=1;i<24;i++) assert.equal(lookup.lambda(node),undefined);
    const compiled = lookup.lambda(node);
    assert.equal(lookup.lambda(node),compiled);
    return compiled;
  }
  const predicate = plan('x != 0 && 12 / x > 2');
  assert.equal(predicate.result,'bool');
  assert.equal(predicate.run([0]),false);
  assert.equal(cost,5);
  cost = 0;
  assert.equal(predicate.run([3]),true);
  assert.equal(cost,10);
  assert.equal(plan('x * 3').run([7]),21);
  assert.equal(plan('x < 0 ? -x : x').run([-7]),7);
  assert.equal(plan('x == 0 ? false : 12/x > 2').run([0]),false);
  assert.equal(plan('x + offset'),undefined);
  assert.equal(plan('Transform(x)'),undefined);
});

test('indexed plans share code across closures without reading or retaining the original bindings',()=>{
  const lookup = sourceBytecode(()=>{});
  const node = parse('class C { object Run() => (x,i) => i>threshold ? x+offset : x; }')
    .classes[0].methods[0].body.expr;
  const unreadable = {type:'int',get(){ assert.fail('compilation evaluated a capture'); }};
  const outer = {bindings:new Map([['threshold',unreadable]])};
  const frame = {parent:outer,bindings:new Map([['offset',unreadable]])};
  for (let i=1;i<24;i++) assert.equal(lookup.lambda(node,frame),undefined);
  const plan = lookup.lambda(node,frame);
  assert.deepEqual([...plan.run.fields].sort((a,b)=>a.depth-b.depth),
    [{name:'offset',depth:1,type:'int'},{name:'threshold',depth:2,type:'int'}]);
  const cells = (limit,offset)=>plan.run.fields.map(({name})=>({get:()=>name==='threshold'?limit:offset}));
  assert.equal(plan.run([7,3],cells(2,10)),17);
  assert.equal(plan.run([7,3],cells(3,10)),7);
  assert.equal(plan.run([7,3],cells(2,20)),27);
});

test('verified plans retain integer subexpressions and unordered floating branches',()=>{
  const methods=parse(`class C {
    double Loop(int count,double scale) {
      double sum = 0;
      for (int i=1;i<=count;i++) sum += i * scale;
      return sum;
    }
    double Mixed(int n, double x) => (n / 2) * x + 1 / x;
    double Pick(double n) => n < 0 ? 1 : n >= 0 ? 2.5 : 3;
    double Widen(int n) => n / 2;
    bool Less(double x, int n) => x < n;
    double Unary(double x) => -x;
    int Narrow(double x) => (int)x;
  }`).classes[0].methods;
  const lookup=sourceBytecode(()=>{});
  const [loop,mixed,pick,widen,less,negate,narrow]=methods.map(method=>{
    for(let i=1;i<24;i++) assert.equal(lookup(method),undefined);
    return lookup(method);
  });
  assert.equal(loop([1000,1.25]),625625);
  assert.equal(mixed([3,2]),2.5);
  assert.equal(pick([NaN]),3);
  assert.equal(pick([-1]),1);
  assert.equal(pick([0]),2.5);
  assert.equal(widen([3]),1);
  assert.equal(less([NaN,1]),false);
  assert.equal(negate([0]),-0);
  assert.equal(narrow,undefined);
});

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

test('warm helper calls preserve register operands, argument order, exceptions and call depth',()=>{
  const body=`class Work {
    int Delta(int a,int b) => a-b;
    int Quotient(int a,int b) => a/b;
    int Zero() => 0;
    public int Run(int n) => 2*n + Delta(Delta(n,3),Quotient(12,n)) + Zero();
  }`;
  for (const maxDepth of [1,2]) {
    const app = new CSharpInterpreter({maxDepth}).create(body);
    try {
      for (let i=1;i<=70;i++) {
        if (maxDepth===1) assert.throws(()=>app.invoke('Run',i),/Call depth limit/);
        else assert.equal(app.invoke('Run',i),3*i-3-Math.trunc(12/i));
      }
      if (maxDepth===2) assert.throws(()=>app.invoke('Run',0),e=>e.value?.Name==='DivideByZeroException');
    } finally { app.dispose(); }
  }
});

test('warm loops with pure helpers charge the same steps before committing every field write',()=>{
  const body=`class Work {
    int value;
    int Scale(int a, int b) => 2*a+b;
    int Run(int n) { value=0; for(int i=1;i<=n;++i) value+=Scale(i,value); return value; }
    int Read() => value;
  }`;
  function run(diagnostics,maxSteps) {
    const app = new CSharpInterpreter({diagnostics,maxSteps}).create(body);
    try {
      for (let i=0;i<30;i++) app.invoke('Run',0);
      let result;
      try { result=app.invoke('Run',3); }
      catch(error) { assert.match(error.message,/Step limit/); result='limit'; }
      return [result,app.invoke('Read')];
    } finally { app.dispose(); }
  }
  for (let n=18;n<=80;n++) assert.deepEqual(run(false,n),run(true,n),'steps '+n);
  assert.deepEqual(run(false,120),[22,22]);
});

test('warm callers retain ordinary dispatch for helpers with side effects, overloads and overrides',()=>{
  const app = new CSharpInterpreter().create(`
    class Base {
      public virtual int Score(int n) => n;
      public int Run(int n) => Score(n);
    }
    class Derived : Base {
      int clicks;
      public override int Score(int n) => n+1;
      int Update(int n) { clicks+=n; return clicks; }
      int Pick(int n)=>2*n;
      int Pick(string n)=>-1;
      public int Read(int n) => Pick(Update(n)) + clicks;
    }`,'Derived');
  try {
    for (let n=1;n<=90;n++) {
      assert.equal(app.invoke('Run',n),n+1);
      assert.equal(app.invoke('Read',2),6*n);
    }
  } finally { app.dispose(); }
});

test('compiled fields and auto-properties rebind to every session receiver',t=>{
  const body=`class Counter {
    int total;
    int Previous { get; set; }
    public int Add(int n) { Previous=total; total+=n; return Previous+total; }
    public int Get() => total;
  }`;
  const type=new CSharpInterpreter().parse(body).classes[0];
  const lookup=sourceBytecode(()=>{},(owner,key)=>owner.fields.find(f=>f.name===key));
  const method=type.methods.find(m=>m.name==='Add');
  for (let i=0;i<24;i++) lookup(method,type);
  assert.deepEqual(lookup(method,type).fields.map(f=>f.name),['Previous','total']);
  const session=new CSharpInterpreter().createSession(body);
  t.after(()=>session.dispose());
  const first=session.create('Counter'), second=session.create('Counter');
  for (let i=0;i<120;i++) {
    assert.equal(first.invoke('Add',1),2*i+1);
    assert.equal(second.invoke('Add',-3),-3*(2*i+1));
  }
  assert.equal(first.invoke('Get'),120);
  assert.equal(second.invoke('Get'),-360);
});

test('warm field stores survive later faults at the same step as interpreted writes',()=>{
  const body=`class C {
    int Value { get; set; } = 11;
    public int Run(int n) { Value=n; Value+=80/n; return Value; }
    public int Get() => Value;
  }`;
  function run(diagnostics,maxSteps) {
    const app=new CSharpInterpreter({diagnostics,maxSteps}).create(body);
    try {
      function attempt(n) {
        try { return app.invoke('Run',n); }
        catch (error) {
          if (error instanceof RangeError && /Step limit/.test(error.message)) return 'limit';
          if (error.value?.Name==='DivideByZeroException') return 'divide';
          throw error;
        }
      }
      for (let i=0;i<30;i++) attempt(2);
      return [attempt(5),app.invoke('Get'),attempt(0),app.invoke('Get')];
    } finally { app.dispose(); }
  }
  for (let n=6;n<=18;n++) assert.deepEqual(run(false,n),run(true,n),'steps '+n);
  assert.deepEqual(run(false,100),[21,21,'divide',0]);
});

test('custom accessors and hidden fields keep their ordinary dispatch after warmup',()=>{
  const app=new CSharpInterpreter().create(`
    class Base {
      int value = 5;
      public int Add(int x) { value+=x; return value; }
    }
    class Derived : Base {
      new int value = 10;
      int Computed { get { value++; return value; } }
      public int Read(int n) => Computed + n;
    }`,'Derived');
  try {
    for (let i=1;i<=80;i++) {
      assert.equal(app.invoke('Add',2),5+2*i);
      assert.equal(app.invoke('Read',3),13+i);
    }
  } finally { app.dispose(); }
});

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

test('compiled Boolean branches charge only visited tests and decline unsupported operands',()=>{
  const methods = new CSharpInterpreter().parse(`class Work {
    int Guard(int x,int y) {
      if (!(x==0 || y/x<2) && true) return 7;
      return 3;
    }
    int Literal(int x) {
      if (false && 1/x>0 || !false) return x;
      return 1/x;
    }
    int Call(int x) { if (true || Literal(x)>0) return 1; return 2; }
    int SideEffect(int x) { if (x==0 || ++x>1) return x; return 0; }
    int Unknown(int x) { if (!Other) return x; return 0; }
    int Bitwise(int x) { if (x==0 & x!=1) return x; return 0; }
  }`).classes[0].methods;
  let cost=0;
  const lookup = sourceBytecode(n=>cost+=n);
  const plans = methods.map(method=>{
    for (let i=0;i<23;i++) lookup(method);
    return lookup(method);
  });
  const [guard,literal,...unsupported] = plans;
  for (const [x,y,result,ticks] of [[0,0,3,10],[2,3,3,15],[2,6,7,16]]) {
    cost=0;
    assert.equal(guard([x,y]),result);
    assert.equal(cost,ticks);
  }
  cost=0;
  assert.throws(()=>guard([-1,min]),error=>error.value?.Name==='OverflowException');
  assert.equal(cost,12);
  assert.equal(literal([0]),0);
  for (const plan of unsupported) assert.equal(plan,undefined);
});

test('warm short-circuit conditions in branches and loops match diagnostics at step and division boundaries',()=>{
  const body=`class Work {
    int Run(int n,int d) {
      int total=0;
      for (int i=0; i<n && (i<2 || !(i>=d)); ++i) total+=i;
      while (!(n<=0 || n==d) && true) n--;
      if ((d==0 && n!=0) || !(n/d>1 || false)) return total;
      return -1;
    }
  }`;
  const lookup = sourceBytecode(()=>{});
  const method = new CSharpInterpreter().parse(body).classes[0].methods[0];
  for (let i=0;i<23;i++) lookup(method);
  assert.equal(typeof lookup(method),'function');
  function run(app,n,d) {
    try { return app.invoke('Run',n,d); }
    catch (error) {
      if (error.value?.Name==='DivideByZeroException') return 'divide';
      assert.match(error.message,/Step limit/);
      return 'limit';
    }
  }
  for (const maxSteps of [10,20,25,30,31,32,33,34,35,36,37,38,39,40,45,50,60,75,90,120,200]) {
    const app = new CSharpInterpreter({maxSteps}).create(body);
    const traced = new CSharpInterpreter({maxSteps,diagnostics:true}).create(body);
    try {
      for (let i=0;i<24;i++) run(app,-1,0);
      for (const [n,d] of [[-1,0],[0,0],[3,0],[1,1],[4,2],[5,7],[-5,-2]])
        assert.equal(run(app,n,d),run(traced,n,d),maxSteps+' / '+n+' / '+d);
    } finally { app.dispose(); traced.dispose(); }
  }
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
    fault(method,min,-0,'DivideByZeroException');
    fault(method,min,-1,'OverflowException');
  }
  // JS division and remainder can produce negative zero. Compare both
  // execution paths to exact integral results, including the Int32 limits.
  for (const [x,y] of [[-1,2],[0,-1],[-4,2],[min,1],[min,min],[max,min],[min,max],[max,-1]]) {
    check('Quotient',x,y,Number(BigInt(x)/BigInt(y)));
    check('Remainder',x,y,Number(BigInt(x)%BigInt(y)));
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
