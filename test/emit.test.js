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

test('emitted Boolean delegates use int32 comparisons and retain exact signatures',async t=>{
  const app = await new CSharpInterpreter().createAsync(`
    using System;
    using System.Reflection.Emit;
    class App {
      public static bool Flip(bool b) => !b;
      object Equal() {
        var m = new DynamicMethod("eq",typeof(bool),new[]{typeof(int),typeof(int)});
        var il = m.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Ldarg_1);
        il.Emit(OpCodes.Ceq);
        il.Emit(OpCodes.Ret);
        return m.CreateDelegate(typeof(Func<int,int,bool>));
      }
      object Toggle(bool wrong) {
        var m = new DynamicMethod("toggle",typeof(bool),new[]{typeof(bool)});
        var il = m.GetILGenerator();
        il.Emit(OpCodes.Ldarg_0);
        il.Emit(OpCodes.Call,typeof(App).GetMethod("Flip"));
        il.Emit(OpCodes.Ret);
        if (wrong) return m.CreateDelegate(typeof(Func<int,int>));
        return m.CreateDelegate(typeof(Func<bool,bool>));
      }
    }`);
  t.after(()=>app.dispose());
  const equal = app.invoke('Equal');
  assert.equal(equal(7,7),true);
  assert.equal(equal(7,-7),false);
  const toggle = app.invoke('Toggle',false);
  assert.equal(toggle(true),false);
  assert.equal(toggle(false),true);
  assert.throws(()=>toggle(1),/Invalid dynamic method/);
  assert.throws(()=>app.invoke('Toggle',true),/signature mismatch/);
});

test('Boolean locals truncate to one byte and branches target the store conversion',async t=>{
  const app = await build(t,`
    var bit = il.DeclareLocal(typeof(bool));
    if (bit.LocalType != typeof(bool)) throw new Exception("wrong type");
    var store = il.DefineLabel();
    var done = il.DefineLabel();
    il.Emit(OpCodes.Ldarg_0);
    il.Emit(OpCodes.Br_S,store);
    il.MarkLabel(store);
    il.Emit(OpCodes.Stloc,bit);
    il.Emit(OpCodes.Br,done);
    il.MarkLabel(done);
    il.Emit(OpCodes.Ldloc,bit);
    il.Emit(OpCodes.Ret);
  `+make);
  const read = app.invoke('Run');
  assert.deepEqual([read(256),read(257),read(-1),read(2)],[0,1,255,2]);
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

test('emitted calls resolve public abstract and interface slots only through virtual dispatch',async t=>{
  const contract = 'interface I { int Read(); }';
  const abstract = 'abstract class I { public abstract int Read(); }';
  const concrete = 'class I { public virtual int Read()=>1; }';
  const override = 'public override int Read()=>2;';
  for (const [base,implementation,opcode,expected] of [
    [abstract,override,'Callvirt',2],
    [contract,'public int Read()=>3;','Callvirt',3],
    [contract,'int I.Read()=>4;','Callvirt',4],
    ['interface I { int Read()=>5; }','','Callvirt',5],
    [concrete,override,'Call',1],
    [concrete,override,'Callvirt',2],
    [contract,'public int Read()=>6;','Call',/method operand/],
    [abstract,override,'Call',/method operand/],
    [contract,'private int Read()=>7;','Callvirt',/No concrete implementation/],
    [concrete,'private override int Read()=>8;','Callvirt',/CS0507/]
  ]) {
    const app = await new CSharpInterpreter().createAsync(`
      using System;
      using System.Reflection.Emit;
      ${base}
      class Child:I { ${implementation} }
      class App {
        int Run() {
          var m = new DynamicMethod("read",typeof(int),new[]{typeof(I)});
          var il = m.GetILGenerator();
          il.Emit(OpCodes.Ldarg_0);
          il.Emit(OpCodes.${opcode},typeof(I).GetMethod("Read"));
          il.Emit(OpCodes.Ret);
          var f = (Func<I,int>)m.CreateDelegate(typeof(Func<I,int>));
          return f(new Child());
        }
      }`,'App');
    t.after(()=>app.dispose());
    if (expected instanceof RegExp) assert.throws(()=>app.invoke('Run'),expected);
    else assert.equal(app.invoke('Run'),expected);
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
