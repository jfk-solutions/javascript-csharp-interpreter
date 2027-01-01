import test from 'node:test';
import assert from 'node:assert/strict';
import {MountFileSystem} from '../src/providers/mount.js';
import {MemoryFileSystemProvider} from '../src/providers/memory.js';
import {CSharpInterpreter} from '../src/index.js';

const snapshot = (...entries)=>({load:()=>entries});
const write = (path,...bytes)=>({kind:'write',path,data:Uint8Array.from(bytes)});

test('script writes fail at read-only mounts and publish writable files on flush',async ()=>{
  const output = new MemoryFileSystemProvider();
  const filesystem = new MountFileSystem({'/in':snapshot(['/note','hello']),'/out':output});
  const script = await new CSharpInterpreter({providers:{filesystem}}).createAsync(`
    using System;
    using System.IO;
    class Copy {
      public bool Run() {
        try { File.WriteAllText("/in/note","changed"); }
        catch (UnauthorizedAccessException) {
          File.WriteAllText("/out/copy",File.ReadAllText("/in/note"));
          return true;
        }
        return false;
      }
    }`,'Copy');
  try {
    assert.equal(script.invoke('Run'),true);
    assert.deepEqual(output.load(),[]);
    await script.flush();
    assert.deepEqual(output.load(),[['/copy',new TextEncoder().encode('hello')]]);
  } finally { script.dispose(); }
});

test('mounts retain empty directories and isolate provider snapshots under sibling roots',async ()=>{
  const bytes = Uint8Array.of(7);
  const mounts = new MountFileSystem({
    '/app/data':{*load(){yield ['/']; yield ['/d/raw',bytes]; yield ['/empty/'];}},
    '/app/database':{async load(){bytes[0]=0; return [['/note','µ'],['/meta',{byteLength:17}]];}},
    '/empty':snapshot()
  });
  const result = new Map(await mounts.load());
  assert.deepEqual([...result.keys()],['/app/','/app/data/','/app/data/d/','/app/data/d/raw','/app/data/empty/',
    '/app/database/','/app/database/note','/app/database/meta','/empty/']);
  assert.deepEqual(result.get('/app/data/d/raw'),Uint8Array.of(7));
  assert.equal(result.get('/app/database/note'),'µ');
  assert.equal(result.get('/app/database/meta').byteLength,17);
  assert.equal(mounts.writable,false);
  assert.equal(mounts.readFile,undefined);
});

test('mounts validate roots and local entries before exposing a merged tree',async ()=>{
  for (const roots of [['/a','/a/b'],['/a/b','/a'],['/','/a'],['a'],['/a/'],['/a//b'],['/../b']])
    assert.throws(()=>new MountFileSystem(Object.fromEntries(roots.map(root=>[root,snapshot()]))));
  let called = false;
  assert.throws(()=>new MountFileSystem({get '/root'(){called=true;}}));
  assert.equal(called,false);
  for (const entries of [[['relative']], [['/a/../b']], [['/a//b']], [['/a\\b']], [['/dir/',1]],
    [['/a'],['/a/b']], [['/a'],['/a']], [['/bad',new Uint16Array(1)]]])
    await assert.rejects(new MountFileSystem({'/a':snapshot(...entries)}).load());
  const nested = '/a'.repeat(256);
  await assert.rejects(new MountFileSystem({'/a':snapshot([nested])}).load(),/depth/);
});

test('mounts route all change kinds in local order and capture write data before awaiting commits',async ()=>{
  const a = new MemoryFileSystemProvider([['/old/file','contents']]);
  const b = new MemoryFileSystemProvider();
  const mounts = new MountFileSystem({'/a':a,'/b':b});
  const change = write('/b/file',8);
  const commit = mounts.commit([{kind:'delete',path:'/a/old/file'},change,{kind:'rmdir',path:'/a/old'},
    {kind:'mkdir',path:'/a/empty'},write('/a/new',5)]);
  change.path='/b/other';
  change.data[0]=10;
  await commit;
  assert.deepEqual(a.load(),[['/empty/',undefined],['/new',Uint8Array.of(5)]]);
  assert.deepEqual(b.load(),[['/file',Uint8Array.of(8)]]);
  const root = new MountFileSystem({'/':b});
  await root.commit([write('/x',1)]);
  assert.deepEqual(await root.load(),b.load());
});

test('mounts block traversal, mount changes and read-only children before any write',async ()=>{
  const a = new MemoryFileSystemProvider();
  const mounts = new MountFileSystem({
    '/site/a':a,'/site/b':{...snapshot(),writable:false,commit(){assert.fail();}},'/c':snapshot()
  });
  assert.equal(mounts.writable,true);
  assert.equal(mounts.canWrite('/site/a/new'),true);
  for (const path of ['/','/site','/site/a','/site/ab/new','/unknown','/site/a/../b/x','/site/a//new',
    '/site/a\\new','/site/b/new','/c/new']) {
    assert.equal(mounts.canWrite(path),false,path);
    const changes = [write('/site/a/start',1),{kind:'mkdir',path}];
    assert.throws(()=>mounts.validate(changes));
    await assert.rejects(mounts.commit(changes));
    assert.deepEqual(a.load(),[]);
  }
});

test('preflight checks nested provider policies and conflicts across all participating mounts',async ()=>{
  const a = new MemoryFileSystemProvider();
  const b = new MemoryFileSystemProvider([['/file','text']]);
  const child = new MountFileSystem({'/rw':b,'/ro':snapshot()});
  const mounts = new MountFileSystem({'/a':a,'/b':child});
  assert.equal(mounts.canWrite('/b/ro/file'),false);
  assert.equal(mounts.canWrite('/b/rw/file'),true);
  await assert.rejects(mounts.commit([write('/a/ok',1),write('/b/rw/file/child',2)]),/conflict/);
  assert.deepEqual(a.load(),[]);
  assert.deepEqual(b.load(),[['/file','text']]);
});

test('live reads preserve signals and local paths, with snapshot fallback for other mounts',async ()=>{
  const signal = new AbortController().signal;
  let calls = 0;
  const live = {...snapshot(),async readFile(path,received){
    assert.equal(this,live);
    assert.equal(path,'/dir/f');
    assert.equal(received,signal);
    calls++;
    return Uint8Array.of(9);
  }};
  const mounts = new MountFileSystem({'/a/live':live,'/b':snapshot()});
  assert.deepEqual(await mounts.readFile('/a/live/dir/f',signal),Uint8Array.of(9));
  assert.equal(await mounts.readFile('/b/file',signal),undefined);
  assert.equal(await mounts.readFile('/outside',signal),undefined);
  await assert.rejects(mounts.readFile('/a/live/../x',signal));
  assert.equal(calls,1);
});
