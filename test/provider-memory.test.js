import test from 'node:test';
import assert from 'node:assert/strict';
import {MemoryFileSystemProvider} from '../src/providers/memory.js';
import {IndexedDbFileSystemProvider} from '../src/providers/indexeddb.js';
import {changes} from '../src/providers/changes.js';

test('memory snapshots preserve text, names, lengths and detached copies of binary files',()=>{
  const bytes = new Uint8Array([99,0,255,1]).subarray(1,3);
  const metadata = {byteLength:1234};
  const seed = [['/dir/file',bytes],['/dir/'],['/private'],['/size',metadata],['/text','ø'],['/empty/']];
  const fs = new MemoryFileSystemProvider(seed.values());
  bytes.fill(7);
  seed[0][0] = '/renamed';
  metadata.byteLength = 42;
  assert.equal(fs.writable,true);
  const snapshot = fs.load();
  const first = new Map(snapshot);
  assert.deepEqual(first,new Map([
    ['/dir/',undefined],['/dir/file',new Uint8Array([0,255])],['/private',undefined],
    ['/size',{byteLength:1234}],['/text','ø'],['/empty/',undefined]
  ]));
  first.get('/dir/file').fill(22);
  snapshot[0][0] = '/other/';
  const second = new Map(fs.load());
  assert.ok(second.has('/dir/'));
  assert.deepEqual(second.get('/dir/file'),new Uint8Array([0,255]));
  assert.notEqual(first.get('/size'),second.get('/size'));
});

test('memory commit validates without publishing and applies directory replacements atomically',()=>{
  const fs = new MemoryFileSystemProvider([['/old/file','original'],['/replace','text']]);
  const before = fs.load();
  const batch = changes(before,[['/old','file'],['/replace/'],['/replace/new','new'],['/empty/']]);
  fs.validate(batch);
  assert.deepEqual(fs.load(),before);
  fs.commit(batch);
  for (const change of batch) change.data?.fill(0);
  const bytes = text=>new TextEncoder().encode(text);
  assert.deepEqual(new Map(fs.load()),new Map([
    ['/old',bytes('file')],['/replace/',undefined],['/replace/new',bytes('new')],['/empty/',undefined]
  ]));
  fs.commit([{kind:'delete',path:'/replace/new'}]);
  assert.ok(new Map(fs.load()).has('/replace/'));
});

test('failed memory batches roll back every operation, including implicit parent directories',()=>{
  const fs = new MemoryFileSystemProvider([['/old','keep'],['/folder/file','original']]);
  const before = fs.load();
  for (const invalid of [
    {kind:'rmdir',path:'/folder'}, {kind:'delete',path:'/folder'},
    {kind:'write',path:'/folder',data:new Uint8Array()},
    {kind:'mkdir',path:'/folder/file/sub'}, {kind:'write',path:'/bad',data:'text'},
    {kind:'write',path:'/large',data:new Uint8Array(1048577)},
    {kind:'unknown',path:'/other'}, {kind:'rmdir',path:'/'}
  ]) {
    const batch = [{kind:'delete',path:'/old'},
      {kind:'write',path:'/a/b/new',data:new Uint8Array([5])},invalid];
    assert.throws(()=>fs.validate(batch));
    assert.throws(()=>fs.commit(batch));
    assert.deepEqual(fs.load(),before);
  }
});

test('providers reject noncanonical paths and accessor-backed file entries before accessing storage',async()=>{
  let probes = 0;
  const factory = {open() { probes++; throw new Error('Unexpected database access'); }};
  const db = new IndexedDbFileSystemProvider('fixtures',{indexedDB:factory});
  const memory = new MemoryFileSystemProvider();
  for (const path of ['relative','//server','/../escape','/./a','/x/..','/a//b','/x\\y','/a\0b']) {
    assert.throws(()=>new MemoryFileSystemProvider([[path]]),TypeError);
    assert.throws(()=>memory.commit([{kind:'delete',path}]),TypeError);
    await assert.rejects(db.commit([{kind:'delete',path}]),TypeError);
  }
  const accessor = {get(){ probes++; return new Uint8Array(0); }};
  assert.throws(()=>new MemoryFileSystemProvider([Object.defineProperty(['/x'],1,accessor)]),TypeError);
  const write = Object.defineProperty({kind:'write',path:'/x'},'data',accessor);
  assert.throws(()=>memory.commit([write]),TypeError);
  await assert.rejects(db.commit([write]),TypeError);
  assert.equal(probes,0);
  assert.deepEqual(memory.load(),[]);
});

test('IndexedDB reports unavailable storage and asynchronous open failures',async()=>{
  assert.throws(()=>new IndexedDbFileSystemProvider('x',{indexedDB:null}),/unavailable/);
  const factory = {open(name) {
    assert.equal(name,'test-files');
    const request = {error:new Error('storage disabled')};
    queueMicrotask(()=>request.onerror());
    return request;
  }};
  const db = new IndexedDbFileSystemProvider('test-files',{indexedDB:factory});
  assert.equal(db.writable,true);
  await assert.rejects(db.load(),/storage disabled/);
  await assert.rejects(db.commit([{kind:'mkdir',path:'/folder'}]),/storage disabled/);
});
