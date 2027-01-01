import test from 'node:test';
import assert from 'node:assert/strict';
import { methodBody } from '../src/managed/body.js';

function fat({header=0x3003,maxStack=8,size=1,token=0,bytes=[0x2a]}={}) {
  const data = new Uint8Array(12+bytes.length);
  const fields = new DataView(data.buffer);
  fields.setUint16(0,header,true);
  fields.setUint16(2,maxStack,true);
  fields.setUint32(4,size,true);
  fields.setUint32(8,token,true);
  data.set(bytes,12);
  return data;
}

test('tiny methods use the high six bits for code size and isolate the declared bytes',()=>{
  const data = Uint8Array.of(0xff,0x06,0x2a,0x06,0x2a);
  const body = methodBody(data.subarray(1));
  assert.deepEqual(body,{code:Uint8Array.of(0x2a),maxStack:8,localsToken:0});
  data.fill(0);
  assert.equal(body.code[0],0x2a);
  const large = new Uint8Array(64);
  large[0] = 0xfe;
  assert.equal(methodBody(large).code.length,63);
});

test('fat headers decode little-endian fields relative to the supplied view',()=>{
  const token = 0x11010203;
  const data = fat({header:0x3013,maxStack:256,size:2,token,bytes:[0x16,0x2a,0xff]});
  const image = new Uint8Array(4+data.length);
  image.set(data,4);
  assert.deepEqual(methodBody(image.subarray(4)),{
    code:Uint8Array.of(0x16,0x2a),maxStack:256,localsToken:token
  });
  assert.deepEqual(methodBody(fat({maxStack:0})),{code:Uint8Array.of(0x2a),maxStack:0,localsToken:0});
  assert.equal(methodBody(fat({header:0x3013})).localsToken,0);
});

test('method headers reject invalid formats, unknown flags and extra sections',()=>{
  assert.throws(()=>methodBody([6,42]),TypeError);
  for (const header of [0,1,0xfc,0xfd])
    assert.throws(()=>methodBody(Uint8Array.of(header)),/format/);
  for (const header of [0x2003,0x4003])
    assert.throws(()=>methodBody(fat({header})),/header size/);
  for (const header of [0x3007,0x3023,0x3803])
    assert.throws(()=>methodBody(fat({header})),/flags/);
  assert.throws(()=>methodBody(fat({header:0x301b})),/exception/);
});

test('method headers reject empty bodies and truncation at the view boundary',()=>{
  const body = fat();
  for (let length=0;length<body.length;length++)
    assert.throws(()=>methodBody(body.subarray(0,length)),/Truncated/);
  assert.throws(()=>methodBody(Uint8Array.of(10,42)),/Truncated/);
  assert.throws(()=>methodBody(Uint8Array.of(2)),/Empty/);
  assert.throws(()=>methodBody(fat({size:0})),/Empty/);
});

test('fat locals require initialization and a nonzero StandAloneSig row',()=>{
  assert.throws(()=>methodBody(fat({token:0x11000001})),/uninitialized/);
  for (const token of [1,0x06000001,0x11000000,0xffffffff])
    assert.throws(()=>methodBody(fat({header:0x3013,token})),/signature token/);
});

test('fat methods bound the stack and unsigned code size before copying',()=>{
  for (const maxStack of [257,65535])
    assert.throws(()=>methodBody(fat({maxStack})),/stack limit/);
  const size = 128*1024;
  assert.equal(methodBody(fat({size,bytes:new Uint8Array(size)})).code.length,size);
  for (const count of [size+1,0xffffffff])
    assert.throws(()=>methodBody(fat({size:count})),/code size limit/);
});
