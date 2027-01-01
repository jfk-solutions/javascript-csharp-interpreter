import test from 'node:test';
import assert from 'node:assert/strict';
import {CSharpInterpreter} from '../src/index.js';

const source = `using System.IO;
  class Files {
    public string Read() => File.ReadAllText("note");
    public string TryRead() {
      try { return File.ReadAllText("note"); }
      catch (System.UnauthorizedAccessException) { return "denied"; }
    }
    public void Write(string text) => File.WriteAllText("note", text);
    public bool Exists(string path) => File.Exists(path);
    public int Count(string path) => Directory.GetFiles(path).Length;
    public long Size(string path) => new FileInfo(path).Length;
  }`;

function engine(filesystem,options={}) {
  return new CSharpInterpreter({providers:{filesystem},...options});
}

test('refresh replaces a shared tree, counts file and directory differences and resets the flush baseline',async t=>{
  let entries = [['/note','before'],['/old/file','remove'],['/meta',{byteLength:4}],['/same','ok']];
  const session = await engine({
    load:()=>entries,
    commit(){ assert.fail('refresh must not stage external edits'); }
  }).createSessionAsync(source);
  t.after(()=>session.dispose());
  const first = session.create('Files'), second = session.create('Files');
  const bytes = new TextEncoder().encode('after');
  entries = [['/note',bytes],['/new/file','created'],['/meta',{byteLength:8}],
    ['/same',new TextEncoder().encode('ok')],['/empty/']];
  assert.equal(first.invoke('Read'),'before');
  assert.equal(second.invoke('Count','/old'),1);
  // Two updates, removal of old/ and its file, addition of new/, its file and empty/.
  assert.equal(await session.refreshFiles(),7);
  assert.equal(first.invoke('Count','/empty'),0);
  assert.equal(first.invoke('Count','/new'),1);
  assert.equal(second.invoke('Exists','/old/file'),false);
  assert.equal(second.invoke('Size','/meta'),8);
  assert.equal(await session.refreshFiles(),0);
  bytes.fill(0);
  assert.equal(second.invoke('Read'),'after');
  assert.equal(await session.flush(),0);
});

test('read-only refresh counts metadata-only entries and changes in readability',async t=>{
  let entries = [['/note','abc'],['/hidden']];
  const script = await engine({load:()=>entries}).createAsync(source,'Files');
  t.after(()=>script.dispose());
  entries = [['/note',{byteLength:3}],['/hidden',{byteLength:0}],['/added']];
  assert.equal(await script.refreshFiles(),3);
  assert.equal(script.invoke('Size','/note'),3);
  assert.equal(script.invoke('Exists','/added'),true);
  assert.equal(script.invoke('TryRead'),'denied');
  entries = [['/note','abc'],['/hidden',{byteLength:0}]];
  assert.equal(await script.refreshFiles(),2);
  assert.equal(script.invoke('Read'),'abc');
  assert.equal(await script.flush(),0);
});

test('refresh preserves local writes made before reload or while load is awaiting a provider',async t=>{
  const gate = Promise.withResolvers();
  let loads = 0;
  const committed = [];
  const script = await engine({
    load:()=>++loads===1 ? [['/note','before']] : gate.promise,
    commit:changes=>{ committed.push(...changes); }
  }).createAsync(source,'Files');
  t.after(()=>script.dispose());
  const refresh = script.refreshFiles();
  await assert.rejects(script.refreshFiles(),/progress/i);
  await assert.rejects(script.flush(),/progress/i);
  assert.equal(script.invoke('Read'),'before');
  script.invoke('Write','local');
  gate.resolve([['/note','external'],['/added']]);
  await assert.rejects(refresh,/pending/i);
  await assert.rejects(script.refreshFiles(),/pending/i);
  assert.equal(loads,2);
  assert.equal(script.invoke('Exists','/added'),false);
  assert.equal(script.invoke('Read'),'local');
  assert.equal(await script.flush(),1);
  assert.equal(new TextDecoder().decode(committed[0].data),'local');
  assert.equal(await script.refreshFiles(),2);
  assert.equal(script.invoke('Read'),'external');
});

test('an active flush excludes refresh and disposal invalidates an outstanding reload',async()=>{
  const commit = Promise.withResolvers(), reload = Promise.withResolvers();
  let loads = 0;
  const script = await engine({
    load:()=>++loads===1 ? [['/note','before']] : reload.promise,
    commit:()=>commit.promise
  }).createAsync(source,'Files');
  script.invoke('Write','local');
  const flushing = script.flush();
  await assert.rejects(script.refreshFiles(),/progress/i);
  commit.resolve();
  assert.equal(await flushing,1);
  const refreshing = script.refreshFiles();
  script.dispose();
  reload.resolve([['/note','external']]);
  await assert.rejects(refreshing,/disposed/i);
  await assert.rejects(script.refreshFiles(),/disposed/i);
});

test('a late live read cannot expose bytes after refresh removes content access',async t=>{
  const gate = Promise.withResolvers(), reading = Promise.withResolvers();
  let entries = [['/note','before']];
  const script = await engine({
    load:()=>entries,
    readFile(){ reading.resolve(); return gate.promise; }
  }).createAsync(source,'Files');
  t.after(()=>script.dispose());
  const result = script.invoke('TryRead');
  await reading.promise;
  entries = [['/note',{byteLength:6}]];
  assert.equal(await script.refreshFiles(),1);
  gate.resolve(new TextEncoder().encode('secret'));
  assert.equal(await result,'denied');
  assert.equal(script.invoke('Size','/note'),6);
  assert.equal(await script.flush(),0);
});

test('invalid replacement trees leave relative reads and the previous snapshot intact',async t=>{
  let entries = [['/work/note','before'],['/data/']];
  const script = await engine({load:()=>entries},{
    virtualWorkingDirectory:'/work',virtualPathAliases:{data:'/data'}
  }).createAsync(source,'Files');
  t.after(()=>script.dispose());
  for (entries of [
    [['/work/note','wrong'],['/outside/../bad']],
    [['/work/note','wrong'],['/collision','file'],['/collision/child']],
    [['/note','missing working directory'],['/data/']],
    [['/work/note','missing alias target']]
  ]) {
    await assert.rejects(script.refreshFiles());
    assert.equal(script.invoke('Read'),'before');
    assert.equal(script.invoke('Count','/work'),1);
    assert.equal(await script.flush(),0);
  }
  entries = [['/work/note','after'],['/data/']];
  assert.equal(await script.refreshFiles(),1);
  assert.equal(script.invoke('Read'),'after');
});

test('without an active provider refresh is a no-op until disposal',async()=>{
  const interpreter = new CSharpInterpreter({virtualFiles:[['/note','fixed']]});
  const script = interpreter.create(source,'Files');
  const session = interpreter.createSession(source);
  for (const owner of [script,session]) {
    assert.equal(await owner.refreshFiles(),0);
    owner.dispose();
    await assert.rejects(owner.refreshFiles(),/disposed/i);
  }
});
