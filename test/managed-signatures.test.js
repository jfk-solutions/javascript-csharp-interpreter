import test from 'node:test';
import assert from 'node:assert/strict';
import {methodSignature,localSignature} from '../src/managed/signatures.js';

const bytes=(...values)=>Uint8Array.of(...values);
const codes=[0x02,0x08,0x09,0x0a,0x0b,0x0d,0x0e];
const types=['bool','int','uint','long','ulong','double','string'];

test('static DEFAULT methods decode supported types and allow void only for returns',()=>{
  assert.deepEqual(methodSignature(bytes(0,0,1)),{parameters:[],result:'void'});
  for (const [i,code] of codes.entries()) {
    const blob=bytes(99,0,codes.length,code,...codes,99).subarray(1,-1);
    assert.deepEqual(methodSignature(blob),{parameters:types,result:types[i]});
  }
  assert.deepEqual(localSignature(bytes(7,0)),[]);
  assert.deepEqual(localSignature(bytes(7,codes.length,...codes)),types);
});

test('signature counts use canonical compressed integers and bounded CIL slots',()=>{
  assert.equal(methodSignature(bytes(0,64,1,...Array(64).fill(8))).parameters.length,64);
  assert.throws(()=>methodSignature(bytes(0,65,1,...Array(65).fill(8))),/limit/);
  for (const count of [127,128,255,256]) {
    const prefix=count<128 ? [count] : [0x80|(count>>8),count&255];
    assert.deepEqual(localSignature(bytes(7,...prefix,...Array(count).fill(2))),Array(count).fill('bool'));
  }
  assert.throws(()=>localSignature(bytes(7,0x81,1,...Array(257).fill(8))),/limit/);
  for (const prefix of [[0x80],[0x80,1],[0xc0,0,0],[0xc0,0,0x40,0],[0xe0],[0xff]])
    assert.throws(()=>localSignature(bytes(7,...prefix,8)),SyntaxError);
  const oversized=new Uint8Array(5+0x4000).fill(8);
  oversized.set([7,0xc0,0,0x40,0]);
  assert.throws(()=>localSignature(oversized),TypeError);
});

test('unsupported signatures and wrong JS argument types raise TypeError',()=>{
  for (const header of [1,2,3,4,5,6,7,0x10,0x20,0x40,0x60,0x80])
    assert.throws(()=>methodSignature(bytes(header,0,1)),TypeError);
  for (const code of [0,1,3,4,5,6,7,12,15,16,17,18,19,0x1c,0x1d,0x1f,0x41,0x45,0xff]) {
    assert.throws(()=>methodSignature(bytes(0,1,1,code)),TypeError);
    assert.throws(()=>localSignature(bytes(7,1,code)),TypeError);
    if (code!==1) assert.throws(()=>methodSignature(bytes(0,0,code)),TypeError);
  }
  assert.throws(()=>localSignature(bytes(0,0)),TypeError);
  for (const bad of [null,[0,0,1],new Uint16Array(3)]) {
    assert.throws(()=>methodSignature(bad),TypeError);
    assert.throws(()=>localSignature(bad),TypeError);
  }
});

test('corrupt signature encodings raise SyntaxError so loaders cannot skip them as unsupported',()=>{
  for (const bad of [bytes(),bytes(0),bytes(0,0),bytes(0,1,8),bytes(0,0,1,8),
    bytes(0,0x80,0,1),bytes(0,0xc0,0,0,0,1),bytes(0,65,1)])
    assert.throws(()=>methodSignature(bad),SyntaxError);
  for (const bad of [bytes(),bytes(7),bytes(7,0x80),bytes(7,2,2),bytes(7,0,2),bytes(7,0xc0,1,2)])
    assert.throws(()=>localSignature(bad),SyntaxError);
});
