import test from 'node:test';
import assert from 'node:assert/strict';
import {readHeaps} from '../src/managed/heaps.js';

const heap = (name,bytes)=>readHeaps(new Map([[name,Uint8Array.from(bytes)]]));

test('managed heaps reserve zero even when optional streams are absent',()=>{
  const {string,blob,userString} = readHeaps(new Map());
  assert.equal(string(0),'');
  assert.equal(userString(0),'');
  assert.deepEqual(blob(0),new Uint8Array());
  for (const read of [string,blob,userString])
    for (const i of [1,-1,0.5,NaN,Infinity,'0',null,{},0n])
      assert.throws(()=>read(i),RangeError);
  for (const name of ['#Strings','#Blob','#US']) {
    assert.throws(()=>heap(name,[1,0]),RangeError);
    assert.throws(()=>readHeaps(new Map([[name,[0]]])),TypeError);
  }
});

test('#Strings reads byte offsets and shared UTF-8 suffixes without stripping BOMs',()=>{
  const bytes = new TextEncoder().encode('\0Über\0\ufefftext\0📎\0');
  const {string} = heap('#Strings',bytes);
  assert.equal(string(1),'Über');
  assert.equal(string(3),'ber');
  assert.equal(string(6),'');
  assert.equal(string(7),'\ufefftext');
  assert.equal(string(15),'📎');
  assert.throws(()=>string(2),TypeError);
  assert.throws(()=>string(bytes.length),RangeError);
  assert.throws(()=>heap('#Strings',[0,65]).string(1),RangeError);
  for (const sequence of [[0xc0,0x80],[0xed,0xa0,0x80],[0xe2,0x82],[0xff]])
    assert.throws(()=>heap('#Strings',[0,...sequence,0]).string(1),TypeError);
});

test('#Blob compressed lengths accept all three widths and respect stream boundaries',()=>{
  for (const [prefix,size] of [
    [[0],0],[[0x7f],127],[[0x80,0x80],128],[[0xbf,0xff],16383],[[0xc0,0,0x40,0],16384]
  ]) {
    const data = new Uint8Array(size+prefix.length+4);
    data.set(prefix,2);
    data.fill(99,2+prefix.length);
    const stream = data.subarray(1,2+prefix.length+size);
    const {blob} = readHeaps(new Map([['#Blob',stream]]));
    const value = blob(1);
    assert.equal(value.length,size);
    assert.ok(value.every(byte=>byte===99));
    assert.throws(()=>blob(stream.length),RangeError);
  }
});

test('compressed payloads reject truncation, overlong lengths and reserved prefixes',()=>{
  for (const bytes of [
    [1],[2,1],[0x80],[0xbf],[0xc0],[0xc0,0],[0xc0,0,0],[0x80,0],[0x80,1,1],
    [0xc0,0,0,1,1],[0xdf,0xff,0xff,0xff],[0xe0,0,0,0],[0xff,0,0,0]
  ]) {
    assert.throws(()=>heap('#Blob',[0,...bytes]).blob(1),RangeError);
    assert.throws(()=>heap('#US',[0,...bytes]).userString(1),RangeError);
  }
});

test('#US reads UTF-16LE code points, embedded NULs and the one-byte terminal flag',()=>{
  const {userString} = heap('#US',[0,1,0,7,65,0,0,0,66,0,0,7,0xff,0xfe,0x3d,0xd8,0x00,0xde,1]);
  assert.equal(userString(1),'');
  assert.equal(userString(3),'A\0B');
  assert.equal(userString(11),'\ufeff😀');
  for (const bytes of [[0],[2,0,0],[1,2],[3,0,0xd8,1],[3,0,0xdc,1]])
    assert.throws(()=>heap('#US',[0,...bytes]).userString(1));
});

test('name scan budgets bound overlapping suffixes without charging repeated lookups',()=>{
  const data = new Uint8Array(1024*1024+2);
  data.fill(65,1,data.length-1);
  const {string} = readHeaps(new Map([['#Strings',data]]));
  for (let i=0;i<100;i++) assert.equal(string(1).length,1024*1024);
  assert.throws(()=>{ for (let i=2;i<20;i++) string(i); },RangeError);
  assert.equal(string(1).length,1024*1024);
  assert.throws(()=>heap('#Strings',new Uint8Array(1024*1024+3).fill(65,1)).string(1),RangeError);
});
