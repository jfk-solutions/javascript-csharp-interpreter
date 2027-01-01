import test from 'node:test';
import assert from 'node:assert/strict';
import { math } from '../src/clr/system/math.js';
import { readTables } from '../src/managed/tables.js';
import { readHeaps } from '../src/managed/heaps.js';
import { resolveMath } from '../src/managed/math.js';

const member=0x0a000001;
const runtimeKey='b03f5f7f11d50a3a';

// A single TypeRef, MemberRef and AssemblyRef in genuine #~ row layout.
// Test metadata only, without loading or generating a platform assembly.
function metadata({assembly='System.Runtime',key=runtimeKey,culture='',flags=0,
  namespace='System',type='Math',name='Abs',signature=[0,1,8,8],parent=9,scope=6}={}) {
  const strings=[0],blobs=[0];
  function text(value) {
    if (!value) return 0;
    const index=strings.length;
    strings.push(...Buffer.from(value),0);
    return index;
  }
  function blob(bytes) {
    const index=blobs.length;
    blobs.push(bytes.length,...bytes);
    return index;
  }
  const tables=Buffer.alloc(24+12+6+6+20);
  tables.writeBigUInt64LE((1n<<1n)|(1n<<10n)|(1n<<35n),8);
  for (const offset of [24,28,32]) tables.writeUInt32LE(1,offset);
  let at=36;
  for (const value of [scope,text(type),text(namespace),parent,text(name),blob(signature),
    11,0,0,0,flags&65535,flags>>>16,blob(Buffer.from(key,'hex')),text(assembly),text(culture),0])
    at=tables.writeUInt16LE(value,at);
  const streams=new Map([['#~',tables],['#Strings',Uint8Array.from(strings)],['#Blob',Uint8Array.from(blobs)]]);
  return {tables:readTables(streams),heaps:readHeaps(streams)};
}

test('managed Math calls use CLR overload metadata for integral widths and rounding',()=>{
  const abs=resolveMath(member,metadata(),math);
  assert.deepEqual(abs.parameters,['int']);
  assert.equal(abs.result,'int');
  assert.equal(abs.invoke([-33]),33);
  assert.throws(()=>abs.invoke([-2147483648]),e=>e.value?.Name==='OverflowException');
  assert.throws(()=>abs.invoke([]),/argument count/);
  const big=resolveMath(member,metadata({name:'BigMul',signature:[0,2,11,9,9]}),math);
  assert.equal(big.invoke([4294967295,4294967295]),18446744065119617025n);
  const round=resolveMath(member,metadata({name:'Round',signature:[0,2,13,13,8]}),math);
  assert.equal(round.invoke([2.5,0]),2);
  const clamp=resolveMath(member,metadata({name:'Clamp',signature:[0,3,10,10,10,10]}),math);
  assert.equal(clamp.invoke([9007199254740993n,1,9007199254740992n]),9007199254740992n);
});

test('managed Math scope checks the assembly token for each supported framework identity',()=>{
  for (const [assembly,key] of [
    ['System.Runtime',runtimeKey],['System.Runtime.Extensions',runtimeKey],
    ['mscorlib','b77a5c561934e089'],['System.Private.CoreLib','7cec85d7bea7798e']
  ]) {
    const sqrt=resolveMath(member,metadata({assembly,key,name:'Sqrt',signature:[0,1,13,13]}),math);
    assert.equal(sqrt.invoke([9]),3);
    assert.throws(()=>resolveMath(member,metadata({assembly,key:'0000000000000000'}),math));
  }
  for (const invalid of [{key:''},{key:runtimeKey+'ff'},{assembly:'mscorlib'},{assembly:'Other'},
    {culture:'de-DE'},{flags:1},{namespace:'Other'},{type:'MathF'},{scope:4},{scope:10},
    {scope:2},{parent:8},{parent:17},{parent:1}])
    assert.throws(()=>resolveMath(member,metadata(invalid),math));
});

test('managed Math rejects invalid tokens, non-static signatures and arbitrary host members',()=>{
  const input=metadata();
  for (const token of [0,0x06000001,0x0a000000,member+1,member+0.5,member+2**32])
    assert.throws(()=>resolveMath(token,input,math));
  for (const name of ['PI','constructor','__proto__','toString','random','Abs '])
    assert.throws(()=>resolveMath(member,metadata({name}),math));
  for (const signature of [[32,1,8,8],[5,1,8,8],[0,1,8,8,0],[0,1,13,8],[0,1,9,9],[0,1,8,14],[0,2,8,8,8]])
    assert.throws(()=>resolveMath(member,metadata({signature}),math));
  let accessed=false;
  assert.throws(()=>resolveMath(member,input,{get Abs(){ accessed=true; }}));
  assert.equal(accessed,false);
});
