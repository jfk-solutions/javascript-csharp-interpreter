import test from 'node:test';
import assert from 'node:assert/strict';
import {verify,execute} from '../src/cil/program.js';

const op = (op,arg)=>({op,arg});
const tick = ()=>{};
const assignable = (target,source)=>target===source;
const check = (code,result='void',parameters=[],maxStack=undefined)=>
  verify(code,parameters,[],result,tick,assignable,maxStack);
const run = (program,args=[])=>execute(program,args,[],tick);
const invalid = error=>error.value?.Name==='InvalidProgramException';

test('verified Int32 dispatch wraps exactly and keeps internal instructions private',()=>{
  for (const [name,a,b,expected] of [
    ['Add',2147483647,1,-2147483648],
    ['Sub',-2147483648,1,2147483647],
    ['Mul',2147483647,2147483647,1]
  ]) {
    const code = [op('Ldarg',0),op('Ldarg',1),op(name),op('Ret')];
    const program = check(code,'int',['int','int']);
    let steps=0;
    assert.equal(execute(program,[a,b],[],()=>steps++),expected);
    assert.equal(steps,4);
    assert.throws(()=>check([...code.slice(0,2),op(name+'_I4'),op('Ret')],'int',['int','int']),invalid);
    assert.equal(run(check(code,'double',['double','double']),[a,b]),
      name==='Add' ? a+b : name==='Sub' ? a-b : a*b);
  }
});

test('signed branch dispatch preserves operand order, equality and unordered doubles',()=>{
  for (const [name,compare] of Object.entries({
    Ble:(a,b)=>a<=b, Blt:(a,b)=>a<b, Bge:(a,b)=>a>=b, Bgt:(a,b)=>a>b
  })) {
    const code = [op('Ldarg',0),op('Ldarg',1),op(name,5),op('Ldc_I4',0),op('Ret'),op('Ldc_I4',1),op('Ret')];
    for (const [type,values] of [['int',[-1,0,1]],['double',[NaN,1,2]],['long',[1n,9007199254740992n,9007199254740993n]]]) {
      const program = check(code,'int',[type,type]);
      for (const a of values) for (const b of values)
        assert.equal(run(program,[a,b]),Number(compare(a,b)));
    }
  }
});

test('declared maxStack limits reachable depth and cannot raise the runtime ceiling',()=>{
  assert.equal(run(check([op('Ret')],'void',[],0)),undefined);
  const sum = [op('Ldc_I4',3),op('Dup'),op('Add'),op('Ret')];
  assert.equal(run(check(sum,'int',[],2)),6);
  for (const limit of [0,1,-1,65536,1.5,NaN,null])
    assert.throws(()=>check(sum,'int',[],limit),invalid);
  const deep = [...Array(257).fill(op('Ldnull')),...Array(257).fill(op('Pop')),op('Ret')];
  assert.throws(()=>check(deep),invalid);
  assert.throws(()=>check(deep,'void',[],65535),invalid);
});

test('fallthrough and return shapes are verified without requiring a reachable return',()=>{
  for (const [body,result] of [
    [[]], [[op('Nop')]], [[op('Ret'),op('Nop')]],
    [[op('Ldc_I4',1),op('Brtrue',0)]], [[op('Ldc_I4',0),op('Switch',[0])]],
    [[op('Ret')],'int'], [[op('Ret',1)]], [[op('Ldnull'),op('Ret')],'int'],
    [[op('Ldc_I4',1),op('Ret')]], [[op('Ldc_I4',1),op('Dup'),op('Ret')],'int']
  ]) assert.throws(()=>check(body,result),invalid);
  const loop = check([op('Br',0)],'int',[],0);
  let steps = 3;
  assert.throws(()=>execute(loop,[],[],()=>{if (--steps===0) throw Error('budget');}),/budget/);
});

test('invalid instructions and malformed operands fail even after an unconditional return',()=>{
  for (const instruction of [
    op('Unknown'),op('Br',3),op('Ldloc',0),op('Switch',new Array(1)),op('Switch',null),
    op('Call',123),op('Callvirt',{inputs:[],result:'void',invoke(){}}),op('Ldstr',17),
    op('Ldc_I4',2**31),op('Ldc_I8',1n<<63n),op('Ldc_R8','1')
  ]) assert.throws(()=>check([op('Ret'),instruction,op('Ret')]),invalid);
});

test('decoded bodies can be verified repeatedly and verified operands are isolated from later fixups',()=>{
  const targets = [4];
  const binding = {inputs:['int'],result:'int',invoke:([n])=>n+1};
  const code = Object.freeze([
    op('Ldarg',0),op('Switch',targets),op('Ldc_I4',0),op('Ret'),
    op('Ldc_I4',41),op('Call',binding),op('Ret')
  ].map(Object.freeze));
  const first = check(code,'int',['int']);
  const second = check(code,'int',['int']);
  assert.deepEqual(first,second);
  targets[0] = 2;
  binding.inputs.length = 0;
  binding.invoke = ()=>-1;
  for (const program of [first,second]) {
    assert.equal(run(program,[0]),42);
    assert.equal(run(program,[1]),0);
  }
});

test('starg updates only the current invocation and leaves reusable inputs intact',()=>{
  const code = [op('Ldarg',0),op('Ldc_I4',1),op('Add'),op('Starg',0),op('Ldarg',0),op('Ret')];
  const program = check(code,'int',['int']);
  const values = Object.freeze([6]);
  assert.equal(run(program,values),7);
  assert.equal(run(program,values),7);
});

test('cgt.un against null checks identity without coercion and brfalse handles wide zero',()=>{
  const ref = {IsValueType:false};
  const program = check([op('Ldarg',0),op('Ldnull'),op('Cgt_Un'),op('Ret')],'int',[ref]);
  assert.equal(run(program,[null]),0);
  assert.equal(run(program,['']),1);
  assert.equal(run(program,[{valueOf(){ throw Error('unexpected coercion'); }}]),1);
  const branch = check([
    op('Ldarg',0),op('Brfalse',4),op('Ldc_I4',1),op('Ret'),op('Ldc_I4',0),op('Ret')
  ],'int',['long']);
  assert.equal(run(branch,[0n]),0);
  assert.equal(run(branch,[1n<<40n]),1);
});
