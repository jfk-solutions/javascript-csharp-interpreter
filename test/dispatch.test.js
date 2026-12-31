import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

test('base calls start above the lexical owner and preserve receiver identity',()=>{
  const instance = new CSharpInterpreter().create(`
    class A {
      public int x;
      public A(){ x=3; }
      public int Read()=>this.x;
      public virtual int Score()=>1;
      public virtual int Label=>1;
    }
    class B:A {
      public new int x=4;
      public override int Score()=>base.Score()+2;
      public override int Label=>base.Label+2;
    }
    class D:B {
      public override int Score()=>base.Score()+3;
      public override int Label=>base.Label+3;
    }
    class App { int Run(){var d=new D();return d.x*1000+d.Read()*100+d.Score()*10+d.Label;} }
  `,'App');
  assert.equal(instance.invoke('Run'),4366);
});

test('named arguments and optional defaults use the signature at the call site',()=>{
  const instance = new CSharpInterpreter().create(`
    class A {public virtual int M(int n=1)=>n;}
    class B:A {public override int M(int b=2)=>b+3;}
    class App {int Run(){A a=new B();return a.M()*10+a.M(n:3);}}
  `,'App');
  assert.equal(instance.invoke('Run'),46);
});

test('hidden interface implementations and inherited indexer overloads retain their original slots',()=>{
  const instance = new CSharpInterpreter().create(`
    interface I { int M(); }
    interface J { int F()=>3; }
    class A:I {public int M()=>1; public int this[int i]=>4;}
    class B:A,J {public new int M()=>2; public int this[string s]=>5;}
    class App {
      int Interface(){I a=new B();return a.M();}
      int Default(){J d=new B();return d.F();}
      int Index(){var b=new B();return b[1]*10+b["x"];}
    }
  `,'App');
  assert.equal(instance.invoke('Default'),3);
  assert.equal(instance.invoke('Index'),45);
  assert.equal(instance.invoke('Interface'),1);
});
