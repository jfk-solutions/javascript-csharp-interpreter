import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFiles, NodeFileSystemProvider } from '../src/providers/node.js';

const first = '/first.bin', second = '/sub/second.bin';
const original = Uint8Array.of(0,255,1,2);
const replace = (path,data=Uint8Array.of(42))=>({kind:'write',path,data});
const writable = {writable:true};

async function fixture(t) {
  const tmp = await mkdtemp(join(await realpath(tmpdir()),'csharp-provider-'));
  t.after(()=>rm(tmp,{force:true,recursive:true}));
  const root = join(tmp,'root');
  await mkdir(join(root,'sub'),{recursive:true});
  await writeFile(join(root,first),original);
  await writeFile(join(root,second),'ok');
  return {root,tmp,bytes:async path=>new Uint8Array(await readFile(join(root,path)))};
}

test('Node provider snapshots only listed files and overwrites existing files on explicit opt-in',async t=>{
  const {root,bytes} = await fixture(t);
  const paths = [first];
  const provider = nodeFiles(root,paths);
  assert.equal(provider.writable,false);
  assert.equal(provider.readFile,undefined);
  assert.equal(provider.canWrite(first),false);
  assert.throws(()=>provider.validate([replace(first)]),/read-only/i);
  paths.push(second);
  const loaded = await provider.load();
  assert.deepEqual(loaded,[[first,original]]);
  loaded[0][1].fill(7);
  assert.deepEqual(await provider.load(),[[first,original]]);
  await assert.rejects(provider.commit([replace(first)]),/read-only/i);
  assert.deepEqual(await bytes(first),original);
  const editor = new NodeFileSystemProvider(root,new Set(paths),writable);
  assert.equal(editor.writable,true);
  assert.equal(editor.canWrite(first),true);
  assert.equal(editor.canWrite('/other'),false);
  assert.equal(editor.canWrite('/sub/../first.bin'),false);
  assert.throws(()=>{ editor.writable=false; },TypeError);
  editor.validate([replace(first)]);
  assert.throws(()=>editor.validate([replace('/other')]),/authorized/i);
  assert.deepEqual(await bytes(first),original);
  const next = Uint8Array.of(9,8);
  const commit = editor.commit([replace(first,next),replace(second,new Uint8Array())]);
  next.fill(0);
  await commit;
  assert.deepEqual(await bytes(first),Uint8Array.of(9,8));
  assert.deepEqual(await bytes(second),new Uint8Array());
  await editor.commit([replace(second,original)]);
  assert.deepEqual(await bytes(second),original);
});

test('Node live reads opt in separately and revalidate paths, file identity, size and cancellation',async t=>{
  const {root,tmp} = await fixture(t);
  assert.throws(()=>nodeFiles(root,[first],{liveReads:1}),/boolean/i);
  const provider = new NodeFileSystemProvider(root,[first],{liveReads:true});
  assert.equal(provider.canWrite(first),false);
  const snapshot = await provider.load();
  const controller = new AbortController();
  const read = path=>provider.readFile(path,controller.signal);
  assert.deepEqual(await read(first),original);
  await writeFile(join(root,first),Uint8Array.of(3,5));
  assert.deepEqual(await read(first),Uint8Array.of(3,5));
  assert.deepEqual(snapshot,[[first,original]]);
  for (const path of [second,'/sub/../first.bin','/FIRST.bin'])
    await assert.rejects(read(path),/authorized/i);
  await truncate(join(root,first),1024*1024+1);
  await assert.rejects(read(first),/limit/i);
  await truncate(join(root,first),2);
  await link(join(root,first),join(tmp,'second-link'));
  await assert.rejects(read(first),/hard link/i);
  controller.abort();
  await assert.rejects(read(first),{name:'AbortError'});
});

test('Node provider rejects invalid paths, structural changes and unauthorized writes before any mutation',async t=>{
  const {root,bytes} = await fixture(t);
  for (const path of ['relative','/../escape','/sub/../first.bin','/sub\\file','/sub//file','/bad\0name'])
    assert.throws(()=>nodeFiles(root,[path]),/path/i);
  assert.throws(()=>nodeFiles(root,[first,first]),/duplicate/i);
  assert.throws(()=>nodeFiles(root,[first],{writable:1}),/boolean/i);
  const editor = nodeFiles(root,[first],writable);
  for (const bad of [replace(second),...['delete','mkdir','rmdir'].map(kind=>({kind,path:first}))]) {
    await assert.rejects(editor.commit([replace(first),bad]));
    assert.deepEqual(await bytes(first),original);
  }
  for (const path of ['/missing','/sub']) {
    const invalid = nodeFiles(root,[first,path],writable);
    await assert.rejects(invalid.load());
    await assert.rejects(invalid.commit([replace(first),replace(path)]));
    assert.deepEqual(await bytes(first),original);
  }
  await assert.rejects(bytes('/missing'),{code:'ENOENT'});
});

test('Node provider rejects hard links and rechecks the entire write batch after loading',async t=>{
  const {root,tmp,bytes} = await fixture(t);
  const editor = nodeFiles(root,[first,second],writable);
  await editor.load();
  await link(join(root,second),join(tmp,'another-name'));
  await assert.rejects(editor.load(),/hard link/i);
  await assert.rejects(editor.commit([replace(first),replace(second)]),/hard link/i);
  assert.deepEqual(await bytes(first),original);
  assert.deepEqual(await bytes(second),Uint8Array.of(111,107));
});

test('Node provider rejects linked roots and directory components including Windows junctions',async t=>{
  const {root,bytes} = await fixture(t);
  const dir = join(root,'linked');
  await symlink(join(root,'sub'),dir,process.platform==='win32' ? 'junction' : 'dir');
  await assert.rejects(nodeFiles(dir,['/second.bin']).load(),/link|junction/i);
  const path = '/linked/second.bin';
  const editor = nodeFiles(root,[first,path],writable);
  await assert.rejects(editor.load(),/link|junction/i);
  await assert.rejects(editor.commit([replace(first),replace(path)]),/link|junction/i);
  assert.deepEqual(await bytes(first),original);
});

test('Node provider refuses file symlinks even when the target is inside the mount',async t=>{
  const {root} = await fixture(t);
  try { await symlink(join(root,first),join(root,'alias.bin'),'file'); }
  catch (error) {
    if (process.platform==='win32' && error.code==='EPERM') return t.skip('Windows file symlink privilege unavailable');
    throw error;
  }
  const editor = nodeFiles(root,['/alias.bin'],writable);
  await assert.rejects(editor.load(),/symlink/i);
  await assert.rejects(editor.commit([replace('/alias.bin')]),/symlink/i);
});

test('Node provider bounds individual file sizes and total bytes loaded',async t=>{
  const {root,bytes} = await fixture(t);
  const limit = 1024*1024;
  const editor = nodeFiles(root,[first,second],writable);
  await assert.rejects(editor.commit([replace(first,new Uint8Array(limit+1))]),/limit/i);
  await truncate(join(root,second),limit+1);
  await assert.rejects(editor.load(),/limit/i);
  await assert.rejects(editor.commit([replace(first),replace(second)]),/limit/i);
  assert.deepEqual(await bytes(first),original);
  const paths = [first];
  for (let i=0;i<16;i++) {
    const path = '/part'+i;
    await writeFile(join(root,path),new Uint8Array());
    await truncate(join(root,path),limit);
    paths.push(path);
  }
  await assert.rejects(nodeFiles(root,paths).load(),/limit/i);
});
