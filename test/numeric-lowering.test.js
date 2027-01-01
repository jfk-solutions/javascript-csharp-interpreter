import test from 'node:test';
import assert from 'node:assert/strict';
import { verify, execute } from '../src/cil/program.js';
import { lowerNumeric } from '../src/cil/numeric-registers.js';

function compile(ops,parameters,result,{locals=[],fields=0,joins=false}={}) {
  const depths = joins ? [] : undefined;
  const program = verify(ops.map(([op,arg])=>({op,arg})),parameters,locals,result,
    ()=>{},()=>false,64,depths);
  let cost = 0;
  const run = lowerNumeric(program,program.map(()=>1),parameters.length,locals.length,
    n=>cost+=n,fields,depths);
  function compare(args) {
    let expectedCost = 0;
    const expected = execute(program,args,locals,()=>expectedCost++);
    cost = 0;
    const value = run(args);
    assert.equal(value,expected);
    assert.equal(cost,expectedCost);
    return value;
  }
  return {run,compare};
}

test('lowered mixed arithmetic wraps before widening, preserves fractions and handles special doubles',()=>{
  const {compare} = compile([
    ['Ldarg',0],['Ldc_I4',1],['Add'],['Conv_R8'],['Ldc_R8',0.5],['Mul'],['Stloc',0],
    ['Ldloc',0],['Ldarg',1],['Add'],['Neg'],['Ldc_R8',0.25],['Sub'],['Ret']
  ],['int','double'],'double',{locals:['double']});
  assert.equal(compare([2147483647,0]),1073741823.75);
  assert.equal(compare([2,0.125]),-1.875);
  for (const op of ['Add','Sub','Mul','Div','Rem']) {
    const plan = compile([['Ldarg',0],['Ldarg',1],[op],['Ret']],['double','double'],'double');
    for (const args of [[1,-0],[-0,3],[0,0],[1,3],[5.75,-2.5],[1e308,2],[Infinity,0],[NaN,1]])
      plan.compare(args);
  }
});

test('unordered floating branches and signed zero constants survive a non-empty stack join',()=>{
  for (const op of ['Blt_Un','Ble_Un','Bgt_Un','Bge_Un','Beq','Bne_Un','Bge','Blt']) {
    const {compare} = compile([
      ['Ldc_R8',1],['Ldarg',0],['Ldarg',1],[op,6],
      ['Ldc_R8',0],['Br',7],['Ldc_R8',-0],['Div'],['Ret']
    ],['double','double'],'double',{joins:true});
    for (const args of [[1,2],[2,1],[-0,0],[NaN,1],[1,NaN],[NaN,NaN]]) compare(args);
    if (op.endsWith('_Un')) assert.equal(compare([NaN,0]),-Infinity);
  }
});

test('Starg publishes field writes with their verified types before an integer fault',()=>{
  const {run} = compile([
    ['Ldarg',0],['Conv_R8'],['Ldc_R8',0.5],['Add'],['Starg',1],
    ['Ldarg',0],['Starg',2],['Ldc_I4',1],['Ldarg',0],['Div'],['Ret']
  ],['int','double','int'],'int',{fields:2});
  const writes = [];
  const cells = [1,2].map(slot=>({get:()=>0,set:(value,type)=>writes.push([slot,value,type])}));
  assert.throws(()=>run([0],cells),error=>error.value?.Name==='DivideByZeroException');
  assert.deepEqual(writes,[[1,0.5,'double'],[2,0,'int']]);
});

test('the numeric subset declines Int64 conversions and unsigned Int32 branch opcodes',()=>{
  assert.equal(compile([['Ldarg',0],['Conv_R8'],['Ret']],['long'],'double').run,undefined);
  assert.equal(compile([
    ['Ldarg',0],['Ldarg',1],['Bge_Un',5],['Ldc_I4',0],['Ret'],['Ldc_I4',1],['Ret']
  ],['int','int'],'int').run,undefined);
});
