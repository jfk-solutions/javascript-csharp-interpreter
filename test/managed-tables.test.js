import test from 'node:test';
import assert from 'node:assert/strict';
import {readTables} from '../src/managed/tables.js';

function stream(tables,flags=0) {
  const header = 24+4*tables.length+(flags&0x40 ? 4 : 0);
  const size = header+tables.reduce((sum,[,,bytes])=>sum+bytes.length,0);
  // Deliberately leave padding before and after the view. Bounds checks
  // must use the stream length, not the underlying buffer length.
  const bytes = new Uint8Array(new ArrayBuffer(size+48),3,size);
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  bytes.set([2,0,flags,1],4);
  let valid = 0n, offset = header;
  for (const [i,[id,count,contents]] of tables.entries()) {
    valid |= 1n << BigInt(id);
    view.setUint32(24+i*4,count,true);
    bytes.set(contents,offset);
    offset += contents.length;
  }
  view.setBigUint64(8,valid,true);
  return bytes;
}
const read = bytes=>readTables(new Map([['#~',bytes]]));

test('all CLI tables retain physical order and one-based rows across both mask words',()=>{
  const sizes = [
    10,6,14,2,6,2,14,2,6,4,6,6,6,4,6,8,
    6,2,4,2,6,4,2,6,6,6,2,2,8,6,8,4,
    22,4,12,20,6,14,8,14,12,4,8,4,4
  ];
  const bytes = stream(sizes.map((size,id)=>[id,1,Uint8Array.of(id+1,...new Uint8Array(size-1))]));
  const tables = read(bytes);
  for (const id of sizes.keys()) {
    assert.equal(tables.count(id),1);
    assert.equal(tables.row(id,1)[0],id+1,'table '+id);
  }
  assert.deepEqual(tables.row(11,1),[12,0,0,0]);
  assert.deepEqual(tables.row(32,1),[33,0,0,0,0,0,0,0,0]);
  assert.deepEqual(tables.row(44,1),[45,0]);
});

test('heap flags are independent and raw indexes and RVAs are unsigned',()=>{
  const bytes = stream([
    [0,1,[1,0,2,0,1,0,3,0,4,0,5,0]],
    [6,2,[...new Uint8Array(18),0x78,0x56,0x34,0xf2,1,0,2,0,3,0,1,0,4,0,2,0,5,0]]
  ],0x45);
  const tables = read(bytes);
  assert.deepEqual(tables.row(0,1),[1,65538,3,4,5]);
  assert.deepEqual(tables.row(6,2),[0xf2345678,1,2,65539,131076,5]);
  assert.equal(tables.count(2),0);
  assert.deepEqual(read(stream([[0,1,[0,0,1,0,...new Uint8Array(8),255,255,255,255]]],2)).row(0,1),
    [0,1,0,0,0xffffffff]);
});

test('simple and coded indexes widen at their own thresholds, including forward references',()=>{
  for (const count of [65535,65536]) {
    const index = count===65536 ? [0,0,1,0] : [255,255];
    const tables = read(stream([[6,1,[...new Uint8Array(12),...index]],[8,count,new Uint8Array(count*6)]]));
    assert.equal(tables.row(6,1).at(-1),count);
  }
  for (const count of [16383,16384]) {
    const index = count===16384 ? [2,0,1,0] : [254,255];
    const tables = read(stream([
      [2,1,[...new Uint8Array(8),...index,3,0,4,0]],
      [27,count,new Uint8Array(count*2)]
    ]));
    assert.deepEqual(tables.row(2,1),[0,0,0,count*4+2,3,4]);
  }
  const attrs = read(stream([
    [10,8192,new Uint8Array(8192*6)],
    [12,1,[6,0,4,0,3,0,1,0,5,0]]
  ]));
  assert.deepEqual(attrs.row(12,1),[262150,65539,5]);
  const late = read(stream([[12,1,[20,0,1,0,2,0,3,0]],[44,2048,new Uint8Array(2048*4)]]));
  assert.deepEqual(late.row(12,1),[65556,2,3]);
});

test('invalid headers, truncated tables and out-of-range row requests fail before access',()=>{
  assert.throws(()=>readTables(new Map()),/#~/);
  assert.throws(()=>read(stream([[63,0,[]]])),/Unsupported/);
  assert.throws(()=>read(stream([[2,0x1000000,[]]])),/row count/);
  const bytes = stream([[1,0,[]],[32,1,new Uint8Array(22)]],0x40);
  for (let i=0;i<bytes.length;i++) assert.throws(()=>read(bytes.subarray(0,i)),/Truncated/);
  const tables = read(bytes);
  for (const id of [-1,64,1.5,'1',NaN]) assert.throws(()=>tables.count(id),RangeError);
  for (const rid of [0,-1,2,1.2,'1',Infinity]) assert.throws(()=>tables.row(32,rid),RangeError);
  assert.throws(()=>tables.row(1,1),RangeError);
  tables.row(32,1)[0] = 100;
  assert.equal(tables.row(32,1)[0],0);
});
