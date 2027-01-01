import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const prelude = `using System; using System.Reflection.Emit;
  class App {
    public object Run() {
      var m = new DynamicMethod("demo",typeof(int),new[]{typeof(int)});
      var il = m.GetILGenerator();
`;
const make = 'return m.CreateDelegate(typeof(Func<int,int>));';
async function build(t,body,options) {
  const app = await new CSharpInterpreter(options).createAsync(prelude+body+'}}');
  t.after(()=>app.dispose());
  return app;
}

test('emit is lazy and delegates are sealed, reusable and session bound',async t=>{
  const code = 'il.Emit(OpCodes.Ldarg_0); il.Emit(OpCodes.Ldc_I4,7); il.Emit(OpCodes.Add); il.Emit(OpCodes.Ret);';
  const sync = new CSharpInterpreter().create(prelude+code+make+'}}');
  t.after(()=>sync.dispose());
  assert.throws(()=>sync.invoke('Run'),/Unavailable/);
  const app = await build(t,code+make);
  const add = app.invoke('Run');
  assert.equal(add(10),17);
  assert.equal(add(-7),0);
  assert.throws(()=>add({valueOf(){ throw Error('coercion'); }}),/Invalid dynamic method/);
  assert.throws(()=>add(),/arity/);
  app.dispose();
  assert.throws(()=>add(1),/disposed/);
  const sealed = await build(t,code+'m.CreateDelegate(typeof(Func<int,int>)); il.Emit(OpCodes.Nop); return null;');
  assert.throws(()=>sealed.invoke('Run'),/sealed/);
});

test('verification rejects invalid stacks, signatures, branches and owners',async t=>{
  for (const [body,error] of [
    ['il.Emit(OpCodes.Add);',/underflow/],
    ['il.Emit(OpCodes.Ldarg_1);',/index/],
    ['il.Emit(OpCodes.Ldc_R8,1.0); il.Emit(OpCodes.Ret);',/type/],
    ['il.Emit(OpCodes.Br,il.DefineLabel());',/label/],
    ['var l=il.DefineLabel(); il.Emit(OpCodes.Ldarg_0); il.Emit(OpCodes.Brtrue,l); il.Emit(OpCodes.Ldarg_0); il.MarkLabel(l); il.Emit(OpCodes.Ldc_I4_1); il.Emit(OpCodes.Ret);',/stack at branch/],
    ['var l=il.DefineLabel(); il.MarkLabel(l); il.Emit(OpCodes.Ldarg_0); il.Emit(OpCodes.Br,l);',/stack at branch/],
    ['il.Emit(OpCodes.Ldc_I4_1); il.Emit(OpCodes.Dup); il.Emit(OpCodes.Ret);',/Unexpected stack/],
    ['il.Emit(OpCodes.Ldarg_0);',/missing return/],
    ['il.Emit(OpCodes.Ldarg_0); il.Emit(OpCodes.Ret); m.CreateDelegate(typeof(Func<double,int>));',/signature/],
    ['il.Emit(OpCodes.Ldind_I4);',/Unavailable member/],
    ['il.Emit(OpCodes.Callvirt,typeof(Math).GetMethod("Sqrt"));',/method operand/],
    ['il.Emit(OpCodes.Call,typeof(App).GetMethod("Secret",System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static));',/method operand/],
    ...['Ldloc','Br'].map(op=>['var other=new DynamicMethod("x",typeof(void),Type.EmptyTypes).GetILGenerator(); il.Emit(OpCodes.'+op+',other.'+(op==='Br'?'DefineLabel()':'DeclareLocal(typeof(int))')+');',/owner/])
  ]) {
    const app = await build(t,body+make+'} private static int Secret(){return 1;');
    assert.throws(()=>app.invoke('Run'),error,body);
  }
});

test('emitted loops share the interpreter step budget and cannot escape via returned delegates',async t=>{
  const loop = 'var l=il.DefineLabel(); il.MarkLabel(l); il.Emit(OpCodes.Br,l);';
  const app = await build(t,loop+make,{maxSteps:300});
  assert.throws(()=>app.invoke('Run')(1),/Step limit/);
  const nested = await build(t,loop+'var f=(Func<int,int>)m.CreateDelegate(typeof(Func<int,int>)); return f(0);',{maxSteps:300});
  assert.throws(()=>nested.invoke('Run'),/Step limit/);
});

test('emitted calls share the depth limit and bind only their own session state',async t=>{
  const source = `
    using System;
    using System.Reflection.Emit;
    class App {
      static Func<int,int> next;
      static int calls;
      public static int Step(int n) { calls++; return n == 0 ? calls : next(n - 1); }
      public int Run(int n) {
        var m = new DynamicMethod("demo",typeof(int),new[]{typeof(int)});
        var il = m.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Call,typeof(App).GetMethod("Step"));
        il.Emit(OpCodes.Ret);
        next = (Func<int,int>)m.CreateDelegate(typeof(Func<int,int>));
        return next(n);
      }
    }`;
  const engine = new CSharpInterpreter({maxDepth:20});
  const a = await engine.createAsync(source), b = await engine.createAsync(source);
  t.after(()=>{ a.dispose(); b.dispose(); });
  assert.equal(a.invoke('Run',2),3);
  assert.equal(a.invoke('Run',0),4);
  assert.equal(b.invoke('Run',0),1);
  assert.throws(()=>b.invoke('Run',200),/depth limit/);
});

test('method and opcode capabilities cannot cross sessions or be forged by a host object',async t=>{
  const fake = {get Name(){throw Error('host probe');},get IsStatic(){throw Error('host probe');}};
  for (const [source,body,error] of [
    ['return OpCodes.Add;','il.Emit(token);',/opcode/],
    ['return typeof(Math).GetMethod("Sqrt");','il.Emit(OpCodes.Call,token);',/method operand/]
  ]) {
    const foreign = (await build(t,source)).invoke('Run');
    for (const token of [fake,foreign]) {
      const app = await build(t,body+make,{globals:{token}});
      assert.throws(()=>app.invoke('Run'),error);
    }
  }
});
