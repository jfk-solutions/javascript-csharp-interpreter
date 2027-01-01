import test from 'node:test';
import assert from 'node:assert/strict';
import {browserFiles,BrowserFileSystemProvider} from '../src/providers/browser.js';

function directoryMock(entries,{failure}={}) {
  const files = new Map(entries);
  const opened = [], reads = [], writers = [], aborted = [];
  function directory(prefix) {
    return {
      async getDirectoryHandle(name,options) {
        assert.equal(options.create,false);
        assert.ok(!name.includes('/'));
        const path = prefix+name+'/';
        if (![...files.keys()].some(key=>key.startsWith(path))) throw Error('Missing directory');
        return directory(path);
      },
      async getFileHandle(name,options) {
        assert.equal(options.create,false);
        assert.ok(!name.includes('/'));
        const path = prefix+name;
        opened.push(path);
        if (!files.has(path)) throw Error('Missing file');
        return {
          async getFile() {
            const bytes = files.get(path);
            return {
              size:bytes.byteLength,
              async arrayBuffer() { reads.push(path); return bytes.slice().buffer; }
            };
          },
          async createWritable() {
            writers.push(path);
            let pending;
            return {
              async write(data) { if (failure) throw failure; pending = data.slice(); },
              async close() { files.set(path,pending); },
              async abort() { aborted.push(path); throw Error('Secondary error'); }
            };
          }
        };
      }
    };
  }
  return {root:directory('/'),files,opened,reads,writers,aborted};
}

const write = (path,...bytes)=>({kind:'write',path,data:Uint8Array.of(...bytes)});

test('browser class validates an entire mount batch without touching handles',async()=>{
  const mock = directoryMock([['/a',Uint8Array.of(1)]]);
  assert.throws(()=>browserFiles(mock.root,['/a'],{writable:'yes'}),TypeError);
  assert.throws(()=>browserFiles(mock.root,['/../a']),TypeError);
  const provider = new BrowserFileSystemProvider(mock.root,['/a'],{writable:true});
  assert.equal(provider.writable,true);
  assert.equal(provider.canWrite('/a'),true);
  assert.equal(provider.canWrite('/b'),false);
  assert.equal(provider.readFile,undefined);
  assert.throws(()=>{ provider.writable = false; },TypeError);
  provider.validate([write('/a',2)]);
  assert.throws(()=>provider.validate([write('/a',2),write('/other',3)]),/not authorized/);
  assert.deepEqual(mock.opened,[]);
  await provider.commit([write('/a',2)]);
  assert.deepEqual(await provider.load(),[['/a',Uint8Array.of(2)]]);
});

test('browser loads independent snapshots of explicit files and defaults to read-only',async()=>{
  const visible = '/folder/sub/data.bin';
  const mock = directoryMock([[visible,Uint8Array.of(0,255)],['/secret',Uint8Array.of(4)]]);
  const paths = new Set([visible]);
  const provider = browserFiles(mock.root,paths);
  assert.equal(provider.writable,false);
  assert.equal(provider.canWrite(visible),false);
  assert.throws(()=>provider.validate([write(visible,9)]),/read-only/);
  paths.add('/secret');
  const first = await provider.load();
  first[0][1][0] = 3;
  assert.deepEqual(await provider.load(),[[visible,Uint8Array.of(0,255)]]);
  await assert.rejects(provider.commit([write(visible,9)]));
  assert.deepEqual(mock.opened,[visible,visible]);
  assert.deepEqual(mock.writers,[]);
});

test('browser live reads use fresh authorized bytes and honor cancellation and size limits',async()=>{
  const path = '/dir/a';
  const mock = directoryMock([[path,Uint8Array.of(7)]]);
  const provider = new BrowserFileSystemProvider(mock.root,[path],{liveReads:true});
  const loaded = await provider.load();
  const controller = new AbortController();
  const {signal} = controller;
  assert.deepEqual(await provider.readFile(path,signal),Uint8Array.of(7));
  mock.files.set(path,Uint8Array.of(42));
  assert.deepEqual(await provider.readFile(path,signal),Uint8Array.of(42));
  assert.deepEqual(loaded,[[path,Uint8Array.of(7)]]);
  await assert.rejects(provider.readFile('/dir/b',signal),/not authorized/);
  mock.files.set(path,new Uint8Array(1024*1024+1));
  await assert.rejects(provider.readFile(path,signal),RangeError);
  const pending = provider.readFile(path,signal);
  controller.abort();
  await assert.rejects(pending,{name:'AbortError'});
  await assert.rejects(provider.readFile(path,signal),{name:'AbortError'});
  assert.deepEqual(mock.opened,[path,path,path,path]);
  assert.deepEqual(mock.reads,[path,path,path]);
});

test('browser overwrites existing nested files with the original submitted bytes',async()=>{
  const mock = directoryMock([['/a',Uint8Array.of(1,2)],['/folder/b',Uint8Array.of(2)]]);
  const provider = browserFiles(mock.root,mock.files.keys(),{writable:true});
  const changes = [write('/a',8),write('/folder/b')];
  const pending = provider.commit(changes);
  changes[0].data.fill(99);
  changes[1].path = '/other';
  await pending;
  assert.deepEqual([...mock.files],[['/a',Uint8Array.of(8)],['/folder/b',new Uint8Array()]]);
});

test('browser rejects structural, out-of-scope and missing targets before any writes',async()=>{
  const mock = directoryMock([['/a',Uint8Array.of(1)],['/secret',Uint8Array.of(2)]]);
  const provider = browserFiles(mock.root,['/a','/b','/missing/b.txt'],{writable:true});
  for (const kind of ['delete','mkdir','rmdir'])
    await assert.rejects(provider.commit([write('/a',5),{kind,path:'/b'}]),/only write/);
  for (const path of ['/secret','/a/../secret'])
    await assert.rejects(provider.commit([write('/a',5),write(path,6)]),/path/i);
  await assert.rejects(provider.commit([write('/a',5),write('/missing/b.txt',6)]),/Missing directory/);
  await assert.rejects(provider.commit([write('/a',5),write('/b',7)]),/Missing file/);
  assert.ok(!mock.opened.includes('/secret'));
  assert.deepEqual(mock.writers,[]);
});

test('browser aborts a failed write and preserves the original error',async()=>{
  const failure = Error('write failed');
  const mock = directoryMock([['/a',Uint8Array.of(1)]],{failure});
  const provider = browserFiles(mock.root,['/a'],{writable:true});
  await assert.rejects(provider.commit([write('/a',2)]),e=>e===failure);
  assert.deepEqual(mock.aborted,['/a']);
  assert.deepEqual(mock.files.get('/a'),Uint8Array.of(1));
});

test('browser enforces per-file and total size limits before reading excess bytes',async()=>{
  const limit = 1024*1024;
  const oversized = directoryMock([['/large',new Uint8Array(limit+1)]]);
  await assert.rejects(browserFiles(oversized.root,['/large']).load(),RangeError);
  assert.deepEqual(oversized.reads,[]);
  const data = new Uint8Array(limit);
  const mock = directoryMock(Array.from({length:17},(_,i)=>['/'+i,data]));
  await assert.rejects(browserFiles(mock.root,mock.files.keys()).load(),RangeError);
  assert.equal(mock.reads.length,16);
});
