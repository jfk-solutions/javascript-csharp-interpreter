import test from 'node:test';
import assert from 'node:assert/strict';
import {changes} from '../src/providers/changes.js';

test('snapshot changes replace files and directories in stable dependency order',()=>{
  const before = [
    ['/'],['/old/'],['/old/sub/'],['/old/sub/file','a'],['/old/b'],['/z/'],['/a','x'],['/keep/']
  ];
  const after = [
    ['/old','b'],['/a/new/content','c'],['/a/new/'],['/a/'],['/keep/'],['/extra/']
  ];
  const expected = [
    {kind:'delete',path:'/a'},
    {kind:'delete',path:'/old/b'},
    {kind:'delete',path:'/old/sub/file'},
    {kind:'rmdir',path:'/old/sub'},
    {kind:'rmdir',path:'/old'},
    {kind:'rmdir',path:'/z'},
    {kind:'mkdir',path:'/a'},
    {kind:'mkdir',path:'/extra'},
    {kind:'mkdir',path:'/a/new'},
    {kind:'write',path:'/a/new/content',data:Uint8Array.of(99)},
    {kind:'write',path:'/old',data:Uint8Array.of(98)}
  ];
  assert.deepEqual(changes(before,after),expected);
  assert.deepEqual(changes([...before].reverse(),[...after].reverse()),expected);
  assert.deepEqual(changes([], [['/']]),[]);
});

test('snapshot comparisons use UTF-8 bytes and preserve independent binary copies',()=>{
  const utf8 = Uint8Array.of(195,164,240,159,153,130);
  const original = Uint8Array.of(8,0,255,1,9);
  const view = original.subarray(1,4);
  const before = [['/a','ä🙂'],['/b',utf8],['/c',Uint8Array.of(0,255,0)],['/d','']];
  const after = [['/a',utf8],['/b','ä🙂'],['/c',view],['/d',new Uint8Array()],['/e','ä🙂'],['/f','']];
  const output = changes(before,after);
  assert.deepEqual(output,[
    {kind:'write',path:'/c',data:Uint8Array.of(0,255,1)},
    {kind:'write',path:'/e',data:utf8},
    {kind:'write',path:'/f',data:new Uint8Array()}
  ]);
  original[1] = 77;
  assert.equal(output[0].data[0],0);
  output[0].data[1] = 88;
  assert.equal(view[1],255);
});

test('metadata stays opaque and can be removed or replaced with known content',()=>{
  const before = [['/hidden'],['/missing'],['/empty',{byteLength:0}],['/large',{byteLength:2**40}]];
  const after = [['/large',{byteLength:2**40}],['/hidden',undefined],['/empty','']];
  assert.deepEqual(changes(before,after),[
    {kind:'delete',path:'/missing'},
    {kind:'write',path:'/empty',data:new Uint8Array()}
  ]);
  for (const data of [undefined,{byteLength:0},{byteLength:100}]) {
    assert.throws(()=>changes([],[['/new',data]]),/Missing file content/);
    assert.throws(()=>changes([['/old','x']],[['/old',data]]),/Missing file content/);
  }
  assert.throws(()=>changes(before,[['/large',{byteLength:1}]]),/Missing file content/);
  const fake = {get byteLength(){assert.fail('metadata getter executed');}};
  assert.throws(()=>changes(before,[['/large',fake]]),/Invalid file size/);
});
