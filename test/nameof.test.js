import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter,parse} from '../src/index.js';

function run(t,source) {
  const instance = new CSharpInterpreter().create(source,'C');
  t.after(()=>instance.dispose());
  return instance.invoke('M');
}

test('a method named nameof binds before the operator and evaluates the operand once', t=>{
  assert.equal(run(t,`
    class C {
      int reads;
      int Value => ++reads;
      int nameof(int n) => n + 4;
      public int M() => nameof(this.Value) * 10 + reads;
    }`),51);
  assert.equal(run(t,`
    class C {
      int nameof(int n) => n + 1;
      public int M() { int x = 4; return nameof(x); }
    }`),5);
});

test('local functions, delegates and captured locals named nameof take precedence in their scope', t=>{
  assert.equal(run(t,`
    class C {
      public int M() {
        int x = 4;
        return nameof(x);
        int nameof(int n) => n + 1;
      }
    }`),5);
  assert.equal(run(t,`
    class C {
      public string M() {
        int x = 4;
        string text = nameof(x);
        {
          System.Func<int,int> nameof = n => n * 2;
          System.Func<int> read = () => nameof(x);
          text += read();
        }
        return text + nameof(x);
      }
    }`),'x8x');
});

test('inherited, statically imported and delegate-valued members can shadow nameof', t=>{
  assert.equal(run(t,`
    class B { protected int nameof(int n) => n * 2; }
    class C : B { public int M(){ int x = 4; return nameof(x); } }
  `),8);
  assert.equal(run(t,`
    using static Ops;
    static class Ops { public static int nameof(int n) => n * 3; }
    class C { public int M(){ int x = 4; return nameof(x); } }
  `),12);
  assert.equal(run(t,`
    class C {
      System.Func<int,int> nameof => x => x + 3;
      public int M(){ int x = 4; return nameof(x); }
    }`),7);
});

test('operator lookup leaves non-callable properties and operands unevaluated', t=>{
  const source = `
    using System.Collections.Generic;
    class C {
      int reads;
      int nameof => ++reads;
      int Value => ++reads;
      public string M() => nameof(Value) + nameof(this.Value) + nameof(Dictionary<,>) + reads;
    }`;
  assert.equal(run(t,source),'ValueValueDictionary0');
  const body = parse('class C { string M() => nameof(M); }').classes[0].methods[0].body;
  assert.deepEqual(body.expr,{kind:'literal',value:'M'});
});
