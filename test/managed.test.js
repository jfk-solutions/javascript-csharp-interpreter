import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadAssembly} from '@jfk-solutions/javascript-csharp-interpreter/managed';

const bytes = Buffer.from(readFileSync(new URL('./fixtures/managed.b64',import.meta.url),'utf8'),'base64');
const type = 'Samples.Calculator';

test('load a .NET Release assembly and execute selected typed methods in JavaScript',()=>{
  const data = bytes.slice().map(b=>b);
  const a = loadAssembly(data);
  data.fill(0);
  assert.equal(a.name,'ManagedFixture');
  assert.equal(a.methods.length,11);
  assert.ok(Object.isFrozen(a.methods[0].parameters));
  const add = a.bind(type,'Add',['int','int']);
  assert.equal(add(10,20),30);
  assert.equal(add(2147483647,1),-2147483648);
  assert.equal(a.bind(type,'Twice',['int'])(21),42);
  const sum = a.bind(type,'Sum',['int']);
  assert.deepEqual([sum(100),sum(0),sum(5)],[5050,0,15]);
  assert.equal(a.bind(type,'Root',['double'])(144),12);
  const label = a.bind(type,'Label',['bool']);
  assert.deepEqual([label(true),label(false)],['yes','no']);
  assert.equal(a.bind(type,'Wide',['long'])(9007199254740993n),9007204254740993n);
  assert.equal(a.bind(type,'Half',['uint'])(0xffffffff),0x7fffffff);
  assert.equal(a.bind(type,'Identity',['int'])(123),123);
  assert.equal(a.bind(type,'Identity',['long'])(9223372036854775807n),9223372036854775807n);
  assert.equal(a.bind(type,'Recursive',['int'])(12),12);
  a.dispose();
  assert.throws(()=>sum(1),/disposed/);
  assert.throws(()=>a.bind(type,'Add',['int','int']),/disposed/);
});

test('reject private methods, unsupported signatures and coercive calls',()=>{
  const a = loadAssembly(bytes);
  for (const [name,args] of [['DoubleValue',['int']],['ArrayLength',['int[]']],['Add',['long','long']],['Identity',[]]])
    assert.throws(()=>a.bind(type,name,args),/Unavailable/);
  const identity = a.bind(type,'Identity',['long']);
  for (const bad of [false,null,{},2**53,1.5,2n**63n,'3']) assert.throws(()=>identity(bad),TypeError);
  assert.throws(()=>identity(1,2),/arity/);
  assert.throws(()=>a.bind(type,'Half',['uint'])(-1),TypeError);
  assert.throws(()=>a.bind(type,'Label',['bool'])(1),TypeError);
  const args = ['int'];
  args[Symbol.iterator] = ()=>assert.fail('Must not call custom iterator');
  assert.equal(a.bind(type,'Identity',args)(10),10);
  Object.defineProperty(args,0,{get:()=>assert.fail('Must not call getter')});
  assert.throws(()=>a.bind(type,'Identity',args),TypeError);
  a.dispose();
});

test('assembly execution limits are shared through calls and reset between invocations',()=>{
  for (const limits of [{maxDepth:0},{maxSteps:100001},{maxDepth:65}])
    assert.throws(()=>loadAssembly(bytes,limits),RangeError);
  const a = loadAssembly(bytes,{maxSteps:80,maxDepth:4});
  const recurse = a.bind(type,'Recursive',['int']);
  assert.throws(()=>recurse(4),/depth/);
  assert.equal(recurse(3),3);
  assert.throws(()=>a.bind(type,'Spin',[])(),/step/);
  const sum = a.bind(type,'Sum',['int']);
  assert.throws(()=>sum(100),/step/);
  for (let i=0;i<20;i++) assert.equal(sum(2),3);
  const b = loadAssembly(bytes,{maxSteps:10});
  assert.throws(()=>b.bind(type,'Recursive',['int'])(2),/step/);
  b.dispose();
  assert.equal(sum(1),1);
  a.dispose();
});
